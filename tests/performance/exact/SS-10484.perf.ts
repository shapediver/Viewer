import {expect} from "@playwright/test";
import {open, skipOnSoftwareRenderer, test} from "./harness";

/**
 * SS-10484: a scene update compiles only the objects it created or
 * re-materialized. A change of something every program depends on (light
 * set, shadows forced off or on, renderer type, instancing, first update of
 * a viewport) still compiles every visible object of the scene (SS-10646:
 * not the hidden ones). In both cases the first frame after the update
 * compiles no program.
 *
 * `watch` wraps `renderer.compile` and `renderer.render` of the viewport:
 * - `compiles`: one entry per compile call with the number of meshes it
 *   walks and whether it covers all drawn meshes of the scene,
 * - `renderCompiled`: the programs created inside each render call.
 */
function installWatch() {
	const perf = (window as any).__perf;
	perf.watch = () => {
		const renderer = perf.renderer;
		const log = {
			compiles: [] as {meshes: number; full: boolean}[],
			renderCompiled: [] as number[],
		};
		const programs = () => new Set<unknown>(renderer.info.programs ?? []);
		const compile = renderer.compile.bind(renderer);
		renderer.compile = (scene: any, camera: any, target?: any) => {
			let meshes = 0;
			scene.traverse((object: any) => {
				if (object.isMesh) meshes++;
			});
			// A full compile (SS-10646) is given the visible meshes of the
			// scene, not the scene. It walks every mesh the next frame draws.
			let drawn = 0;
			(target ?? scene).traverseVisible((object: any) => {
				if (object.isMesh && !object.userData.batchedMesh) drawn++;
			});
			log.compiles.push({meshes, full: !target || meshes >= drawn});
			return compile(scene, camera, target);
		};
		const render = renderer.render.bind(renderer);
		renderer.render = (scene: any, camera: any) => {
			const before = programs();
			const result = render(scene, camera);
			let created = 0;
			for (const program of programs())
				if (!before.has(program)) created++;
			log.renderCompiled.push(created);
			return result;
		};
		return {
			log,
			reset() {
				log.compiles.length = 0;
				log.renderCompiled.length = 0;
			},
		};
	};
}

async function setup(page: any) {
	await open(page);
	await page.evaluate(installWatch);
}

test("SS-10484 a one-node change compiles only the changed objects", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(
		page,
		"programsCompiledInRender needs the real compile path of a GPU",
	);
	await setup(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});
		const material = new SDV.MaterialStandardData({
			color: "#cccccc",
			side: SDV.MATERIAL_SIDE.FRONT,
		});
		perf.addBoxes(40, material);
		perf.viewport.show = true;
		perf.viewport.update();
		await perf.nextFrame();
		await perf.nextFrame();
		const watch = perf.watch();

		// One node gets a glass material: another program, so it cannot stay
		// in the batch of the opaque boxes.
		const node = SDV.sceneTree.root.children.find(
			(child: any) => child.name === "box0",
		);
		node.data[0].material = new SDV.MaterialStandardData({
			color: "#88bbdd",
			opacity: 0.5,
			alphaMode: SDV.MATERIAL_ALPHA.BLEND,
			side: SDV.MATERIAL_SIDE.DOUBLE,
		});
		node.updateVersion();
		perf.viewport.update();
		const afterUpdate = watch.log.compiles.slice();
		await perf.nextFrame();
		return {
			compiles: afterUpdate,
			renderCompiled: watch.log.renderCompiled,
		};
	});
	const compiled = result.compiles.reduce(
		(sum: number, call: any) => sum + call.meshes,
		0,
	);
	expect(result.compiles.length, JSON.stringify(result)).toBeGreaterThan(0);
	// The scene has 40 source meshes. Only the changed node, the batch it
	// left and the meshes that came out of the old batch may be compiled.
	expect(compiled, JSON.stringify(result)).toBeLessThanOrEqual(6);
	expect(
		result.compiles.some((call: any) => call.full),
		JSON.stringify(result),
	).toBe(false);
	expect(
		result.renderCompiled.reduce((a: number, b: number) => a + b, 0),
		JSON.stringify(result),
	).toBe(0);
});

test("SS-10484 an update that creates nothing compiles nothing", async ({
	page,
}) => {
	await setup(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});
		perf.addBoxes(
			12,
			new SDV.MaterialStandardData({
				color: "#cccccc",
				side: SDV.MATERIAL_SIDE.FRONT,
			}),
		);
		perf.viewport.show = true;
		perf.viewport.update();
		await perf.nextFrame();
		await perf.nextFrame();
		const watch = perf.watch();
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		return watch.log.compiles;
	});
	const compiled = result.reduce(
		(sum: number, call: any) => sum + call.meshes,
		0,
	);
	expect(compiled, JSON.stringify(result)).toBe(0);
});

test("SS-10484 the first update of a viewport compiles the whole scene", async ({
	page,
}) => {
	await setup(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});
		const watch = perf.watch();
		perf.addBoxes(
			12,
			new SDV.MaterialStandardData({
				color: "#cccccc",
				side: SDV.MATERIAL_SIDE.FRONT,
			}),
		);
		// SS-10805: the viewport is still hidden, so the compile runs in
		// slices over the next frames, before the viewport shows
		const visible = new Promise<void>((resolve) =>
			SDV.addListener(SDV.EVENTTYPE.VIEWPORT.VIEWPORT_VISIBLE, () =>
				resolve(),
			),
		);
		perf.viewport.show = true;
		perf.viewport.update();
		await visible;
		return watch.log.compiles;
	});
	expect(result.length, JSON.stringify(result)).toBeGreaterThan(0);
	// one full compile, or slices that walk all 12 boxes together
	const meshes = result.reduce(
		(sum: number, call: any) => sum + call.meshes,
		0,
	);
	expect(
		result.some((call: any) => call.full) || meshes >= 12,
		JSON.stringify(result),
	).toBe(true);
});

test("SS-10484 a changed light set compiles the whole scene", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(
		page,
		"programsCompiledInRender needs the real compile path of a GPU",
	);
	await setup(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});
		perf.addBoxes(
			12,
			new SDV.MaterialStandardData({
				color: "#cccccc",
				side: SDV.MATERIAL_SIDE.FRONT,
			}),
		);
		perf.viewport.show = true;
		perf.viewport.update();
		await perf.nextFrame();
		await perf.nextFrame();
		const lights =
			perf.viewport.lightScene ?? perf.viewport.createLightScene();
		perf.viewport.update();
		await perf.nextFrame();
		const watch = perf.watch();
		lights.addDirectionalLight({});
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		const compiles = watch.log.compiles.slice();
		await perf.nextFrame();
		return {compiles, renderCompiled: watch.log.renderCompiled};
	});
	expect(
		result.compiles.some((call: any) => call.full),
		JSON.stringify(result),
	).toBe(true);
	expect(
		result.renderCompiled.reduce((a: number, b: number) => a + b, 0),
		JSON.stringify(result),
	).toBe(0);
});

test("SS-10484 a renderer type and an instancing switch compile the whole scene", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(
		page,
		"programsCompiledInRender needs the real compile path of a GPU",
	);
	await setup(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});
		perf.addBoxes(
			12,
			new SDV.MaterialStandardData({
				color: "#cccccc",
				side: SDV.MATERIAL_SIDE.FRONT,
			}),
		);
		perf.viewport.show = true;
		perf.viewport.update();
		await perf.nextFrame();
		await perf.nextFrame();
		const watch = perf.watch();
		const steps: Record<string, any> = {};
		const step = async (name: string, change: () => void) => {
			watch.reset();
			change();
			perf.viewport.update();
			const compiles = watch.log.compiles.slice();
			await perf.nextFrame();
			steps[name] = {
				full: compiles.some((call: any) => call.full),
				renderCompiled: watch.log.renderCompiled.reduce(
					(a: number, b: number) => a + b,
					0,
				),
			};
		};
		await step("instancingOff", () => {
			perf.viewport.gpuInstancing.enabled =
				!perf.viewport.gpuInstancing.enabled;
		});
		await step("instancingOn", () => {
			perf.viewport.gpuInstancing.enabled =
				!perf.viewport.gpuInstancing.enabled;
		});
		await step("attributes", () => {
			perf.viewport.type = SDV.RENDERER_TYPE.ATTRIBUTES;
		});
		await step("standard", () => {
			perf.viewport.type = SDV.RENDERER_TYPE.STANDARD;
		});
		return steps;
	});
	for (const [name, step] of Object.entries(result) as [string, any][]) {
		expect(step.full, name + JSON.stringify(result)).toBe(true);
	}
	for (const [name, step] of Object.entries(result) as [string, any][])
		expect(step.renderCompiled, name + JSON.stringify(result)).toBe(0);
});

test("SS-10484 shadows forced off and back on compile the whole scene", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(
		page,
		"shadows are off on SwiftShader and the test needs them",
	);
	await setup(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		// The viewer reads the texture unit limit once, right after it
		// created the renderer: three.js reads it first. Give the viewer a
		// limit of one unit, so a second shadow map goes over it.
		const MAX_TEXTURE_IMAGE_UNITS = 0x8872;
		let reads = 0;
		for (const proto of [
			WebGL2RenderingContext.prototype,
			WebGLRenderingContext.prototype,
		]) {
			const original = proto.getParameter;
			proto.getParameter = function (this: any, name: number) {
				if (name === MAX_TEXTURE_IMAGE_UNITS && ++reads > 1) return 1;
				return original.call(this, name);
			};
		}
		await perf.create({shadows: true});
		perf.addBoxes(
			12,
			new SDV.MaterialStandardData({
				color: "#cccccc",
				side: SDV.MATERIAL_SIDE.FRONT,
			}),
		);
		perf.viewport.show = true;
		perf.viewport.update();
		await perf.nextFrame();
		await perf.nextFrame();
		const lights =
			perf.viewport.lightScene ?? perf.viewport.createLightScene();
		perf.viewport.update();
		await perf.nextFrame();
		const watch = perf.watch();
		const steps: Record<string, any> = {};
		const step = async (name: string, change: () => void) => {
			watch.reset();
			change();
			perf.viewport.update();
			const compiles = watch.log.compiles.slice();
			await perf.nextFrame();
			steps[name] = {
				full: compiles.some((call: any) => call.full),
				renderCompiled: watch.log.renderCompiled.reduce(
					(a: number, b: number) => a + b,
					0,
				),
			};
		};
		let added: any;
		await step("forcedOff", () => {
			added = lights.addDirectionalLight({
				castShadow: true,
			});
			SDV.sceneTree.root.updateVersion();
		});
		await step("forcedOn", () => {
			lights.removeLight(added.id);
			SDV.sceneTree.root.updateVersion();
		});
		return {steps, reads};
	});
	for (const [name, step] of Object.entries(result.steps) as [
		string,
		any,
	][]) {
		expect(step.full, name + JSON.stringify(result)).toBe(true);
	}
	// The forced state reaches the lights after the compile of the update
	// that detects it, so one program is created in that first frame, with
	// or without this ticket. Going back to normal compiles everything.
	expect(result.steps.forcedOff.renderCompiled).toBeLessThanOrEqual(1);
	expect(result.steps.forcedOn.renderCompiled).toBe(0);
});

/**
 * Runs in the page, after the viewport exists. Counts reads of `parent` on
 * every object added to a parent from now on, while `counting` is set. A walk
 * up the parents of each object that waits for a compile shows up as reads
 * that grow with the square of the number of objects.
 */
function installParentReads() {
	const perf = (window as any).__perf;
	const scene = perf.viewport.threeJsCoreObjects.scene;
	let proto = Object.getPrototypeOf(scene);
	while (proto && !Object.prototype.hasOwnProperty.call(proto, "add"))
		proto = Object.getPrototypeOf(proto);
	const add = proto.add;
	const state = {reads: 0, counting: false};
	proto.add = function (...objects: any[]) {
		for (const object of objects) {
			if (Object.getOwnPropertyDescriptor(object, "parent")?.get)
				continue;
			let value = object.parent;
			Object.defineProperty(object, "parent", {
				configurable: true,
				get() {
					if (state.counting) state.reads++;
					return value;
				},
				set(next) {
					value = next;
				},
			});
		}
		return add.apply(this, objects);
	};
	perf.parentReads = state;
}

const MANY = 3000;

/** Boxes with a material of their own look: a new program, no batch. */
function addMany([count, opacity]: [number, number]) {
	const perf = (window as any).__perf;
	const SDV = (window as any).SDV;
	const material = new SDV.MaterialStandardData({
		color: "#6688cc",
		opacity,
		side: SDV.MATERIAL_SIDE.FRONT,
	});
	for (let i = 0; i < count; i++) {
		const geometry = perf.boxGeometry(
			[(i % 60) * 1.2, Math.floor(i / 60) * 1.2, 0],
			[(i % 60) * 1.2 + 0.8, Math.floor(i / 60) * 1.2 + 0.8, 0.8],
		);
		geometry.material = material;
		const node = new SDV.TreeNode(`many${i}`);
		node.addData(geometry);
		SDV.sceneTree.root.addChild(node);
	}
	SDV.sceneTree.root.updateVersion();
}

/** Parent reads during the next scene update, which adds `MANY` objects. */
async function readsOfUpdate(page: any, opacity: number, firstUpdate: boolean) {
	await page.evaluate(async (first: boolean) => {
		const perf = (window as any).__perf;
		await perf.create({shadows: false});
		if (!first) {
			// A small first update, so the one that follows is not the first.
			perf.addBoxes(
				4,
				new (window as any).SDV.MaterialStandardData({
					color: "#999999",
				}),
			);
			perf.viewport.update();
			perf.viewport.show = true;
			await perf.nextFrame();
		}
	}, firstUpdate);
	await page.evaluate(installParentReads);
	await page.evaluate(addMany, [MANY, opacity] as [number, number]);
	return page.evaluate(async () => {
		const perf = (window as any).__perf;
		perf.parentReads.counting = true;
		try {
			perf.viewport.update();
			// A shown viewport may convert on its next frame.
			await perf.nextFrame();
		} finally {
			perf.parentReads.counting = false;
		}
		let meshes = 0;
		perf.viewport.threeJsCoreObjects.scene.traverse((object: any) => {
			if (object.isMesh) meshes++;
		});
		return {reads: perf.parentReads.reads as number, meshes};
	});
}

test("SS-10484 the first update with thousands of objects walks parents linearly", async ({
	page,
}) => {
	await setup(page);
	const {reads, meshes} = await readsOfUpdate(page, 1, true);
	expect(meshes).toBeGreaterThanOrEqual(MANY);
	// About 30 reads per object. A walk up the parents of every waiting
	// object, per call, is about 4,000 per object at this size.
	expect(reads / MANY).toBeLessThan(150);
});

test("SS-10484 a later update with thousands of objects also walks parents linearly (guard)", async ({
	page,
}) => {
	await setup(page);
	const {reads, meshes} = await readsOfUpdate(page, 0.5, false);
	expect(meshes).toBeGreaterThanOrEqual(MANY);
	expect(reads / MANY).toBeLessThan(150);
});

test("SS-10484 objects requested in a large update are compiled by it", async ({
	page,
}) => {
	await setup(page);
	await skipOnSoftwareRenderer(page, "programs compile in the driver");
	await page.evaluate(async () => {
		const perf = (window as any).__perf;
		await perf.create({shadows: false});
		perf.addBoxes(
			4,
			new (window as any).SDV.MaterialStandardData({color: "#999999"}),
		);
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.nextFrame();
	});
	await page.evaluate(addMany, [MANY, 0.5] as [number, number]);
	const created = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const watch = perf.watch();
		perf.viewport.update();
		await perf.nextFrame();
		return watch.log.renderCompiled as number[];
	});
	// The program of the new material is created by the compile of the
	// update, not inside a draw.
	expect(created.reduce((sum, n) => sum + n, 0)).toBe(0);
});
