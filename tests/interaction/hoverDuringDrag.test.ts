import {expect, type Page, test} from "@playwright/test";
import {installLegacyEngineValues} from "../legacyEngineValues";

// While a mouse button is held and the pointer is dragged (camera orbit), the
// hover under the pointer is not picked (SS-10800):
// - a drag that starts over box A and moves over box B hovers nothing new
//   during the drag,
// - after the button is released over B, B is hovered once,
// - a plain move without a button over B hovers B at once.

type Point = [number, number, number];

// on top of the small box A
const A: Point = [-5, 0, 1];
// on top of the large box B (stays under the pointer while the camera orbits)
const B: Point = [6, 0, 1];

const setUpScene = async (page: Page) => {
	await page.goto("test-cdn/index.html");
	await installLegacyEngineValues(page);
	await page.evaluate(async () => {
		const SDV = (<any>window).SDV;
		const {HoverManager, InteractionData, InteractionEngine} = (<any>window)
			.SDVInteractions;

		const viewport = await SDV.createViewport({
			canvas: <HTMLCanvasElement>document.getElementById("canvas"),
			id: "myViewport",
			visibility: SDV.VISIBILITY_MODE.MANUAL,
		});
		(<any>window).__applyLegacyEngineValues(viewport, {
			grid: true,
			groundPlane: true,
		});

		const createBox = (name: string, min: number[], max: number[]) => {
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
			const node = new SDV.TreeNode(name);
			node.addData(geometryData);
			SDV.sceneTree.root.addChild(node);
			return node;
		};

		const nodes = [
			createBox("A", [-6, -1, 0], [-4, 1, 1]),
			createBox("B", [-2, -30, 0], [30, 30, 1]),
		];
		SDV.sceneTree.root.updateVersion();
		await viewport.update();
		viewport.show = true;
		await viewport.camera.set([0, -1, 20], [0, 0, 0], {duration: 0});
		// a slow orbit without damping keeps B under the pointer at the
		// release on any machine (a slow CI runner orbited it out of view)
		viewport.camera.rotationSpeed = 0.05;
		viewport.camera.damping = 0;
		viewport.render();

		const engine = new InteractionEngine(viewport);
		const hover = new HoverManager();
		engine.addInteractionManager(hover);
		for (const node of nodes) {
			node.addData(new InteractionData({hover: true}));
			node.updateVersion();
		}
		await viewport.update();

		const state = {events: [] as string[]};
		(<any>window).hoverDuringDragState = state;
		(<any>window).hoverDuringDragViewport = viewport;
		SDV.addListener(SDV.EVENTTYPE.INTERACTION.HOVER_ON, (e: any) =>
			state.events.push(...e.nodes.map((n: any) => `on:${n.name}`)),
		);
		// HOVER_OFF lists the nodes still hovered, not the one that was unhovered
		SDV.addListener(SDV.EVENTTYPE.INTERACTION.HOVER_OFF, () =>
			state.events.push("off"),
		);

		(<any>window).hoverDuringDragScreen = (p: number[]) => {
			const ndc = viewport.camera.project(p);
			const rect = viewport.canvas.getBoundingClientRect();
			return [
				rect.left + ((ndc[0] + 1) / 2) * rect.width,
				rect.top + ((1 - ndc[1]) / 2) * rect.height,
			];
		};
	});
	// the logo shown while loading sits above the canvas and shifts it down
	await page.locator(".sdv-logo-container").waitFor({state: "hidden"});
	await page.waitForTimeout(500);
};

const screen = async (page: Page, p: Point) =>
	(await page.evaluate((p) => (<any>window).hoverDuringDragScreen(p), p)) as [
		number,
		number,
	];

const events = (page: Page) =>
	page.evaluate(() => [...(<any>window).hoverDuringDragState.events]);

const clearEvents = (page: Page) =>
	page.evaluate(() => {
		(<any>window).hoverDuringDragState.events.length = 0;
	});

test.describe("Hover during a drag", () => {
	test.beforeEach(async ({page}) => {
		await setUpScene(page);
	});

	test("a move without a button hovers the box under the pointer at once", async ({
		page,
	}) => {
		const [ax, ay] = await screen(page, A);
		const [bx, by] = await screen(page, B);
		await page.mouse.move(ax, ay, {steps: 4});
		await expect.poll(() => events(page)).toEqual(["on:A"]);
		await page.mouse.move(bx, by, {steps: 10});
		await expect
			.poll(async () => (await events(page)).filter((e) => e === "on:B"))
			.toEqual(["on:B"]);
	});

	test("a drag from one box over another hovers nothing until the button is released", async ({
		page,
	}) => {
		const [ax, ay] = await screen(page, A);
		const [bx, by] = await screen(page, B);
		await page.mouse.move(ax, ay, {steps: 4});
		await expect.poll(() => events(page)).toEqual(["on:A"]);
		await clearEvents(page);

		await page.mouse.down();
		await page.mouse.move(bx, by, {steps: 30});
		await page.waitForTimeout(300);
		// the hover of A ends with the drag, and B is not hovered while the
		// button is held
		expect(await events(page)).toEqual(["off"]);

		await page.mouse.up();
		// the pointer is over B (the camera orbited, B is large)
		await expect
			.poll(async () => (await events(page)).filter((e) => e === "on:B"))
			.toEqual(["on:B"]);
		await page.waitForTimeout(300);
		expect((await events(page)).filter((e) => e === "on:B")).toEqual([
			"on:B",
		]);
	});

	test("with a fixed camera a drag from one box over another hovers it during the drag", async ({
		page,
	}) => {
		await page.evaluate(() => {
			(<any>window).hoverDuringDragViewport.camera.enabled = false;
		});
		const [ax, ay] = await screen(page, A);
		const [bx, by] = await screen(page, B);
		await page.mouse.move(ax, ay, {steps: 4});
		await expect.poll(() => events(page)).toEqual(["on:A"]);
		await clearEvents(page);

		await page.mouse.down();
		await page.mouse.move(bx, by, {steps: 30});
		// B is hovered before the button is released
		await expect
			.poll(async () => (await events(page)).filter((e) => e === "on:B"))
			.toEqual(["on:B"]);
		await page.mouse.up();
	});
});
