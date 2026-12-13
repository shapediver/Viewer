import {expect, type Page, test} from "@playwright/test";
import {installLegacyEngineValues} from "../legacyEngineValues";

// One mesh used by three nodes (SS-10644): one GeometryData in three tree
// nodes. Hovering the middle node highlights that node only, and HOVER_ON
// reports it. The other two keep their material.

const setUpScene = async (page: Page) => {
	await page.goto("test-cdn/index.html");
	await installLegacyEngineValues(page);
	await page.evaluate(async () => {
		const shift = (x: number) => [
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
			x,
			0,
			0,
			1,
		];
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

		const positions = new Float32Array(24);
		for (let i = 0; i < 8; i++) {
			positions[i * 3] = i & 1 ? 0.5 : -0.5;
			positions[i * 3 + 1] = i & 2 ? 0.5 : -0.5;
			positions[i * 3 + 2] = i & 4 ? 1 : 0;
		}
		const indices = new Uint16Array([
			0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 7, 3, 2, 6,
			7, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5,
		]);
		const geometry = new SDV.GeometryData(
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
		geometry.material = new SDV.MaterialStandardData({
			color: "#0088ff",
			side: SDV.MATERIAL_SIDE.DOUBLE,
		});

		const effect = new SDV.MaterialStandardData({
			color: "#ff0000",
			side: SDV.MATERIAL_SIDE.DOUBLE,
		});
		const hover = new HoverManager("hover", effect);
		const nodes = [-3, 0, 3].map((x, i) => {
			const node = new SDV.TreeNode(`shared${i}`);
			node.addData(geometry);
			node.addTransformation({id: "place", matrix: shift(x)});
			node.addData(
				new InteractionData({hover: true}, undefined, [hover.id]),
			);
			SDV.sceneTree.root.addChild(node);
			return node;
		});
		SDV.sceneTree.root.updateVersion();
		await viewport.update();
		viewport.show = true;
		await viewport.camera.set([0, -1, 20], [0, 0, 0], {duration: 0});
		viewport.render();

		const engine = new InteractionEngine(viewport);
		engine.addInteractionManager(hover);
		await viewport.update();

		const state = {hovered: [] as string[]};
		(<any>window).sharedMeshState = state;
		SDV.addListener(SDV.EVENTTYPE.INTERACTION.HOVER_ON, (e: any) => {
			state.hovered = [e.nodes[e.nodes.length - 1].name];
		});
		SDV.addListener(SDV.EVENTTYPE.INTERACTION.HOVER_OFF, () => {
			state.hovered = [];
		});

		// the names of the nodes whose object is drawn with the effect material
		(<any>window).sharedMeshHighlighted = () => {
			const names: string[] = [];
			viewport.threeJsCoreObjects.scene.traverse((object: any) => {
				if (!object.isMesh || !object.visible) return;
				const materials = Array.isArray(object.material)
					? object.material
					: [object.material];
				if (
					!materials.some((m: any) => m?.userData?.SDid === effect.id)
				)
					return;
				// a highlighted static-batch member is drawn by an overlay mesh
				// under the batch root, which reads from its source mesh (SS-10798)
				const source = object.source ?? object;
				const node = nodes.find(
					(n: any) =>
						n.convertedObject[viewport.id] === source.parent,
				);
				names.push(node ? node.name : "unknown");
			});
			return names.sort();
		};
		(<any>window).sharedMeshScreen = (p: number[]) => {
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

const moveTo = async (page: Page, p: number[]) => {
	const [x, y] = (await page.evaluate(
		(p) => (<any>window).sharedMeshScreen(p),
		p,
	)) as [number, number];
	await page.mouse.move(10, 10);
	await page.mouse.move(x, y, {steps: 6});
	await page.waitForTimeout(300);
};

const highlighted = (page: Page) =>
	page.evaluate(() => (<any>window).sharedMeshHighlighted() as string[]);
const hovered = (page: Page) =>
	page.evaluate(() => [...(<any>window).sharedMeshState.hovered]);

test.describe("A mesh used by several nodes", () => {
	test("the hover highlight colours only the hovered node", async ({
		page,
	}) => {
		await setUpScene(page);
		await expect.poll(() => highlighted(page)).toEqual([]);

		await moveTo(page, [0, 0, 1]);
		await expect.poll(() => hovered(page)).toEqual(["shared1"]);
		await expect.poll(() => highlighted(page)).toEqual(["shared1"]);

		await moveTo(page, [3, 0, 1]);
		await expect.poll(() => hovered(page)).toEqual(["shared2"]);
		await expect.poll(() => highlighted(page)).toEqual(["shared2"]);

		await page.mouse.move(10, 10);
		await expect.poll(() => hovered(page)).toEqual([]);
		await expect.poll(() => highlighted(page)).toEqual([]);
	});
});
