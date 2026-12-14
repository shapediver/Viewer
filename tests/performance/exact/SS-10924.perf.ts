import {expect, firefox, type Page} from "@playwright/test";
import fs from "fs";
import {open, test} from "./harness";

const FIREFOX_HEADLESS = true;

/**
 * SS-10924: without WEBGL_multi_draw (Firefox) three.js draws one call per
 * range of a batch. Members that share one geometry are one range each, so a
 * scene of repeated parts drew one call per part. A batch without multi-draw
 * now gives every member its own copy of its geometry, so neighbours join
 * into one range, as long as the copies fit the batch limits (1,000,000
 * vertices, 3,000,000 indices) and the budget of 2,000,000 extra copied
 * vertices per viewport. With the extension (Chrome) nothing changes.
 *
 * Chrome runs these tests with the extension hidden; one test runs Firefox,
 * which has no extension. Counted per frame: the sub-draws, which are the
 * draw calls here. Nothing is timed.
 *
 * Helpers are copied from SS-10682, which proves 5 ranges and 5 sub-draws for
 * the scene below with sharing.
 */

interface Frame {
	subDraws: number;
	rebuilds: number;
	frames: number;
}

/** Hide WEBGL_multi_draw the way a browser without it does. */
async function hideMultiDraw(page: Page) {
	await page.addInitScript(() => {
		for (const proto of [
			(window as any).WebGL2RenderingContext?.prototype,
			(window as any).WebGLRenderingContext?.prototype,
		]) {
			if (!proto) continue;
			const getExtension = proto.getExtension;
			proto.getExtension = function (name: string) {
				return name === "WEBGL_multi_draw"
					? null
					: getExtension.call(this, name);
			};
			const supported = proto.getSupportedExtensions;
			proto.getSupportedExtensions = function () {
				const list = supported.call(this);
				return list
					? list.filter((n: string) => n !== "WEBGL_multi_draw")
					: list;
			};
		}
	});
}

/** A page with the viewport, the count hooks and a scene of boxes. */
async function scene(
	page: Page,
	options: {
		opaque: number;
		shared: number;
		big?: number;
		bigVertices?: number;
		bigWidth?: number;
	},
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
		const add = (name: string, geometry: any, material: any) => {
			geometry.material = material;
			const node = new SDV.TreeNode(name);
			node.addData(geometry);
			SDV.sceneTree.root.addChild(node);
			return node;
		};
		const place = (node: any, x: number, y: number, z: number) =>
			node.addTransformation({
				id: "place",
				matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1],
			});
		const primitive = perf.boxGeometry(
			[0, 0, 0],
			[0.4, 0.4, 0.4],
		).primitive;
		(window as any).__shared = primitive;
		for (let i = 0; i < o.shared; i++)
			place(
				add(
					`shared${i}`,
					new SDV.GeometryData(
						primitive,
						SDV.PRIMITIVE_MODE.TRIANGLES,
					),
					opaque,
				),
				-2,
				-1.5 + i * 0.6,
				0,
			);
		for (let i = 0; i < o.opaque; i++)
			add(
				`opaque${i}`,
				perf.boxGeometry(
					[-0.4, -0.4, i * 1.2],
					[0.4, 0.4, i * 1.2 + 0.8],
				),
				opaque,
			);
		if (o.big) {
			// One primitive of 34,001 vertices on a 185 wide grid (the last
			// row has 146 vertices) and two triangles over its corners,
			// vertices 0, 184, 33,855 and 34,000: the copies of 30 members
			// are over the 1,000,000 vertex limit. The picture compare of
			// the tests guards that the range list draws what the
			// per-member list draws; both read the same index buffer, so it
			// does not test the index offsets.
			const count = o.bigVertices ?? 34001;
			const width = o.bigWidth ?? 185;
			const last = count - 1;
			const positions = new Float32Array(count * 3);
			for (let i = 0; i < count; i++) {
				positions[i * 3] = (i % width) * 0.001;
				positions[i * 3 + 1] = Math.floor(i / width) * 0.001;
			}
			// Clockwise seen from +Z: the camera is at negative z.
			const indices = new Uint32Array([
				0,
				last,
				width - 1,
				0,
				Math.floor(last / width) * width,
				last,
			]);
			const big = new SDV.PrimitiveData(
				{
					POSITION: new SDV.AttributeData(
						positions,
						3,
						12,
						0,
						4,
						false,
						positions.length,
					),
				},
				new SDV.AttributeData(
					indices,
					1,
					4,
					0,
					4,
					false,
					indices.length,
				),
			);
			(window as any).__big = big;
			for (let i = 0; i < o.big; i++)
				place(
					add(
						`big${i}`,
						new SDV.GeometryData(big, SDV.PRIMITIVE_MODE.TRIANGLES),
						opaque,
					),
					i * 0.5,
					0,
					0,
				);
		}
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.nextFrame();
		await perf.viewport.camera.set(
			[5, 3, -4],
			[0.6, 0, (o.opaque * 1.2) / 2],
			{duration: 0},
		);

		// Count the draws of the context and the range-list rebuilds.
		const state = {subDraws: 0};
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
		const rebuilds = () =>
			batches().reduce(
				(n: number, b: any) => n + (b.rangeRebuilds ?? 0),
				0,
			);
		(window as any).__count = {
			batches,
			async frame(action: () => void): Promise<any> {
				await perf.nextFrame();
				const rebuildsBefore = rebuilds();
				state.subDraws = 0;
				perf.renders.length = 0;
				action();
				perf.viewport.update();
				await perf.nextFrame();
				const frames = perf.renders.filter(
					(item: any) => item.target === null,
				).length;
				return {
					subDraws: state.subDraws,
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

function batchRanges(page: Page) {
	return page.evaluate(() =>
		(window as any).__count
			.batches()
			.map((b: any) => ({ranges: b.drawRangeCount})),
	) as Promise<{ranges: number}[]>;
}

function perFrame(frame: Frame) {
	expect(frame.frames, JSON.stringify(frame)).toBeGreaterThan(0);
	return frame.subDraws / frame.frames;
}

/** Number of differing pixels and their box in image pixels. */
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
				return {
					width: image.width,
					height: image.height,
					data: context.getImageData(0, 0, image.width, image.height)
						.data,
				};
			};
			const x = await load(first);
			const y = await load(second);
			let pixels = 0;
			const box = {minX: Infinity, minY: Infinity, maxX: -1, maxY: -1};
			for (let i = 0; i < x.data.length; i += 4) {
				let d = 0;
				for (let c = 0; c < 3; c++)
					d = Math.max(d, Math.abs(x.data[i + c] - y.data[i + c]));
				if (d === 0) continue;
				pixels++;
				const p = i / 4;
				const px = p % x.width;
				const py = Math.floor(p / x.width);
				box.minX = Math.min(box.minX, px);
				box.maxX = Math.max(box.maxX, px);
				box.minY = Math.min(box.minY, py);
				box.maxY = Math.max(box.maxY, py);
			}
			return {pixels, box, width: x.width, height: x.height};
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

/** The batch draws something: hiding the "big" nodes changes the picture. */
async function expectDrawn(page: Page, message: string) {
	const show = (visible: boolean) =>
		page.evaluate(async (v) => {
			const SDV = (window as any).SDV;
			for (const child of SDV.sceneTree.root.children)
				if (
					child.name.startsWith("big") ||
					child.name.startsWith("added")
				)
					child.visible = v;
			SDV.sceneTree.root.updateVersion();
			await (window as any).__perf.nextFrame();
		}, visible);
	const shown = await screenshot(page);
	await show(false);
	const hidden = await screenshot(page);
	await show(true);
	expect(
		(await compare(page, shown, hidden)).pixels,
		message,
	).toBeGreaterThan(0);
}

function setRanges(page: Page, on: boolean) {
	return page.evaluate(async (value) => {
		const perf = (window as any).__perf;
		perf.viewport.batchDrawRanges = value;
		await perf.nextFrame();
	}, on);
}

/** Shared members join into one range; the picture is the per-member one. */
async function expectJoined(page: Page) {
	await scene(page, {opaque: 4, shared: 4});
	await orbit(page, 3);
	const frame = await orbit(page, 3);
	const lists = await batchRanges(page);
	const message = JSON.stringify({frame, lists});
	expect(lists.length, message).toBe(1);
	// Before SS-10924: 5 ranges (one per shared member, one for the four own
	// geometries) and 5 sub-draws per frame (SS-10682 test 5).
	expect(lists[0].ranges, message).toBe(1);
	expect(perFrame(frame), message).toBe(1);
	const on = await screenshot(page);
	await setRanges(page, false);
	const off = await screenshot(page);
	expect((await compare(page, on, off)).pixels, message).toBe(0);
}

test.describe("Chrome without WEBGL_multi_draw", () => {
	test.beforeEach(async ({page}) => {
		await hideMultiDraw(page);
	});

	test("SS-10924 1: members that share a geometry join into one range", async ({
		page,
	}) => {
		await expectJoined(page);
		const hidden = await page.evaluate(
			() =>
				(window as any).__perf.gl.getExtension("WEBGL_multi_draw") ===
				null,
		);
		expect(hidden).toBe(true);
	});

	test("SS-10924 2: hide, show, recolor and pick a shared member", async ({
		page,
	}) => {
		await scene(page, {opaque: 4, shared: 4});
		await orbit(page, 3);
		expect((await batchRanges(page))[0].ranges).toBe(1);
		const base = await screenshot(page);

		// Hide shared1: shared0 | shared2 .. opaque3 are two ranges. Before
		// SS-10924 the list had 5 ranges and hiding shared1 left 4.
		const hidden = await setVisible(page, "shared1", false);
		expect((await batchRanges(page))[0].ranges).toBe(2);
		expect(perFrame(hidden), JSON.stringify(hidden)).toBe(2);
		const without = await screenshot(page);
		expect((await compare(page, base, without)).pixels).toBeGreaterThan(0);

		const shown = await setVisible(page, "shared1", true);
		expect((await batchRanges(page))[0].ranges).toBe(1);
		expect(perFrame(shown), JSON.stringify(shown)).toBe(1);
		expect((await compare(page, base, await screenshot(page))).pixels).toBe(
			0,
		);

		// Recolor shared2 with a color-only variant: only that member changes
		// (the batch key ignores the base color; the tint is setColorAt).
		const recolored = await page.evaluate(() => {
			const SDV = (window as any).SDV;
			return (window as any).__count.frame(() => {
				const node = SDV.sceneTree.root.children.find(
					(child: {name: string}) => child.name === "shared2",
				);
				node.data[0].material = new SDV.MaterialStandardData({
					color: "#cc3344",
					side: SDV.MATERIAL_SIDE.FRONT,
				});
				SDV.sceneTree.root.updateVersion();
			});
		});
		expect((await batchRanges(page)).length).toBe(1);
		expect((await batchRanges(page))[0].ranges).toBe(1);
		expect(recolored.rebuilds, JSON.stringify(recolored)).toBe(0);
		expect(perFrame(recolored), JSON.stringify(recolored)).toBe(1);
		const colored = await compare(page, base, await screenshot(page));
		// The box of the shared2 member on the screenshot.
		const corners = await page.evaluate((imageWidth) => {
			const perf = (window as any).__perf;
			const canvas = document.getElementById("canvas")!;
			const rect = canvas.getBoundingClientRect();
			const xs: number[] = [];
			const ys: number[] = [];
			for (let i = 0; i < 8; i++) {
				const p = perf.viewport.convert3Dto2D([
					-2 + (i & 1 ? 0.4 : 0),
					-1.5 + 2 * 0.6 + (i & 2 ? 0.4 : 0),
					i & 4 ? 0.4 : 0,
				]).client;
				xs.push(p[0] - rect.left);
				ys.push(p[1] - rect.top);
			}
			return {
				minX: Math.min(...xs),
				maxX: Math.max(...xs),
				minY: Math.min(...ys),
				maxY: Math.max(...ys),
				scale: imageWidth / rect.width,
			};
		}, colored.width);
		const message = JSON.stringify({colored, corners});
		expect(colored.pixels, message).toBeGreaterThan(0);
		const s = corners.scale;
		expect(colored.box.minX, message).toBeGreaterThanOrEqual(
			corners.minX * s - 2,
		);
		expect(colored.box.maxX, message).toBeLessThanOrEqual(
			corners.maxX * s + 2,
		);
		expect(colored.box.minY, message).toBeGreaterThanOrEqual(
			corners.minY * s - 2,
		);
		expect(colored.box.maxY, message).toBeLessThanOrEqual(
			corners.maxY * s + 2,
		);

		// Pick: the ray at the middle of each shared member hits that member
		// and no other shared member.
		const picks = await page.evaluate(() => {
			const perf = (window as any).__perf;
			const names: string[] = [];
			for (let i = 0; i < 4; i++) {
				const p = perf.viewport.convert3Dto2D([
					-2 + 0.2,
					-1.5 + i * 0.6 + 0.2,
					0.2,
				]).client;
				const ray = perf.viewport.pointerEventToRay({
					clientX: p[0],
					clientY: p[1],
				});
				const hits = perf.viewport.raytraceScene(
					ray.origin,
					ray.direction,
				);
				names.push(hits[0]?.node.name ?? "-");
			}
			return names;
		});
		expect(picks).toEqual(["shared0", "shared1", "shared2", "shared3"]);
	});

	test("SS-10924 5: replace, remove and add a shared member", async ({
		page,
	}) => {
		test.setTimeout(300_000);
		await scene(page, {opaque: 4, shared: 4});
		await orbit(page, 3);
		expect((await batchRanges(page))[0].ranges).toBe(1);

		// The picture of the range list is the picture of the per-member list.
		const expectSamePicture = async (message: string) => {
			const on = await screenshot(page);
			await setRanges(page, false);
			const off = await screenshot(page);
			await setRanges(page, true);
			await orbit(page, 0);
			expect((await compare(page, on, off)).pixels, message).toBe(0);
		};
		const change = (action: string, name: string, index = 0) =>
			page.evaluate(
				([a, n, i]) => {
					const SDV = (window as any).SDV;
					const perf = (window as any).__perf;
					return (window as any).__count.frame(() => {
						const root = SDV.sceneTree.root;
						const find = (x: string) =>
							root.children.find(
								(child: {name: string}) => child.name === x,
							);
						if (a === "replace") {
							// A scene update replaces the node's geometry data.
							const node = find(n);
							const old = node.data[0];
							const next = new SDV.GeometryData(
								perf.boxGeometry([0, 0, 0], [0.3, 0.3, 0.3])
									.primitive,
								SDV.PRIMITIVE_MODE.TRIANGLES,
							);
							next.material = old.material;
							node.removeData(old);
							node.addData(next);
							node.updateVersion();
						} else if (a === "remove") {
							root.removeChild(find(n));
						} else {
							const geometry = new SDV.GeometryData(
								(window as any).__shared,
								SDV.PRIMITIVE_MODE.TRIANGLES,
							);
							geometry.material =
								find("opaque0").data[0].material;
							const node = new SDV.TreeNode(n);
							node.addData(geometry);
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
									-1.5 + (i as number) * 0.6,
									0,
									1,
								],
							});
							root.addChild(node);
						}
						root.updateVersion();
					});
				},
				[action, name, index] as [string, string, number],
			);
		const state = async () => ({
			lists: await batchRanges(page),
			frame: await orbit(page, 3),
		});

		// detach: the last member of the batch leaves, one range remains.
		await change("remove", "opaque3");
		let now = await state();
		let message = JSON.stringify({now});
		expect(now.lists.length, message).toBe(1);
		expect(now.lists[0].ranges, message).toBe(1);
		expect(perFrame(now.frame), message).toBe(1);

		// detach: a middle member leaves, the batch splits in two ranges.
		await change("remove", "shared2");
		now = await state();
		message = JSON.stringify({now});
		expect(now.lists[0].ranges, message).toBe(2);
		expect(perFrame(now.frame), message).toBe(2);
		await expectSamePicture(message);

		// tryAdd: a node with the shared primitive takes a free instance and
		// gets its own copy. optimize() packs the buffer after the removals, so
		// the copy lands at the end of the buffer; the list is one range again.
		await change("add", "added", 2);
		now = await state();
		message = JSON.stringify({now});
		expect(now.lists.length, message).toBe(1);
		expect(now.lists[0].ranges, message).toBe(1);
		expect(perFrame(now.frame), message).toBe(1);
		await expectSamePicture(message);

		// replace: shared1 gets another primitive through a new GeometryData
		// (new id), so this is remove + add, not replaceInPlace (test 7). The
		// second range comes from the hole the removed member leaves. Only
		// shared1 changes in the picture.
		const before = await screenshot(page);
		const replaced = await change("replace", "shared1");
		now = await state();
		message = JSON.stringify({replaced, now});
		expect(now.lists.length, message).toBe(1);
		expect(now.lists[0].ranges, message).toBe(2);
		expect(perFrame(now.frame), message).toBe(2);
		// The range list is rebuilt once for the changed member, no more.
		expect(replaced.rebuilds, message).toBe(1);
		await orbit(page, -3);
		const after = await compare(page, before, await screenshot(page));
		expect(after.pixels, message).toBeGreaterThan(0);
		await expectSamePicture(message);
	});

	test("SS-10924 3: copies over the batch limit split the chunk", async ({
		page,
	}) => {
		// 30 members of 34,001 vertices: the copies would be 1,020,030
		// vertices, over MAX_VERTICES (1,000,000). pack() counts copies, so
		// the chunks are 29 members (986,029 vertices) and 1 member. The
		// 29-member chunk copies (28 * 34,001 = 952,028 extra, within the 2M
		// budget) and is one range. The 1-member chunk stays a lone mesh, so it
		// is no batch.
		await scene(page, {opaque: 0, shared: 0, big: 30});
		await orbit(page, 3);
		const lists = await batchRanges(page);
		const message = JSON.stringify(lists);
		expect(lists.length, message).toBe(1);
		expect(lists[0].ranges, message).toBe(1);
		await expectDrawn(page, message);
		const on = await screenshot(page);
		await setRanges(page, false);
		const off = await screenshot(page);
		expect((await compare(page, on, off)).pixels, message).toBe(0);
	});

	test("SS-10924 7: replace a copy in place keeps one range", async ({
		page,
	}) => {
		await scene(page, {opaque: 4, shared: 4});
		await orbit(page, 3);
		expect((await batchRanges(page))[0].ranges).toBe(1);
		const before = await screenshot(page);
		// The batch object must survive: replaceInPlace, not rebuildChunk.
		await page.evaluate(() => {
			(window as any).__batchBefore = (
				window as any
			).__count.batches()[0];
		});
		// The same GeometryData id (same member id `${node.id}:${data.id}`)
		// with another primitive. reconcile() finds the member, sees another
		// buffer and calls replaceInPlace first; the new box has as many
		// vertices as the copy, so it overwrites the copy's space.
		const replaced = await page.evaluate(() => {
			const SDV = (window as any).SDV;
			const perf = (window as any).__perf;
			return (window as any).__count.frame(() => {
				const root = SDV.sceneTree.root;
				const node = root.children.find(
					(child: {name: string}) => child.name === "shared1",
				);
				const old = node.data[0];
				const next = new SDV.GeometryData(
					perf.boxGeometry([0, 0, 0], [0.3, 0.3, 0.3]).primitive,
					SDV.PRIMITIVE_MODE.TRIANGLES,
					old.material,
					[],
					null,
					undefined,
					true,
					old.id,
				);
				node.removeData(old);
				node.addData(next);
				node.updateVersion();
				root.updateVersion();
			});
		});
		const lists = await batchRanges(page);
		const frame = await orbit(page, 0);
		const message = JSON.stringify({replaced, lists, frame});
		expect(lists.length, message).toBe(1);
		expect(lists[0].ranges, message).toBe(1);
		expect(perFrame(frame), message).toBe(1);
		expect(replaced.rebuilds, message).toBe(1);
		const same = await page.evaluate(
			() =>
				(window as any).__count.batches()[0] ===
				(window as any).__batchBefore,
		);
		expect(same, message).toBe(true);
		const on = await screenshot(page);
		expect(
			(await compare(page, before, on)).pixels,
			message,
		).toBeGreaterThan(0);
		await setRanges(page, false);
		const off = await screenshot(page);
		expect((await compare(page, on, off)).pixels, message).toBe(0);
	});

	test("SS-10924 6: copies stop at 2M extra vertices per viewport", async ({
		page,
	}) => {
		// 70 members of 34,001 vertices: two copy chunks of 29 (952,028 extra
		// vertices each, total 1,904,056, room left 95,944). A large member
		// starts a copy chunk only with room for 8 members' copies (7 *
		// 34,001 = 238,007); a smaller chunk would be few large and stay lone
		// meshes. So the other 12 members share one geometry in one batch: 12
		// ranges.
		await scene(page, {opaque: 0, shared: 0, big: 70});
		await orbit(page, 3);
		const lists = await batchRanges(page);
		const message = JSON.stringify(lists);
		expect(
			lists.map((l) => l.ranges).sort((a, b) => a - b),
			message,
		).toEqual([1, 1, 12]);
	});

	test("SS-10924 9: members past the budget share in one batch", async ({
		page,
	}) => {
		// 300 members of 10,000 vertices: two copy chunks of 100 (990,000
		// extra each, room left 20,000), a third of 3 members (2 * 10,000
		// extra, room 0) and the other 97 members in one shared batch: 97
		// ranges. Without `planned` pack() would size every chunk by copies
		// and the result would be [1, 1, 100]: one shared batch of 100.
		await scene(page, {
			opaque: 0,
			shared: 0,
			big: 300,
			bigVertices: 10_000,
			bigWidth: 100,
		});
		await orbit(page, 3);
		const lists = await batchRanges(page);
		const message = JSON.stringify(lists);
		expect(
			lists.map((l) => l.ranges).sort((a, b) => a - b),
			message,
		).toEqual([1, 1, 1, 97]);
	});

	test("SS-10924 8: a member added past the budget shares, not copies", async ({
		page,
	}) => {
		// 203 members of 10,000 vertices (100 x 100 grid): chunks of 100, 100
		// and 3 (the 3 are not few large: 10,000 < 20,000 per member). Extra
		// copied vertices: 990,000 + 990,000 + 20,000 = 2,000,000, exactly
		// COPY_BUDGET, so every chunk copies and is one range. The third batch
		// has room for more members.
		await scene(page, {
			opaque: 0,
			shared: 0,
			big: 203,
			bigVertices: 10_000,
			bigWidth: 100,
		});
		await orbit(page, 3);
		const lists = await batchRanges(page);
		const message = JSON.stringify(lists);
		expect(
			lists.map((l) => l.ranges).sort((a, b) => a - b),
			message,
		).toEqual([1, 1, 1]);
		await expectDrawn(page, message);

		// Credit: a copy member leaves, its extra vertices are given back, so
		// a new node with the same primitive copies and joins (3 ranges stay
		// [1, 1, 1]). With a no-op creditCopy it would attach shared; the
		// ranges still read [1, 1, 1] here and the difference shows at the
		// last step below ([1, 1, 4] instead of [1, 1, 3]).
		await page.evaluate(() => {
			const SDV = (window as any).SDV;
			const root = SDV.sceneTree.root;
			root.removeChild(
				root.children.find(
					(child: {name: string}) => child.name === "big202",
				),
			);
			root.updateVersion();
		});
		await orbit(page, 3);
		const removed = await batchRanges(page);
		expect(
			removed.map((l) => l.ranges).sort((a, b) => a - b),
			JSON.stringify(removed),
		).toEqual([1, 1, 1]);
		await page.evaluate(() => {
			const SDV = (window as any).SDV;
			const root = SDV.sceneTree.root;
			const geometry = new SDV.GeometryData(
				(window as any).__big,
				SDV.PRIMITIVE_MODE.TRIANGLES,
			);
			geometry.material = root.children.find(
				(child: {name: string}) => child.name === "big0",
			).data[0].material;
			const node = new SDV.TreeNode("credited");
			node.addData(geometry);
			node.addTransformation({
				id: "place",
				matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.9, 0, 1],
			});
			root.addChild(node);
			root.updateVersion();
		});
		await orbit(page, 3);
		const credited = await batchRanges(page);
		expect(
			credited.map((l) => l.ranges).sort((a, b) => a - b),
			JSON.stringify(credited),
		).toEqual([1, 1, 1]);
		// The copy took the credit: the budget is at its edge again. The
		// last step proves it; a no-op creditCopy gives [1, 1, 4] there.

		// tryAdd past the budget: another copy would be 10,000 extra vertices
		// (2,010,000), so the two nodes attach shared: they do not join the
		// range of the copies. Observed: 3 ranges (the copies, and one range
		// per shared member). Two more copies would be 1 range.
		const add = (name: string, y: number) =>
			page.evaluate(
				([n, offset]) => {
					const SDV = (window as any).SDV;
					const root = SDV.sceneTree.root;
					const geometry = new SDV.GeometryData(
						(window as any).__big,
						SDV.PRIMITIVE_MODE.TRIANGLES,
					);
					geometry.material = root.children.find(
						(child: {name: string}) => child.name === "big0",
					).data[0].material;
					const node = new SDV.TreeNode(n);
					node.addData(geometry);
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
							0,
							offset,
							0,
							1,
						],
					});
					root.addChild(node);
					root.updateVersion();
				},
				[name, y] as [string, number],
			);
		await add("added0", 0.3);
		await add("added1", 0.6);
		await orbit(page, 3);
		const added = await batchRanges(page);
		const addedMessage = JSON.stringify(added);
		expect(
			added.map((l) => l.ranges).sort((a, b) => a - b),
			addedMessage,
		).toEqual([1, 1, 3]);
		const on = await screenshot(page);
		await setRanges(page, false);
		const off = await screenshot(page);
		expect((await compare(page, on, off)).pixels, addedMessage).toBe(0);
	});
});

// `test.use({browserName})` is not allowed in a describe group and the config
// sets Chrome, so this test launches Firefox itself. No extension is hidden.
test("SS-10924 4: Firefox has no WEBGL_multi_draw and draws shared members in one call", async ({
	baseURL,
}) => {
	// CI installs no Playwright Firefox (exact tests run on Chrome only).
	test.skip(
		!fs.existsSync(firefox.executablePath()),
		"Playwright Firefox is not installed",
	);
	const browser = await firefox.launch({
		channel: undefined,
		args: [],
		headless: FIREFOX_HEADLESS,
	});
	try {
		const context = await browser.newContext({
			baseURL,
			viewport: {width: 1280, height: 720},
			deviceScaleFactor: 1,
		});
		const page = await context.newPage();
		await expectJoined(page);
		// Why the test is Firefox: it has no multi-draw. Before SS-10924 it
		// drew 5 calls per frame here.
		const extension = await page.evaluate(
			() =>
				(window as any).__perf.gl.getExtension("WEBGL_multi_draw") ===
				null,
		);
		expect(extension).toBe(true);
	} finally {
		await browser.close();
	}
});
