import {expect, type Page} from "@playwright/test";
import {open, skipOnSoftwareRenderer, test} from "./harness";

/**
 * SS-10905: with the grid and the contact shadow on, the grid lines stayed
 * bright inside the shadow. The sorted draws (SS-10489) drew the grid
 * (renderOrder 0, depth write) before the shadow plane (renderOrder 1), and
 * the plane failed the depth test on the lines. The environment helpers now
 * draw before the model in the 3.23 scene order: contact shadow, grid,
 * ground plane shadow, ground plane. See-through model parts keep their depth write and
 * would hide a helper that draws after them.
 */

/** Grid and contact shadow on, one box at the origin, camera above it. */
async function prepare(page: Page): Promise<void> {
	await open(page);
	await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false, contactShadow: true});
		const viewport = perf.viewport;
		viewport.gridVisibility = true;
		viewport.gridColor = "#ffffffcc";
		viewport.contactShadowDarkness = 1;
		viewport.clearColor = "#808080";
		perf.addBoxes(
			1,
			new SDV.MaterialStandardData({
				color: "#cccccc",
				side: SDV.MATERIAL_SIDE.FRONT,
			}),
		);
		viewport.update();
		viewport.show = true;
		await perf.nextFrame();
		// a second box changes the scene extents: the grid is rebuilt
		const node = new SDV.TreeNode("far");
		const geometry = perf.boxGeometry([1.5, 1.5, 0], [2, 2, 0.5]);
		geometry.material = new SDV.MaterialStandardData({color: "#cccccc"});
		node.addData(geometry);
		SDV.sceneTree.root.addChild(node);
		SDV.sceneTree.root.updateVersion();
		viewport.update();
		await perf.nextFrame();
		await viewport.camera.set([0.01, 0.01, 5], [0, 0, 0], {duration: 0});
		viewport.update();
		await perf.nextFrame();
	});
}

/** Adds a see-through box (depth write stays on) in front of the origin box. */
const ADD_GLASS = `(async () => {
	const perf = window.__perf;
	const SDV = window.SDV;
	const geometry = perf.boxGeometry([0.6, -1.4, 0], [1.6, -0.4, 1.2]);
	geometry.material = new SDV.MaterialStandardData({
		color: "#99ccff",
		opacity: 0.35,
	});
	const node = new SDV.TreeNode("glass");
	node.addData(geometry);
	SDV.sceneTree.root.addChild(node);
	SDV.sceneTree.root.updateVersion();
	perf.viewport.update();
	await perf.nextFrame();
})()`;

/** The objects under test in the viewer's three.js scene. */
const FIND = `(() => {
	const scene = window.__perf.viewport.threeJsCoreObjects.scene;
	let grid, plane, ground, groundShadow, glass;
	scene.traverse((object) => {
		if (object.type === "GridHelper") grid = object;
		if (!object.isMesh) return;
		const parent = object.parent && object.parent.SDid;
		if (parent === "groundPlane") ground = object;
		if (parent === "groundPlaneShadow") groundShadow = object;
		// a see-through box has an array material (back and front pair)
		const materials = [].concat(object.material || []);
		if (materials.some((m) => Math.abs(m.opacity - 0.35) < 0.01))
			glass = object;
		const map = object.material && object.material.map;
		if (map && map.isRenderTargetTexture) plane = object;
	});
	// the fill plane: the invisible plane of the contact shadow (opacity 0)
	const fill = plane && plane.parent.children.find(
		(o) => o.isMesh && o !== plane && !o.material.map && o.material.opacity === 0,
	);
	return {grid, plane, fill, ground, groundShadow, glass};
})()`;

/** Reads the canvas pixels right after the last draw of a few frames. */
const READ = `((perf) => async () => {
	const renderer = perf.renderer;
	const gl = renderer.getContext();
	let pixels = new Uint8Array(0);
	const original = renderer.render;
	renderer.render = (scene, camera) => {
		const output = original.call(renderer, scene, camera);
		if (renderer.getRenderTarget()) return output;
		pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
		gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
		return output;
	};
	for (let i = 0; i < 3; i++) {
		perf.viewport.update();
		await perf.nextFrame();
	}
	renderer.render = original;
	return pixels;
})`;

/** The largest difference of one colour channel between two pictures. */
const DISTANCE = `((a, b) =>
	a.reduce((max, value, i) => (i % 4 === 3 ? max : Math.max(max, Math.abs(value - b[i]))), 0))`;

test("SS-10905 the helpers draw before the model, the grid after the contact shadow", async ({
	page,
}) => {
	await prepare(page);
	const result = await page.evaluate(async (find) => {
		const perf = (window as any).__perf;
		const {grid, plane} = (0, eval)(find);
		const order: string[] = [];
		grid.onBeforeRender = (renderer: any) => {
			if (!renderer.getRenderTarget()) order.push("grid");
		};
		plane.onBeforeRender = (renderer: any) => {
			if (!renderer.getRenderTarget()) order.push("shadow");
		};
		perf.viewport.update();
		await perf.nextFrame();
		return {
			gridOrder: grid.renderOrder,
			planeOrder: plane.renderOrder,
			order: order.slice(-2),
		};
	}, FIND);
	// the helpers draw before the model objects (renderOrder 0), the grid last
	expect(result.gridOrder).toBeGreaterThan(result.planeOrder);
	expect(result.gridOrder).toBeLessThan(0);
	expect(result.planeOrder).toBeLessThan(0);
	expect(result.order).toEqual(["shadow", "grid"]);
});

test("SS-10905 the helpers draw in the 3.23 order, all before the model", async ({
	page,
}) => {
	await prepare(page);
	const result = await page.evaluate(
		async ([find, addGlass]) => {
			const perf = (window as any).__perf;
			const viewport = perf.viewport;
			viewport.groundPlaneVisibility = true;
			viewport.groundPlaneColor = "#ff000099";
			viewport.groundPlaneShadowVisibility = true;
			await (0, eval)(addGlass);
			const {grid, plane, fill, ground, groundShadow, glass} = (0, eval)(
				find,
			);
			const found = {grid, plane, fill, ground, groundShadow, glass};
			for (const [name, object] of Object.entries(found))
				if (!object) throw new Error(`${name} not found`);
			const order: string[] = [];
			const track = (object: any, name: string) => {
				object.onBeforeRender = (renderer: any) => {
					if (!renderer.getRenderTarget()) order.push(name);
				};
			};
			track(plane, "shadow");
			track(grid, "grid");
			track(groundShadow, "groundShadow");
			track(ground, "ground");
			track(glass, "glass");
			viewport.update();
			await perf.nextFrame();
			return {
				fill: fill.renderOrder,
				plane: plane.renderOrder,
				grid: grid.renderOrder,
				groundShadow: groundShadow.renderOrder,
				ground: ground.renderOrder,
				glass: glass.renderOrder,
				groundTransparent: ground.material.transparent,
				// the position of the last draw of each in the frame
				drawn: [
					"shadow",
					"grid",
					"groundShadow",
					"ground",
					"glass",
				].map((name) => order.lastIndexOf(name)),
			};
		},
		[FIND, ADD_GLASS],
	);
	// the 3.23 scene order: contact shadow, grid, ground plane shadow, ground
	// plane, all before the model
	expect(result.fill).toBeLessThan(result.plane);
	expect(result.plane).toBeLessThan(result.grid);
	expect(result.grid).toBeLessThan(result.groundShadow);
	expect(result.groundShadow).toBeLessThan(result.ground);
	expect(result.ground).toBeLessThan(0);
	expect(result.glass).toBe(0);
	expect(result.groundTransparent).toBe(true);
	expect(result.drawn[0]).toBeGreaterThanOrEqual(0);
	expect(result.drawn).toEqual([...result.drawn].sort((a, b) => a - b));
	expect(new Set(result.drawn).size).toBe(5);
});

test("SS-10905 the grid lines fade into the contact shadow as in 3.23", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(page, "the contact shadow needs a real GPU");
	await prepare(page);
	const result = await page.evaluate(
		async ([find, READ, DISTANCE]) => {
			const perf = (window as any).__perf;
			const renderer = perf.renderer;
			const {grid} = (0, eval)(find);
			const read = (0, eval)(READ)(perf);
			const distance = (0, eval)(DISTANCE);
			const sorted = await read();
			// the 3.23 draw order: the scene tree, no sorting
			renderer.sortObjects = false;
			const unsorted = await read();
			renderer.sortObjects = true;
			// the bug: the grid drawn before the shadow plane
			grid.renderOrder = -4.5;
			const bug = await read();
			grid.renderOrder = -3;
			const sum = (pixels: Uint8Array) =>
				pixels.reduce(
					(total, value, i) => (i % 4 === 3 ? total : total + value),
					0,
				);
			return {
				fixedVsUnsorted: distance(sorted, unsorted),
				bugVsUnsorted: distance(bug, unsorted),
				bugBrighter: sum(bug) - sum(unsorted),
			};
		},
		[FIND, READ, DISTANCE],
	);
	// the current picture is the 3.23 one
	expect(result.fixedVsUnsorted).toBeLessThanOrEqual(1);
	// guard: with the grid drawn first the lines inside the shadow stay
	// bright, so the picture differs and is brighter
	expect(result.bugVsUnsorted).toBeGreaterThan(1);
	expect(result.bugBrighter).toBeGreaterThan(0);
});

test("SS-10905 grid lines stay visible through a glass box as in 3.23", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(page, "the contact shadow needs a real GPU");
	await prepare(page);
	const result = await page.evaluate(
		async ([find, READ, DISTANCE, addGlass]) => {
			const perf = (window as any).__perf;
			const viewport = perf.viewport;
			const renderer = perf.renderer;
			await (0, eval)(addGlass);
			// an angle, so the grid lines behind the glass are seen through it
			await viewport.camera.set([3, -4, 3], [0, 0, 0], {duration: 0});
			viewport.update();
			await perf.nextFrame();
			const {grid} = (0, eval)(find);
			const read = (0, eval)(READ)(perf);
			const distance = (0, eval)(DISTANCE);
			const sorted = await read();
			// the 3.23 draw order: the scene tree, environment geometry first
			renderer.sortObjects = false;
			const unsorted = await read();
			renderer.sortObjects = true;
			// the first idea: the grid after the model objects
			grid.renderOrder = 2;
			const late = await read();
			grid.renderOrder = -3;
			return {
				fixedVsUnsorted: distance(sorted, unsorted),
				lateVsUnsorted: distance(late, unsorted),
			};
		},
		[FIND, READ, DISTANCE, ADD_GLASS],
	);
	expect(result.fixedVsUnsorted).toBeLessThanOrEqual(1);
	// guard: a grid drawn after the glass differs from the 3.23 picture
	expect(result.lateVsUnsorted).toBeGreaterThan(1);
});

test("SS-10905 a transparent ground plane blends over the shadow and grid as in 3.23", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(page, "the contact shadow needs a real GPU");
	await prepare(page);
	const result = await page.evaluate(
		async ([find, READ, DISTANCE]) => {
			const perf = (window as any).__perf;
			const viewport = perf.viewport;
			const renderer = perf.renderer;
			// shadow first: the helpers are created when switched on, so this
			// gives the unsorted reference the 3.23 scene order
			viewport.groundPlaneShadowVisibility = true;
			viewport.groundPlaneVisibility = true;
			viewport.groundPlaneColor = "#ff000099";
			viewport.update();
			await perf.nextFrame();
			const {grid, plane, fill, ground, groundShadow} = (0, eval)(find);
			const read = (0, eval)(READ)(perf);
			const distance = (0, eval)(DISTANCE);
			const sorted = await read();
			// the 3.23 draw order: the scene tree, no sorting
			renderer.sortObjects = false;
			const unsorted = await read();
			renderer.sortObjects = true;
			// the first idea: the ground plane first, the grid last
			ground.renderOrder = -5;
			groundShadow.renderOrder = -4;
			fill.renderOrder = -3;
			plane.renderOrder = -2;
			grid.renderOrder = -1;
			const first = await read();
			return {
				fixedVsUnsorted: distance(sorted, unsorted),
				firstVsUnsorted: distance(first, unsorted),
			};
		},
		[FIND, READ, DISTANCE],
	);
	expect(result.fixedVsUnsorted).toBeLessThanOrEqual(1);
	// guard: the ground plane drawn under the shadow and the grid differs
	expect(result.firstVsUnsorted).toBeGreaterThan(1);
});
