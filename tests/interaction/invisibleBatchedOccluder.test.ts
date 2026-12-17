import {expect, type Page, test} from "@playwright/test";
import {installLegacyEngineValues} from "../legacyEngineValues";

// Two static plates with the same material in front of an interactive box
// (SS-10930, e.g. an invisible plate in front of a selectable text). Static
// batching puts the plates into one BatchedMesh. With occludeBySceneGeometry:
// - invisible plates (opacity 0) do not occlude: the box is hovered and
//   selected through them,
// - opaque plates still occlude the box.

type Point = [number, number, number];

// on top of a plate, in front of the box
const PLATE: Point = [-0.8, 0, 1.6];
// on top of the box, away from the plates
const BOX: Point = [1.8, 1.8, 1];

const setUpScene = async (page: Page, opacity: number) => {
	await page.goto("test-cdn/index.html");
	await installLegacyEngineValues(page);
	await page.evaluate(async (opacity) => {
		const SDV = (<any>window).SDV;
		const {
			HoverManager,
			InteractionData,
			InteractionEngine,
			SelectManager,
		} = (<any>window).SDVInteractions;

		const viewport = await SDV.createViewport({
			canvas: <HTMLCanvasElement>document.getElementById("canvas"),
			id: "myViewport",
			visibility: SDV.VISIBILITY_MODE.MANUAL,
		});
		(<any>window).__applyLegacyEngineValues(viewport, {
			grid: true,
			groundPlane: true,
		});

		const createBox = (
			name: string,
			min: number[],
			max: number[],
			material: any,
		) => {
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
			geometryData.material = material;
			const node = new SDV.TreeNode(name);
			node.addData(geometryData);
			SDV.sceneTree.root.addChild(node);
			return node;
		};

		const box = createBox(
			"box",
			[-2, -2, 0],
			[2, 2, 1],
			new SDV.MaterialStandardData({
				color: "#0088ff",
				side: SDV.MATERIAL_SIDE.DOUBLE,
			}),
		);
		// two plates with the same material: one batch
		const plateMaterial = () =>
			new SDV.MaterialStandardData({
				color: "#ffffff",
				opacity,
				alphaMode: opacity < 1 ? "blend" : "opaque",
				side: SDV.MATERIAL_SIDE.DOUBLE,
			});
		createBox("plate1", [-1.5, -1, 1.5], [-0.1, 1, 1.7], plateMaterial());
		createBox("plate2", [0.1, -1, 1.5], [1.5, 1, 1.7], plateMaterial());
		SDV.sceneTree.root.updateVersion();
		await viewport.update();
		viewport.show = true;
		await viewport.camera.set([0, -1, 20], [0, 0, 0], {duration: 0});
		viewport.render();

		const state = {hovered: false, selected: false, batches: 0};
		(<any>window).invisibleBatchState = state;
		viewport.threeJsCoreObjects.scene.traverse((o: any) => {
			if (o.isBatchedMesh) state.batches++;
		});

		const engine = new InteractionEngine(viewport);
		const select = new SelectManager("select");
		const hover = new HoverManager("hover");
		engine.addInteractionManager(select);
		engine.addInteractionManager(hover);
		hover.occludeBySceneGeometry = true;
		select.occludeBySceneGeometry = true;
		box.addData(
			new InteractionData({select: true, hover: true}, undefined, [
				select.id,
				hover.id,
			]),
		);
		box.updateVersion();
		await viewport.update();

		SDV.addListener(SDV.EVENTTYPE.INTERACTION.HOVER_ON, () => {
			state.hovered = true;
		});
		SDV.addListener(SDV.EVENTTYPE.INTERACTION.HOVER_OFF, () => {
			state.hovered = false;
		});
		SDV.addListener(SDV.EVENTTYPE.INTERACTION.SELECT_ON, () => {
			state.selected = true;
		});

		(<any>window).invisibleBatchScreen = (p: number[]) => {
			const ndc = viewport.camera.project(p);
			const rect = viewport.canvas.getBoundingClientRect();
			return [
				rect.left + ((ndc[0] + 1) / 2) * rect.width,
				rect.top + ((1 - ndc[1]) / 2) * rect.height,
			];
		};
	}, opacity);
	// the logo shown while loading sits above the canvas and shifts it down
	await page.locator(".sdv-logo-container").waitFor({state: "hidden"});
	await page.waitForTimeout(500);
};

const screenOf = async (page: Page, p: Point) =>
	(await page.evaluate((p) => (<any>window).invisibleBatchScreen(p), p)) as [
		number,
		number,
	];

const hoverAt = async (page: Page, p: Point) => {
	const [x, y] = await screenOf(page, p);
	await page.mouse.move(10, 10);
	await page.mouse.move(x, y, {steps: 6});
	await page.waitForTimeout(300);
};

const clickAt = async (page: Page, p: Point) => {
	const [x, y] = await screenOf(page, p);
	await page.mouse.move(x, y, {steps: 6});
	await page.mouse.down();
	await page.mouse.up();
	await page.waitForTimeout(300);
};

const state = (page: Page) =>
	page.evaluate(() => ({...(<any>window).invisibleBatchState}));

test.describe("Plates in front of an interactive box, batched", () => {
	test("invisible plates do not occlude the box", async ({page}) => {
		await setUpScene(page, 0);
		expect((await state(page)).batches).toBeGreaterThan(0);
		await hoverAt(page, PLATE);
		await expect.poll(async () => (await state(page)).hovered).toBe(true);
		await clickAt(page, PLATE);
		await expect.poll(async () => (await state(page)).selected).toBe(true);
	});

	test("opaque plates occlude the box", async ({page}) => {
		await setUpScene(page, 1);
		expect((await state(page)).batches).toBeGreaterThan(0);
		await hoverAt(page, PLATE);
		await clickAt(page, PLATE);
		expect(await state(page)).toMatchObject({
			hovered: false,
			selected: false,
		});
		// the box itself is still interactive where no plate is in front
		await hoverAt(page, BOX);
		await expect.poll(async () => (await state(page)).hovered).toBe(true);
	});
});
