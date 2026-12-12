import {expect, test, type Page} from "@playwright/test";
import {AEC_DEFAULT} from "../fixtures/aecScene";
import {openViewer} from "../fixtures/probe";
import {syntheticGlb} from "../syntheticGlb";

/**
 * SS-10880: in the attribute visualization every part that does not show
 * the chosen attribute is a "ghost", drawn with a copy of the default
 * material. App Builder sends `new MaterialUnlitData({color: "#ff0000",
 * opacity: 0.1})`. Such a ghost was transparent and wrote depth, so the
 * loader made a back and front material pair for it (SS-10483), and it
 * could not join a static batch: about two draws per ghost. A ghost with an
 * opacity between 0 and 1 now gets
 * `depthWrite = defaultMaterial.depthWrite ?? false`:
 * it is blended, has one material, and joins one `BatchedMesh` (two draws
 * per chunk). An explicit `depthWrite: true` on the default material keeps
 * the old path. Picking is unchanged.
 *
 * Software-safe: it counts main-pass draw calls (`renderer.info`), reads
 * the three.js objects and materials of the scene, and picks with the
 * pointer, and compares the canvas of the new and of the old path (loose
 * bound, with a wrong-opacity control). No timing. The counts are the same on SwiftShader and
 * on d3d11: 5 draws for 1 and for 2 floors (381 and 759 before), 7 for the
 * instanced scene (397 before).
 *
 * Scenes: the AEC tower with 1 and 2 floors (192 and 384 items, every 64th
 * item has the attribute `wall` and is drawn with its gradient colour, all
 * others are ghosts) and the GPU-instancing scene of `syntheticGlb` (4
 * meshes with 50 instances each, every 64th occurrence shown).
 */

const ASSET_HOST = "https://ss10880.viewertests.invalid";
const GHOST_OPACITY = 0.1;

interface Options {
	gpu?: boolean;
	floors?: number;
	/** `undefined` leaves `depthWrite` out of the default material. */
	depthWrite?: boolean;
	/** Adds hover to every item before the engine call. */
	hover?: boolean;
	/** Another ghost opacity, for the control of the pixel test. */
	ghostOpacity?: number;
}

/** Builds the scene, runs the engine and settles. Runs in the page. */
async function setup(page: Page, options: Options) {
	await page.route(`${ASSET_HOST}/**`, (route) =>
		route.fulfill({
			status: 200,
			contentType: "model/gltf-binary",
			body: syntheticGlb({
				meshes: 4,
				instancesPerMesh: 50,
				gridSize: 8,
				jitter: true,
			}),
		}),
	);
	await openViewer(page, "/index.html");
	await page.evaluate(
		async ({options, aec, href, opacity}) => {
			const probe = (window as any).__probe;
			const SDV = (window as any).SDV;
			const SDVAV = (window as any).SDVAttributeVisualization;
			await probe.createViewport({id: "p", shadows: false, ssao: false});
			const nodes: any[] = [];
			if (options.gpu) {
				const root = await SDV.DataEngine.instance.loadContent({
					format: "glb",
					href,
				});
				SDV.sceneTree.addNode(root);
				SDV.sceneTree.root.updateVersion();
				probe.viewport.update();
				root.traverse((n: any) => {
					if (
						n.data.some(
							(d: any) =>
								d.convertedObject?.[probe.viewport.id] !==
								undefined,
						)
					)
						nodes.push(n);
				});
				SDV.sceneTree.root.updateVersion();
				probe.viewport.update();
			} else {
				probe.build({...aec, floors: options.floors ?? 1});
				nodes.push(...probe.aec.items);
			}
			probe.viewport.show = true;
			// every 64th item has the attribute and is shown, the rest is ghost
			const shown = new Set<any>();
			nodes.forEach((item: any, i: number) => {
				if (i % 64 === 0) shown.add(item);
				item.addData(
					new SDV.SDTFItemData(
						"string",
						`item${i}`,
						i % 64 === 0
							? {
									wall: {typeHint: "double", value: i},
									zone: {typeHint: "string", value: "a"},
								}
							: {zone: {typeHint: "string", value: "a"}},
					),
				);
			});
			SDV.sceneTree.root.addData(
				new SDV.SDTFOverviewData({
					wall: [
						{
							typeHint: "double",
							count: 10,
							min: 0,
							max: nodes.length,
						},
					],
					zone: [
						{
							typeHint: "string",
							count: nodes.length,
							values: ["a"],
						},
					],
				}),
			);
			SDV.sceneTree.root.updateVersion();
			probe.viewport.update();

			const hovered: string[] = [];
			if (options.hover) {
				const {InteractionEngine, HoverManager, InteractionData} = (
					window as any
				).SDVInteractions;
				nodes.forEach((item: any) =>
					item.addData(new InteractionData({hover: true})),
				);
				const engine = new InteractionEngine(probe.viewport);
				const hover = new HoverManager();
				hover.effectMaterial = new SDV.MaterialStandardData({
					color: "#dddddd",
				});
				engine.addInteractionManager(hover);
				SDV.addListener(
					SDV.EVENTTYPE.INTERACTION.HOVER_ON,
					(e: any) => {
						for (const node of e.nodes) hovered.push(node.id);
					},
				);
				probe.viewport.update();
			}

			probe.viewport.type = SDV.RENDERER_TYPE.ATTRIBUTES;
			const engine = new SDVAV.AttributeVisualizationEngine(
				probe.viewport,
			);
			const props: any = {color: "#ff0000", opacity};
			if (options.depthWrite !== undefined)
				props.depthWrite = options.depthWrite;
			engine.updateDefaultMaterial(new SDV.MaterialUnlitData(props));
			engine.updateAttributes([
				{
					key: "wall",
					type: SDV.SDTF_TYPEHINT.DOUBLE,
					visualization:
						SDVAV.ATTRIBUTE_VISUALIZATION.GREEN_WHITE_RED,
				},
			]);

			const frame = () =>
				new Promise<void>((resolve) =>
					requestAnimationFrame(() => resolve()),
				);
			const signature = () => {
				let batches = 0;
				let members = 0;
				let meshes = 0;
				let arrays = 0;
				probe.scene.traverseVisible((o: any) => {
					if (o.isBatchedMesh) {
						batches++;
						members += o.instanceCount ?? 0;
					} else if (o.isMesh) meshes++;
					if (Array.isArray(o.material)) arrays++;
				});
				return [batches, members, meshes, arrays].join(",");
			};
			// Settled: the scene has the same shape for 8 frames in a row and
			// every shader has compiled.
			let last = "";
			let same = 0;
			for (let i = 0; i < 600 && same < 8; i++) {
				probe.viewport.update();
				await frame();
				const now = signature();
				same = now === last && probe.programsReady() ? same + 1 : 0;
				last = now;
			}
			if (same < 8) throw new Error("The scene did not settle");

			(window as any).__ss10880 = {nodes, shown, hovered};
		},
		{
			options,
			aec: AEC_DEFAULT,
			href: `${ASSET_HOST}/m.glb`,
			opacity: options.ghostOpacity ?? GHOST_OPACITY,
		},
	);
}

/** One counted frame and what the scene holds. */
async function measure(page: Page) {
	return await page.evaluate(
		async ({opacity}) => {
			const probe = (window as any).__probe;
			const {nodes, shown} = (window as any).__ss10880;
			const viewportId = probe.viewport.id;
			probe.reset();
			probe.viewport.render();
			for (let i = 0; i < 100 && probe.passes.length === 0; i++)
				await new Promise((r) => requestAnimationFrame(() => r(null)));
			const mainCalls: number[] = probe.passes
				.filter((p: any) => p.main)
				.map((p: any) => p.calls);

			const firstMaterial = (o: any) =>
				Array.isArray(o.material) ? o.material[0] : o.material;
			let arrayMaterials = 0;
			let batches = 0;
			let batchMembers = 0;
			let instancedMeshes = 0;
			let instances = 0;
			let individualGhosts = 0;
			let batchedGhostBatches = 0;
			let ghostMaterial: any = null;
			probe.scene.traverseVisible((o: any) => {
				if (Array.isArray(o.material)) arrayMaterials++;
				const m = o.material ? firstMaterial(o) : null;
				const isGhost = m && m.opacity === opacity;
				if (o.isBatchedMesh) {
					batches++;
					batchMembers += o.instanceCount ?? 0;
					if (isGhost) batchedGhostBatches++;
				} else if (o.isInstancedMesh) {
					instancedMeshes++;
					instances += o.count;
				} else if (o.isMesh && isGhost) individualGhosts++;
				if (isGhost && !ghostMaterial)
					ghostMaterial = {
						transparent: m.transparent,
						depthWrite: m.depthWrite,
						opacity: m.opacity,
					};
			});

			// the converted mesh of every ghost node
			let ghostNodes = 0;
			let ghostBatchMembers = 0;
			let shownBatchMembers = 0;
			for (const node of nodes) {
				// an item is a tree of nodes; its meshes are below it
				const objects: any[] = [];
				node.traverse((n: any) => {
					for (const d of n.data) {
						const c = d.convertedObject?.[viewportId];
						if (c !== undefined) objects.push(c);
					}
				});
				const isMember =
					objects.length > 0 &&
					objects.every((o) => Boolean(o.userData?.batchedMesh));
				if (shown.has(node)) shownBatchMembers += isMember ? 1 : 0;
				else {
					ghostNodes++;
					ghostBatchMembers += isMember ? 1 : 0;
				}
			}
			return {
				mainCalls,
				arrayMaterials,
				batches,
				batchMembers,
				instancedMeshes,
				instances,
				individualGhosts,
				batchedGhostBatches,
				ghostMaterial,
				nodes: nodes.length,
				ghostNodes,
				ghostBatchMembers,
				shownBatchMembers,
			};
		},
		{opacity: GHOST_OPACITY},
	);
}

for (const floors of [1, 2])
	test(`SS-10880 AEC ${floors} floor(s): the ghosts are one batch, a few draws`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await setup(page, {floors});
		const r = await measure(page);
		console.log(`SS-10880 aec floors=${floors} ${JSON.stringify(r)}`);

		// 1. the draws do not grow with the floors, and are few (381 / 759
		// before the change)
		expect(r.mainCalls).toHaveLength(1);
		expect(r.mainCalls[0]).toBe(5);
		// 2. no ghost is drawn on its own and none has a material pair
		expect(r.arrayMaterials).toBe(0);
		expect(r.individualGhosts).toBe(0);
		expect(r.ghostNodes).toBe(r.nodes - Math.ceil(r.nodes / 64));
		expect(r.ghostBatchMembers).toBe(r.ghostNodes);
		expect(r.batches).toBeGreaterThan(0);
		// 3. blended: transparent, no depth write
		expect(r.ghostMaterial).toEqual({
			transparent: true,
			depthWrite: false,
			opacity: GHOST_OPACITY,
		});
	});

test("SS-10880 the draws are the same for 1 and 2 floors", async ({page}) => {
	test.setTimeout(120_000);
	await setup(page, {floors: 1});
	const one = await measure(page);
	await setup(page, {floors: 2});
	const two = await measure(page);
	expect(two.nodes).toBe(2 * one.nodes);
	expect(two.mainCalls).toEqual(one.mainCalls);
});

test("SS-10880 depthWrite: true on the default material keeps the old path", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await setup(page, {floors: 1, depthWrite: true});
	const r = await measure(page);
	console.log(`SS-10880 aec optout ${JSON.stringify(r)}`);
	// one mesh and one material pair per ghost, no batch for them
	expect(r.arrayMaterials).toBeGreaterThanOrEqual(r.ghostNodes);
	expect(r.ghostBatchMembers).toBe(0);
	expect(r.individualGhosts).toBeGreaterThanOrEqual(r.ghostNodes);
	expect(r.mainCalls[0]).toBeGreaterThanOrEqual(2 * r.ghostNodes);
	expect(r.ghostMaterial?.depthWrite).toBe(true);
});

test("SS-10880 instanced scene: ghosts join one batch, the shown ones stay instanced", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await setup(page, {gpu: true});
	const r = await measure(page);
	console.log(`SS-10880 gpu ${JSON.stringify(r)}`);
	expect(r.mainCalls).toHaveLength(1);
	// one batch of 196 ghosts and 4 instanced meshes (before: 397)
	expect(r.mainCalls[0]).toBe(7);
	expect(r.arrayMaterials).toBe(0);
	expect(r.individualGhosts).toBe(0);
	expect(r.batches).toBeGreaterThan(0);
	// the 4 shown occurrences keep their instanced mesh
	expect(r.instancedMeshes).toBe(4);
	expect(r.instances).toBe(4);
	expect(r.ghostNodes).toBe(r.nodes - r.shownBatchMembers - 4);
	expect(r.batchMembers).toBe(r.ghostNodes);
	expect(r.ghostMaterial).toEqual({
		transparent: true,
		depthWrite: false,
		opacity: GHOST_OPACITY,
	});
});

test("SS-10880 picking a ghost still returns its node", async ({page}) => {
	test.setTimeout(120_000);
	await setup(page, {floors: 1, hover: true});
	// 16 ghosts, spread over the list, with the screen position of the
	// centre of their world bounding box
	const targets = await page.evaluate(() => {
		const probe = (window as any).__probe;
		const {nodes, shown} = (window as any).__ss10880;
		const id = probe.viewport.id;
		const {camera} = probe.viewport.threeJsCoreObjects;
		camera.updateMatrixWorld();
		const rect = probe.renderer.domElement.getBoundingClientRect();
		const ghosts = nodes.filter((n: any) => !shown.has(n));
		const list: any[] = [];
		for (const node of ghosts) {
			const b = node.boundingBoxViewport[id];
			const c = [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2);
			const v = camera.position
				.clone()
				.set(c[0], c[1], c[2])
				.project(camera);
			if (Math.abs(v.x) > 0.9 || Math.abs(v.y) > 0.9 || v.z > 1) continue;
			list.push({
				id: node.id,
				x: rect.left + ((v.x + 1) / 2) * rect.width,
				y: rect.top + ((1 - v.y) / 2) * rect.height,
				min: Array.from(b.min),
				max: Array.from(b.max),
				center: c,
			});
		}
		const step = Math.max(1, Math.floor(list.length / 16));
		return {
			origin: Array.from(probe.viewport.camera.position),
			list: list.filter((_, i) => i % step === 0).slice(0, 16),
			total: list.length,
		};
	});
	expect(targets.list.length).toBeGreaterThanOrEqual(8);
	const box = (await page.locator("#canvas").boundingBox())!;
	const frames = () =>
		page.evaluate(
			() =>
				new Promise((r) => {
					let n = 4;
					const tick = () =>
						--n === 0 ? r(null) : requestAnimationFrame(tick);
					requestAnimationFrame(tick);
				}),
		);
	const read = () =>
		page.evaluate(() => (window as any).__ss10880.hovered.slice());
	const picks: {target: any; hit: string | null}[] = [];
	for (const target of targets.list) {
		// leave the hover first, so the next hover is a new event
		await page.mouse.move(box.x + 1, box.y + 1);
		await frames();
		const before = (await read()).length;
		await page.mouse.move(target.x, target.y);
		await frames();
		const after = await read();
		picks.push({
			target,
			hit: after.length > before ? after[after.length - 1] : null,
		});
	}
	const boxes = await page.evaluate(
		(ids: string[]) => {
			const probe = (window as any).__probe;
			const {nodes} = (window as any).__ss10880;
			const result: Record<string, any> = {};
			for (const n of nodes)
				if (ids.includes(n.id)) {
					const b = n.boundingBoxViewport[probe.viewport.id];
					result[n.id] = {
						min: Array.from(b.min),
						max: Array.from(b.max),
					};
				}
			return result;
		},
		picks.map((p) => p.hit).filter((h): h is string => h !== null),
	);

	// Distance along the ray from `origin` through `through` at which it
	// enters the box (grown by 0.05), or null when it misses.
	const entry = (origin: number[], through: number[], b: any) => {
		const d = through.map((v, i) => v - origin[i]);
		const length = Math.hypot(...d);
		let near = 0;
		let far = Infinity;
		for (let i = 0; i < 3; i++) {
			const lo = b.min[i] - 0.05;
			const hi = b.max[i] + 0.05;
			if (Math.abs(d[i]) < 1e-9) {
				if (origin[i] < lo || origin[i] > hi) return null;
				continue;
			}
			const t1 = (lo - origin[i]) / (d[i] / length);
			const t2 = (hi - origin[i]) / (d[i] / length);
			near = Math.max(near, Math.min(t1, t2));
			far = Math.min(far, Math.max(t1, t2));
		}
		return near <= far ? near : null;
	};
	let exact = 0;
	for (const {target, hit} of picks) {
		expect(hit, `a pick at ghost ${target.id} hit nothing`).not.toBeNull();
		if (hit === target.id) {
			exact++;
			continue;
		}
		// Another node in front: the ray goes through its box, and it is
		// entered before the centre of the ghost. A neighbour member of the
		// batch (a wrong mapping) would be missed by the ray.
		const other = entry(targets.origin, target.center, boxes[hit!]);
		expect(
			other,
			`${hit} is not on the ray through ${target.id}`,
		).not.toBeNull();
		const own = entry(targets.origin, target.center, target)!;
		expect(other!).toBeLessThanOrEqual(own + 1e-3);
	}
	console.log(`SS-10880 pick ${exact} of ${picks.length} exact`);
	// the front ones are hit exactly
	expect(exact).toBeGreaterThanOrEqual(3);
});

/** The canvas of the settled scene as a PNG. */
async function canvasPng(page: Page) {
	await page.evaluate(async () => {
		(window as any).__probe.viewport.render();
		await new Promise((r) =>
			requestAnimationFrame(() => requestAnimationFrame(() => r(null))),
		);
	});
	return await page.locator("#canvas").screenshot();
}

/**
 * Decodes two PNGs in the page. Gives the mean absolute difference per
 * channel (0 to 255, RGB), the pixels that differ from the corner pixel
 * (the background) in the first picture, and the mean red minus mean blue of
 * those pixels.
 */
async function comparePictures(page: Page, a: Buffer, b: Buffer) {
	return await page.evaluate(
		async ({a, b}) => {
			const read = async (base64: string) => {
				const blob = await (
					await fetch(`data:image/png;base64,${base64}`)
				).blob();
				const bitmap = await createImageBitmap(blob);
				const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
				const context = canvas.getContext("2d")!;
				context.drawImage(bitmap, 0, 0);
				return context.getImageData(0, 0, bitmap.width, bitmap.height);
			};
			const first = await read(a);
			const second = await read(b);
			if (first.width !== second.width || first.height !== second.height)
				throw new Error("The pictures differ in size");
			const n = first.width * first.height;
			let sum = 0;
			let covered = 0;
			let red = 0;
			let blue = 0;
			for (let i = 0; i < n; i++) {
				for (let c = 0; c < 3; c++)
					sum += Math.abs(
						first.data[i * 4 + c] - second.data[i * 4 + c],
					);
				if (
					first.data[i * 4] !== first.data[0] ||
					first.data[i * 4 + 1] !== first.data[1] ||
					first.data[i * 4 + 2] !== first.data[2]
				) {
					covered++;
					red += first.data[i * 4];
					blue += first.data[i * 4 + 2];
				}
			}
			return {
				width: first.width,
				height: first.height,
				meanDiff: sum / (n * 3),
				covered,
				redMinusBlue: covered ? (red - blue) / covered : 0,
			};
		},
		{a: a.toString("base64"), b: b.toString("base64")},
	);
}

test("SS-10880 the picture stays the same as with depth writes", async ({
	page,
}) => {
	test.setTimeout(180_000);
	const pictures: Record<string, Buffer> = {};
	for (const [name, depthWrite, ghostOpacity] of [
		["batched", undefined, undefined],
		["depthWrite", true, undefined],
		["wrong", undefined, 0.3],
	] as const) {
		await setup(page, {floors: 1, depthWrite, ghostOpacity});
		pictures[name] = await canvasPng(page);
	}
	const same = await comparePictures(
		page,
		pictures.batched,
		pictures.depthWrite,
	);
	const wrong = await comparePictures(page, pictures.batched, pictures.wrong);
	console.log(
		`SS-10880 pixels same=${JSON.stringify(same)} wrong=${JSON.stringify(wrong)}`,
	);
	// Something is drawn, and it is red-tinted: the ghosts and the shown parts
	// cover about 2.4% of the canvas.
	expect(same.covered).toBeGreaterThan(10_000);
	expect(same.redMinusBlue).toBeGreaterThan(10);
	// Mean difference per channel, of 255: 0.05 to 0.06 on SwiftShader and
	// on d3d11. Ghosts at opacity 0.3 instead of 0.1 give 0.38. The old path
	// draws the ghosts in another order, so the picture is not identical.
	expect(same.meanDiff).toBeLessThan(0.15);
	expect(wrong.meanDiff).toBeGreaterThan(0.15);
});
