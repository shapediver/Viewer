import {expect, type Page, test} from "@playwright/test";
import {installLegacyEngineValues} from "../legacyEngineValues";

// A rectangle transform on a node which carries both its geometry and its own
// matrix (SS-10121, e.g. "name.transformations[0]" of a Grasshopper attached
// transformation). The node's matrix is part of its world matrix already, so
// the rectangle has to sit on the geometry, not at twice the node's offset.

type Point = [number, number, number];

// the node's own translation, away from the origin in every axis
const OFFSET: Point = [5, 3, 2];
// the geometry is a slab around the node's origin, 0.1 thick
const HALF = 0.5;
const THICKNESS = 0.1;
const CENTER: Point = [OFFSET[0], OFFSET[1], OFFSET[2] + THICKNESS / 2];

const setUpScene = async (page: Page) => {
	await page.goto("test-cdn/index.html");
	await installLegacyEngineValues(page);
	await page.evaluate(
		async ({OFFSET, HALF, THICKNESS, CENTER}) => {
			const SDV = (<any>window).SDV;
			const {RectangleTransform} = (<any>window).SDVTransformationTools;

			const viewport = await SDV.createViewport({
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
				id: "myViewport",
				visibility: SDV.VISIBILITY_MODE.MANUAL,
			});
			(<any>window).__applyLegacyEngineValues(viewport, {
				grid: true,
				groundPlane: true,
			});

			const positions = new Float32Array(24);
			for (let i = 0; i < 8; i++)
				positions.set(
					[
						i & 1 ? HALF : -HALF,
						i & 2 ? HALF : -HALF,
						i & 4 ? THICKNESS : 0,
					],
					i * 3,
				);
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

			// parent without geometry, child with geometry and its own matrix
			const parent = new SDV.TreeNode("cutout");
			const node = new SDV.TreeNode("transformations[0]");
			node.addData(geometryData);
			node.addTransformation({
				id: "gltf_matrix",
				matrix: new Float32Array([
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
					OFFSET[0],
					OFFSET[1],
					OFFSET[2],
					1,
				]),
			});
			parent.addChild(node);
			SDV.sceneTree.root.addChild(parent);
			SDV.sceneTree.root.updateVersion();
			await viewport.update();
			viewport.show = true;
			// look down onto the slab
			await viewport.camera.set(
				[CENTER[0], CENTER[1] - 0.01, CENTER[2] + 12],
				CENTER,
				{duration: 0},
			);
			viewport.render();

			const state = {matrices: [] as number[][]};
			(<any>window).ownMatrixState = state;
			SDV.addListener(
				SDV.EVENTTYPE_TRANSFORMATION_TOOLS.MATRIX_CHANGED,
				(e: any) => {
					for (const m of e.transformations)
						state.matrices.push(Array.from(m));
				},
			);

			new RectangleTransform(viewport, [node]);

			(<any>window).ownMatrixScreen = (p: number[]) => {
				const ndc = viewport.camera.project(p);
				const rect = viewport.canvas.getBoundingClientRect();
				return [
					rect.left + ((ndc[0] + 1) / 2) * rect.width,
					rect.top + ((1 - ndc[1]) / 2) * rect.height,
				];
			};
			(<any>window).ownMatrixPlaneOrigin = () => {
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
		{OFFSET, HALF, THICKNESS, CENTER},
	);
	// the logo shown while loading sits above the canvas and shifts it down
	await page.locator(".sdv-logo-container").waitFor({state: "hidden"});
	await page.waitForTimeout(500);
};

test.describe("A rectangle transform on a node with its own matrix", () => {
	test.beforeEach(async ({page}) => {
		await setUpScene(page);
	});

	test("the interaction plane goes through the geometry", async ({page}) => {
		const origin = (await page.evaluate(() =>
			(<any>window).ownMatrixPlaneOrigin(),
		)) as number[] | undefined;
		expect(origin).toBeDefined();
		// the plane is horizontal, its origin is the foot point on the z axis
		expect(origin![0]).toBeCloseTo(0, 3);
		expect(origin![1]).toBeCloseTo(0, 3);
		expect(origin![2]).toBeCloseTo(CENTER[2], 3);
	});

	test("a move of the geometry reports its translation", async ({page}) => {
		const target: Point = [CENTER[0] + 0.6, CENTER[1] + 0.3, CENTER[2]];
		const [[x1, y1], [x2, y2]] = (await page.evaluate(
			(ps) => ps.map((p) => (<any>window).ownMatrixScreen(p)),
			[CENTER, target],
		)) as [number, number][];
		await page.mouse.move(x1, y1, {steps: 4});
		await page.mouse.down();
		await page.mouse.move(x2, y2, {steps: 8});
		await page.mouse.up();
		await page.waitForTimeout(500);

		const matrices = (await page.evaluate(
			() => (<any>window).ownMatrixState.matrices,
		)) as number[][];
		expect(matrices.length).toBeGreaterThan(0);
		// the last matrix is the node's placement: its own offset plus the
		// move of about 0.6 along x and 0.3 along y
		const last = matrices[matrices.length - 1];
		expect(last[12]).toBeCloseTo(OFFSET[0] + 0.6, 1);
		expect(last[13]).toBeCloseTo(OFFSET[1] + 0.3, 1);
		expect(last[14]).toBeCloseTo(OFFSET[2], 1);
	});
});
