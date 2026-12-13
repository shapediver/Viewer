import {expect, test} from "@playwright/test";
import {installLegacyEngineValues} from "../legacyEngineValues";

// A box selection (the Alt key held while the pointer is dragged) keeps its own
// path while the camera is movable: the drag is not treated as a camera drag
// whose hover pick is skipped (SS-10800), so the rectangle selects the boxes
// it covers.

test("a box selection drag with a movable camera selects the covered boxes", async ({
	page,
}) => {
	await page.goto("test-cdn/index.html");
	await installLegacyEngineValues(page);
	await page.evaluate(async () => {
		const SDV = (<any>window).SDV;
		const {MultiSelectManager, InteractionData, InteractionEngine} = (<any>(
			window
		)).SDVInteractions;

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
			createBox("B", [-1, -1, 0], [1, 1, 1]),
			createBox("C", [4, -1, 0], [6, 1, 1]),
		];
		SDV.sceneTree.root.updateVersion();
		await viewport.update();
		viewport.show = true;
		await viewport.camera.set([0, -1, 20], [0, 0, 0], {duration: 0});
		viewport.render();

		const engine = new InteractionEngine(viewport);
		const multiSelect = new MultiSelectManager();
		engine.addInteractionManager(multiSelect);
		for (const node of nodes) {
			node.addData(new InteractionData({select: true}));
			node.updateVersion();
		}
		await viewport.update();

		const selected = new Set<string>();
		(<any>window).boxSelectionSelected = selected;
		SDV.addListener(SDV.EVENTTYPE.INTERACTION.MULTI_SELECT_ON, (e: any) =>
			selected.add(e.node.name),
		);
		SDV.addListener(SDV.EVENTTYPE.INTERACTION.MULTI_SELECT_OFF, (e: any) =>
			selected.delete(e.node.name),
		);

		(<any>window).boxSelectionScreen = (p: number[]) => {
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

	const screen = async (p: number[]) =>
		(await page.evaluate(
			(p) => (<any>window).boxSelectionScreen(p),
			p,
		)) as [number, number];
	// a rectangle over A and B, not over C
	const [x1, y1] = await screen([-7, -3, 1]);
	const [x2, y2] = await screen([2, 3, 1]);

	await page.mouse.move(x1, y1);
	await page.keyboard.down("Alt");
	await page.mouse.down();
	await page.mouse.move(x2, y2, {steps: 20});
	// the rectangle follows the pointer while the button is held (the drag is
	// not skipped as a camera drag)
	await expect
		.poll(() =>
			page.evaluate(() => {
				const div = [...document.body.querySelectorAll("div")].find(
					(d) =>
						d.style.zIndex === "9999" &&
						d.style.position === "absolute",
				);
				return div ? parseFloat(div.style.width) : 0;
			}),
		)
		.toBeGreaterThan((x2 - x1) * 0.9);
	await page.mouse.up();
	await page.keyboard.up("Alt");

	await expect
		.poll(() =>
			page.evaluate(() => [...(<any>window).boxSelectionSelected].sort()),
		)
		.toEqual(["A", "B"]);
});
