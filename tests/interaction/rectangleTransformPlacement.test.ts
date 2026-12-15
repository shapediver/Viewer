import {expect, type Page, test} from "@playwright/test";
import {installLegacyEngineValues} from "../legacyEngineValues";

// Where a rectangle transform lies along its plane normal (SS-10915):
// - "center" goes through the middle of the object (z = 0.5 for the box below),
// - "front" lies on the face the plane normal points to (z = 1),
// - "back" on the opposite face (z = 0),
// - "auto" is "front" or "back", whichever faces the camera when the rectangle
//   is placed. A camera move afterwards does not change it,
// - moving the rectangle follows the pointer on that plane.

type Point = [number, number, number];
type Placement = "center" | "front" | "back" | "auto";

const ABOVE: {position: Point; target: Point} = {
	position: [0.5, -2, 6],
	target: [0, 0, 0.5],
};
const BELOW: {position: Point; target: Point} = {
	position: [0.5, -2, -6],
	target: [0, 0, 0.5],
};

const setUpScene = async (
	page: Page,
	placement: Placement | undefined,
	camera = ABOVE,
) => {
	await page.goto("test-cdn/index.html");
	await installLegacyEngineValues(page);
	await page.evaluate(
		async ({placement, camera}) => {
			const SDV = (<any>window).SDV;
			const {RectangleTransform} = (<any>window).SDVTransformationTools;

			const viewport = await SDV.createViewport({
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
				id: "myViewport",
				visibility: SDV.VISIBILITY_MODE.MANUAL,
			});
			(<any>window).__applyLegacyEngineValues(viewport, {
				grid: false,
				groundPlane: false,
			});

			const min = [-1, -1, 0];
			const max = [1, 1, 1];
			const positions = new Float32Array(24);
			for (let i = 0; i < 8; i++) {
				positions[i * 3] = i & 1 ? max[0] : min[0];
				positions[i * 3 + 1] = i & 2 ? max[1] : min[1];
				positions[i * 3 + 2] = i & 4 ? max[2] : min[2];
			}
			const indices = new Uint16Array([
				0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 7, 3,
				2, 6, 7, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5,
			]);
			const geometryData = new SDV.GeometryData(
				new SDV.PrimitiveData(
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
						2,
						0,
						2,
						false,
						indices.length,
					),
				),
				SDV.PRIMITIVE_MODE.TRIANGLES,
			);
			geometryData.material = new SDV.MaterialStandardData({
				color: "#0088ff",
				side: SDV.MATERIAL_SIDE.DOUBLE,
			});
			const node = new SDV.TreeNode("box");
			node.addData(geometryData);
			SDV.sceneTree.root.addChild(node);
			SDV.sceneTree.root.updateVersion();
			await viewport.update();
			viewport.show = true;
			// the camera is set before the rectangle is placed
			await viewport.camera.set(camera.position, camera.target, {
				duration: 0,
			});
			viewport.render();

			const state = {matrices: [] as number[][]};
			(<any>window).placementState = state;
			SDV.addListener(
				SDV.EVENTTYPE_TRANSFORMATION_TOOLS.MATRIX_CHANGED,
				(e: any) => {
					for (const m of e.transformations)
						state.matrices.push(Array.from(m));
				},
			);

			(<any>window).placementNode = node;
			(<any>window).placementRectangle = new RectangleTransform(
				viewport,
				[node],
				{
					plane: {
						type: "plane",
						origin: [0, 0, 0],
						vector_u: [1, 0, 0],
						vector_v: [0, 1, 0],
					},
					placement,
				},
			);

			(<any>window).placementScreen = (p: number[]) => {
				const ndc = viewport.camera.project(p);
				const rect = viewport.canvas.getBoundingClientRect();
				return [
					rect.left + ((ndc[0] + 1) / 2) * rect.width,
					rect.top + ((1 - ndc[1]) / 2) * rect.height,
				];
			};
			(<any>window).placementMoveCamera = async (c: {
				position: number[];
				target: number[];
			}) => {
				await viewport.camera.set(c.position, c.target, {duration: 0});
				viewport.render();
			};
			(<any>window).placementCameraPosition = () =>
				Array.from(viewport.camera.position as number[]);
			// where the pointer ray through the world point p meets the plane
			// z = planeZ (the camera position plus t times the direction)
			(<any>window).placementRayHit = (p: number[], planeZ: number) => {
				const c = Array.from(viewport.camera.position as number[]);
				const t = (planeZ - c[2]) / (p[2] - c[2]);
				return [0, 1, 2].map((i) => c[i] + t * (p[i] - c[i]));
			};
			// the foot point of the plane on its normal, z for the XY plane
			(<any>window).placementPlaneOrigin = () => {
				let origin: number[] | undefined;
				SDV.sceneTree.root.traverse((n: any) => {
					const t = n.transformations.find(
						(t: any) => t.id === "SD_rect_dt_parent",
					);
					if (t) origin = Array.from(t.matrix).slice(12, 15);
				});
				return origin;
			};
		},
		{placement, camera},
	);
	// the logo shown while loading sits above the canvas and shifts it down
	await page.locator(".sdv-logo-container").waitFor({state: "hidden"});
	await page.waitForTimeout(500);
};

const planeZ = async (page: Page) => {
	const origin = (await page.evaluate(() =>
		(<any>window).placementPlaneOrigin(),
	)) as number[] | undefined;
	expect(origin).toBeDefined();
	return origin![2];
};

test.describe("The placement of a rectangle transform", () => {
	for (const [placement, z] of [
		["center", 0.5],
		["front", 1],
		["back", 0],
	] as [Placement, number][]) {
		test(`"${placement}" puts the rectangle at z = ${z}`, async ({
			page,
		}) => {
			await setUpScene(page, placement);
			expect(Math.abs((await planeZ(page)) - z)).toBeLessThan(1e-4);
		});
	}

	test("auto puts the rectangle on the top with the camera above", async ({
		page,
	}) => {
		await setUpScene(page, "auto", ABOVE);
		expect(Math.abs((await planeZ(page)) - 1)).toBeLessThan(1e-4);
	});

	test("auto puts the rectangle on the bottom with the camera below", async ({
		page,
	}) => {
		await setUpScene(page, "auto", BELOW);
		expect(Math.abs((await planeZ(page)) - 0)).toBeLessThan(1e-4);
	});

	test("auto keeps the rectangle where it was placed when the camera orbits", async ({
		page,
	}) => {
		await setUpScene(page, "auto", ABOVE);
		expect(Math.abs((await planeZ(page)) - 1)).toBeLessThan(1e-4);
		await page.evaluate((c) => (<any>window).placementMoveCamera(c), BELOW);
		// the camera is below the box now
		expect(
			await page.evaluate(
				() => (<any>window).placementCameraPosition()[2],
			),
		).toBeLessThan(0);
		await page.waitForTimeout(500);
		expect(Math.abs((await planeZ(page)) - 1)).toBeLessThan(1e-4);
	});

	test("a missing placement puts the rectangle in the center", async ({
		page,
	}) => {
		await setUpScene(page, undefined);
		expect(Math.abs((await planeZ(page)) - 0.5)).toBeLessThan(1e-4);
	});

	test("auto is decided again when the rectangle is placed again", async ({
		page,
	}) => {
		await setUpScene(page, "auto", ABOVE);
		expect(Math.abs((await planeZ(page)) - 1)).toBeLessThan(1e-4);
		await page.evaluate((c) => (<any>window).placementMoveCamera(c), BELOW);
		expect(
			await page.evaluate(
				() => (<any>window).placementCameraPosition()[2],
			),
		).toBeLessThan(0);
		await page.evaluate(() => {
			(<any>window).placementRectangle.setNodes([
				(<any>window).placementNode,
			]);
		});
		await page.waitForTimeout(500);
		expect(Math.abs((await planeZ(page)) - 0)).toBeLessThan(1e-4);
	});

	test("a move of a front rectangle follows the pointer on the top face", async ({
		page,
	}) => {
		await setUpScene(page, "front");
		// two points on the top face: the pointer moves from one to the other
		const start: Point = [0, 0, 1];
		const end: Point = [0.8, 0.4, 1];
		const [[x1, y1], [x2, y2]] = (await page.evaluate(
			(ps) => ps.map((p) => (<any>window).placementScreen(p)),
			[start, end],
		)) as [number, number][];
		await page.mouse.move(x1, y1, {steps: 4});
		// only the matrices of the drag count, not the one of the creation
		await page.evaluate(() => {
			(<any>window).placementState.matrices.length = 0;
		});
		await page.mouse.down();
		await page.mouse.move(x2, y2, {steps: 8});
		await page.mouse.up();
		await page.waitForTimeout(500);

		const matrices = (await page.evaluate(
			() => (<any>window).placementState.matrices,
		)) as number[][];
		expect(matrices.length).toBeGreaterThan(0);
		// The drag follows the pointer on a plane PLANE_Z_OFFSET = 0.1 above the
		// rectangle along its normal (RectangleTransformTranslationHandler),
		// here z = 1.1. The expected move is where the pointer rays meet that
		// plane. The tolerance covers the rounding to pixels (about 0.007); the old
		// code is off by at least 0.04.
		// A rectangle at z = 0.5 would give a move of about (0.86, 0.43).
		const [h1, h2] = (await page.evaluate(
			(ps) => ps.map((p) => (<any>window).placementRayHit(p, 1.1)),
			[start, end],
		)) as number[][];
		const expected = [h2[0] - h1[0], h2[1] - h1[1]];
		const last = matrices[matrices.length - 1];
		expect(Math.abs(last[12] - expected[0])).toBeLessThan(0.02);
		expect(Math.abs(last[13] - expected[1])).toBeLessThan(0.02);
		expect(Math.abs(last[14])).toBeLessThan(1e-4);
	});
});
