import {expect, type Page} from "@playwright/test";
import {createScene, settle, SETTLE_MS} from "../budgets/harness";
import {AEC_DEFAULT} from "../fixtures/aecScene";
import {openViewer} from "../fixtures/probe";
import {open, test} from "./harness";

/**
 * SS-10682: a static batch draws neighbouring visible members as one range.
 * three.js drew one sub-draw per visible member, and for a blended batch it
 * also tested every member against the frustum, sorted them and uploaded the
 * order on every frame. Now a batch builds its draw list once per scene
 * change.
 *
 * Counted per frame: the sub-draws (the `drawcount` of the multi-draw calls,
 * or the draw calls where the browser has no multi-draw), the bounds reads
 * of `BatchedMesh.getBoundingSphereAt`, the order-texture uploads and the
 * range-list rebuilds. Nothing here is timed.
 *
 * The scenes have one distinct geometry per member: the range list can only
 * join members that sit next to each other in the batch buffer, and members
 * that share a geometry cannot be told apart by their vertices (they are one
 * range each). The AEC fixture shares one primitive per kind of part, so it
 * cannot show the sub-draw reduction; `budgets/blendedGlass` guards the
 * per-member counters there.
 */

const GLASS = 40;
const OPAQUE = 40;

interface Frame {
	/** Sub-draws of the batches and every other draw, per canvas frame. */
	subDraws: number;
	reads: number;
	uploads: number;
	rebuilds: number;
	frames: number;
}

/** A page with the viewport, the count hooks and a scene of boxes. */
async function scene(
	page: Page,
	options: {glass: number; opaque: number; shared?: number},
) {
	await open(page);
	await page.evaluate(async (o) => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});
		const opaque = new SDV.MaterialStandardData({
			color: "#66cc88",
			side: SDV.MATERIAL_SIDE.FRONT,
		});
		const glass = new SDV.MaterialStandardData({
			color: "#88bbdd",
			opacity: 0.35,
			alphaMode: SDV.MATERIAL_ALPHA.BLEND,
			side: SDV.MATERIAL_SIDE.DOUBLE,
		});
		const add = (name: string, geometry: any, material: any) => {
			geometry.material = material;
			const node = new SDV.TreeNode(name);
			node.addData(geometry);
			SDV.sceneTree.root.addChild(node);
			return node;
		};
		// Members that share one primitive come first, in the buffer too.
		const primitive = perf.boxGeometry(
			[0, 0, 0],
			[0.4, 0.4, 0.4],
		).primitive;
		for (let i = 0; i < (o.shared ?? 0); i++) {
			const node = add(
				`shared${i}`,
				new SDV.GeometryData(primitive, SDV.PRIMITIVE_MODE.TRIANGLES),
				opaque,
			);
			node.addTransformation({
				id: "place",
				matrix: [
					1,
					0,
					0,
					0,
					0,
					1,
					0,
					0,
					0,
					0,
					1,
					0,
					-2,
					-1.5 + i * 0.6,
					0,
					1,
				],
			});
		}
		for (let i = 0; i < o.opaque; i++)
			add(
				`opaque${i}`,
				perf.boxGeometry(
					[-0.4, -0.4, i * 1.2],
					[0.4, 0.4, i * 1.2 + 0.8],
				),
				opaque,
			);
		for (let i = 0; i < o.glass; i++)
			add(
				`glass${i}`,
				perf.boxGeometry(
					[1.0, -0.4, i * 1.2],
					[1.8, 0.4, i * 1.2 + 0.8],
				),
				glass,
			);
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.nextFrame();
		await perf.viewport.camera.set(
			[5, 3, -4],
			[0.6, 0, (Math.max(o.glass, o.opaque) * 1.2) / 2],
			{duration: 0},
		);

		// Count the draws of the context and the work of the batches.
		const state = {subDraws: 0, reads: 0, rebuilds: 0};
		const gl = perf.gl;
		const multi = gl.getExtension("WEBGL_multi_draw");
		const wrap = (
			target: any,
			key: string,
			count: (a: any[]) => number,
		) => {
			const original = target[key];
			target[key] = function (...args: any[]) {
				state.subDraws += count(args);
				return original.apply(this, args);
			};
		};
		if (multi) {
			wrap(multi, "multiDrawElementsWEBGL", (a) => a[6]);
			wrap(multi, "multiDrawArraysWEBGL", (a) => a[5]);
		}
		for (const key of [
			"drawElements",
			"drawArrays",
			"drawElementsInstanced",
			"drawArraysInstanced",
		])
			wrap(gl, key, () => 1);
		const batches = () => {
			const found = new Set<any>();
			SDV.sceneTree.root.traverse((node: any) => {
				for (const data of node.data ?? []) {
					const batch =
						data.convertedObject?.[perf.viewport.id]?.userData
							?.batchedMesh;
					if (batch) found.add(batch);
				}
			});
			return [...found];
		};
		for (const batch of batches()) {
			const original = batch.getBoundingSphereAt.bind(batch);
			batch.getBoundingSphereAt = (...args: any[]) => {
				state.reads++;
				return original(...args);
			};
		}
		const uploads = () =>
			batches().reduce(
				(n: number, b: any) =>
					n +
					b._indirectTexture.version +
					(b._rangeIndirect?.version ?? 0),
				0,
			);
		const rebuilds = () =>
			batches().reduce(
				(n: number, b: any) => n + (b.rangeRebuilds ?? 0),
				0,
			);
		(window as any).__count = {
			batches,
			/** Draws what `action` makes the viewer draw. */
			async frame(action: () => void): Promise<any> {
				await perf.nextFrame();
				const uploadsBefore = uploads();
				const rebuildsBefore = rebuilds();
				state.subDraws = 0;
				state.reads = 0;
				perf.renders.length = 0;
				action();
				perf.viewport.update();
				await perf.nextFrame();
				const frames = perf.renders.filter(
					(item: any) => item.target === null,
				).length;
				return {
					subDraws: state.subDraws,
					reads: state.reads,
					uploads: uploads() - uploadsBefore,
					rebuilds: rebuilds() - rebuildsBefore,
					frames,
				};
			},
		};
	}, options);
}

/** An orbit step: another camera position, the same scene. */
function orbit(page: Page, step: number): Promise<Frame> {
	return page.evaluate((s) => {
		const perf = (window as any).__perf;
		return (window as any).__count.frame(() => {
			const camera = perf.viewport.camera;
			const a = (s * Math.PI) / 180;
			const x = camera.position[0] - camera.target[0];
			const y = camera.position[1] - camera.target[1];
			camera.position = [
				camera.target[0] + x * Math.cos(a) - y * Math.sin(a),
				camera.target[1] + x * Math.sin(a) + y * Math.cos(a),
				camera.position[2],
			];
		});
	}, step);
}

/** Show or hide one node, the way the direct hide path does. */
function setVisible(
	page: Page,
	name: string,
	visible: boolean,
): Promise<Frame> {
	return page.evaluate(
		([n, v]) => {
			const SDV = (window as any).SDV;
			return (window as any).__count.frame(() => {
				const node = SDV.sceneTree.root.children.find(
					(child: {name: string}) => child.name === n,
				);
				node.visible = v;
				SDV.sceneTree.root.updateVersion();
			});
		},
		[name, visible] as const,
	);
}

/** Ranges of every batch, and the draws per frame the lists stand for. */
function batchRanges(page: Page) {
	return page.evaluate(() =>
		(window as any).__count.batches().map((b: any) => ({
			ranges: b.drawRangeCount,
			transparent: b.material.transparent,
			sort: b.sortObjects,
			cull: b.perObjectFrustumCulled,
		})),
	) as Promise<
		{ranges: number; transparent: boolean; sort: boolean; cull: boolean}[]
	>;
}

function perFrame(frame: Frame, key: "subDraws" | "reads") {
	expect(frame.frames, JSON.stringify(frame)).toBeGreaterThan(0);
	return frame[key] / frame.frames;
}

/** Fraction of pixels that differ, and the largest difference in one channel. */
async function compare(page: Page, a: string, b: string) {
	return page.evaluate(
		async ([first, second]) => {
			const load = async (url: string) => {
				const image = new Image();
				image.src = url;
				await image.decode();
				const canvas = document.createElement("canvas");
				canvas.width = image.width;
				canvas.height = image.height;
				const context = canvas.getContext("2d")!;
				context.drawImage(image, 0, 0);
				return context.getImageData(0, 0, image.width, image.height)
					.data;
			};
			const x = await load(first);
			const y = await load(second);
			let differing = 0;
			let maxLevels = 0;
			for (let i = 0; i < x.length; i += 4) {
				let d = 0;
				for (let c = 0; c < 3; c++)
					d = Math.max(d, Math.abs(x[i + c] - y[i + c]));
				if (d > 0) differing++;
				maxLevels = Math.max(maxLevels, d);
			}
			return {
				pixels: differing,
				fraction: differing / (x.length / 4),
				maxLevels,
			};
		},
		[a, b] as const,
	);
}

function screenshot(page: Page): Promise<string> {
	return page.evaluate(async () => {
		const perf = (window as any).__perf;
		await perf.nextFrame();
		return perf.viewport.getScreenshot();
	});
}

function setRanges(page: Page, on: boolean) {
	return page.evaluate(async (value) => {
		const perf = (window as any).__perf;
		perf.viewport.batchDrawRanges = value;
		await perf.nextFrame();
	}, on);
}

test("SS-10682 1: an orbit frame draws one range per batch and pass and does no per-member work", async ({
	page,
	context,
}) => {
	for (const size of [GLASS, GLASS * 4]) {
		// A fresh page per size: the viewport and the hooks are per page.
		const current = size === GLASS ? page : await context.newPage();
		await scene(current, {glass: size, opaque: size});
		await orbit(current, 3);
		const frame = await orbit(current, 3);
		const lists = await batchRanges(current);
		const message = JSON.stringify({size, frame, lists});
		// One glass batch and one opaque batch, each one range.
		expect(lists.length, message).toBe(2);
		for (const list of lists) {
			expect(list.ranges, message).toBe(1);
			expect(list.sort, message).toBe(false);
			expect(list.cull, message).toBe(false);
		}
		// The glass batch is drawn twice (back faces, front faces), the
		// opaque batch once.
		expect(perFrame(frame, "subDraws"), message).toBe(3);
		expect(frame.reads, message).toBe(0);
		expect(frame.uploads, message).toBe(0);
		expect(frame.rebuilds, message).toBe(0);
	}
});

test("SS-10682 2: with the switch off the frame has today's list", async ({
	page,
}) => {
	await scene(page, {glass: GLASS, opaque: OPAQUE});
	await setRanges(page, false);
	await orbit(page, 3);
	const frame = await orbit(page, 3);
	const lists = await batchRanges(page);
	const message = JSON.stringify({frame, lists});
	const glass = lists.find((list) => list.transparent)!;
	const opaque = lists.find((list) => !list.transparent)!;
	// The glass batch is sorted and culled per member, the opaque one only
	// keeps a fixed list.
	expect(glass.sort, message).toBe(true);
	expect(glass.cull, message).toBe(true);
	expect(opaque.sort, message).toBe(false);
	expect(frame.reads, message).toBeGreaterThan(0);
	expect(frame.uploads, message).toBeGreaterThan(0);
	// One sub-draw per opaque member, two per visible glass member.
	expect(perFrame(frame, "subDraws"), message).toBeGreaterThan(OPAQUE + 2);
	expect(frame.rebuilds, message).toBe(0);

	await setRanges(page, true);
	const again = await orbit(page, 3);
	expect(perFrame(again, "subDraws"), JSON.stringify(again)).toBe(3);
	expect(again.reads, JSON.stringify(again)).toBe(0);
});

test("SS-10682 3: hide, show and move one member", async ({page}) => {
	await scene(page, {glass: GLASS, opaque: OPAQUE});
	await orbit(page, 3);
	const base = await orbit(page, 3);
	expect(perFrame(base, "subDraws")).toBe(3);

	// A member in the middle of the glass batch splits it in two ranges.
	const hidden = await setVisible(page, "glass5", false);
	expect(hidden.rebuilds, JSON.stringify(hidden)).toBe(1);
	// Glass: 2 ranges x 2 passes, opaque: 1.
	expect(perFrame(hidden, "subDraws"), JSON.stringify(hidden)).toBe(5);
	const after = await orbit(page, 3);
	expect(after.rebuilds, JSON.stringify(after)).toBe(0);
	expect(perFrame(after, "subDraws"), JSON.stringify(after)).toBe(5);

	const shown = await setVisible(page, "glass5", true);
	expect(shown.rebuilds, JSON.stringify(shown)).toBe(1);
	expect(perFrame(shown, "subDraws"), JSON.stringify(shown)).toBe(3);

	// Moving a member writes its matrix and leaves the list alone.
	const before = await screenshot(page);
	const moved = await page.evaluate(() => {
		const SDV = (window as any).SDV;
		return (window as any).__count.frame(() => {
			const node = SDV.sceneTree.root.children.find(
				(child: {name: string}) => child.name === "glass5",
			);
			node.addTransformation({
				id: "move",
				matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1.5, 1],
			});
			SDV.sceneTree.root.updateVersion();
		});
	});
	expect(moved.rebuilds, JSON.stringify(moved)).toBe(0);
	expect(perFrame(moved, "subDraws"), JSON.stringify(moved)).toBe(3);
	const difference = await compare(page, before, await screenshot(page));
	expect(difference.pixels, JSON.stringify(difference)).toBeGreaterThan(0);
});

test("SS-10682 4: ranges draw the opaque batch identically", async ({page}) => {
	await scene(page, {glass: GLASS, opaque: OPAQUE});
	const result: Record<string, unknown> = {};
	// Opaque first: hide every glass member.
	await page.evaluate(() => {
		const SDV = (window as any).SDV;
		for (const node of SDV.sceneTree.root.children)
			if (node.name.startsWith("glass")) node.visible = false;
		SDV.sceneTree.root.updateVersion();
		(window as any).__perf.viewport.update();
	});
	const opaqueOn = await screenshot(page);
	await setRanges(page, false);
	const opaqueOff = await screenshot(page);
	result.opaque = await compare(page, opaqueOn, opaqueOff);
	expect((result.opaque as any).pixels, JSON.stringify(result)).toBe(0);
});

test("SS-10682 5: members that share a geometry are a range each, the others join", async ({
	page,
}) => {
	await scene(page, {glass: 0, opaque: 4, shared: 4});
	await orbit(page, 3);
	const frame = await orbit(page, 3);
	const lists = await batchRanges(page);
	const message = JSON.stringify({frame, lists});
	expect(lists.length, message).toBe(1);
	// Four members of one geometry (one range each) and four own geometries
	// that sit next to each other (one range).
	expect(lists[0].ranges, message).toBe(5);
	expect(perFrame(frame, "subDraws"), message).toBe(5);
	// The same picture as the per-member list.
	const on = await screenshot(page);
	await setRanges(page, false);
	const off = await screenshot(page);
	expect((await compare(page, on, off)).pixels, message).toBe(0);
});

test("SS-10682 6: blended glass of the AEC facade is drawn closely in fixed order", async ({
	page,
}) => {
	await page.clock.install({time: new Date("2026-01-01T00:00:00Z")});
	await openViewer(page, "/index.html");
	await createScene(
		page,
		{id: "SS-10682", shadows: false, ssao: false},
		{...AEC_DEFAULT, floors: 2, glassBlend: true},
	);
	await settle(page);
	const shot = async () => {
		await page.clock.runFor(SETTLE_MS);
		return page.evaluate(() =>
			(window as any).__probe.viewport.getScreenshot(),
		);
	};
	const on = await shot();
	await page.evaluate(() => {
		(window as any).__probe.viewport.batchDrawRanges = false;
	});
	const off = await shot();
	const difference = await compare(page, on, off);
	const message = JSON.stringify(difference);
	// The glass is not sorted far-to-near any more (Michael, SS-10682).
	// Where panes overlap, the blend can differ slightly.
	expect(difference.fraction, message).toBeLessThan(0.01);
	expect(difference.maxLevels, message).toBeLessThanOrEqual(16);
});
