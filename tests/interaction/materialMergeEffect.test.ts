import {expect, type Page, test} from "@playwright/test";
import {installLegacyEngineValues} from "../legacyEngineValues";

// A material merge effect (SS-10021) applies only the given properties on top
// of each object's own material: a textured plane keeps its own map (and its
// glTF style flipY false) and a plain plane keeps its own settings, both
// tinted red. Deselecting restores the original materials.

const name = "materialMergeEffect";

const setUpScene = async (page: Page) => {
	await page.goto("test-cdn/index.html");
	await installLegacyEngineValues(page);
	await page.evaluate(async () => {
		const SDV = (<any>window).SDV;
		const {InteractionData, InteractionEngine, SelectManager} = (<any>(
			window
		)).SDVInteractions;

		const viewport = await SDV.createViewport({
			canvas: <HTMLCanvasElement>document.getElementById("canvas"),
			id: "myViewport",
			visibility: SDV.VISIBILITY_MODE.MANUAL,
		});
		// the baseline shows the grid on white, and no ground plane: a lit
		// plane without lights would cover it in black
		(<any>window).__applyLegacyEngineValues(viewport, {grid: true});

		// an asymmetric texture: black square in the top left corner,
		// gray bar at the bottom, white elsewhere
		const textureCanvas = document.createElement("canvas");
		textureCanvas.width = 64;
		textureCanvas.height = 64;
		const context = textureCanvas.getContext("2d")!;
		context.fillStyle = "#ffffff";
		context.fillRect(0, 0, 64, 64);
		context.fillStyle = "#000000";
		context.fillRect(0, 0, 28, 28);
		context.fillStyle = "#808080";
		context.fillRect(0, 52, 64, 12);
		const image = new Image();
		await new Promise<void>((resolve, reject) => {
			image.onload = () => resolve();
			image.onerror = () => reject(new Error("texture did not load"));
			image.src = textureCanvas.toDataURL("image/png");
		});

		// a plane in the xy plane; the top of the image (v = 0, glTF style) is at max y
		const plane = (xMin: number, xMax: number, material: any) => {
			const positions = new Float32Array([
				xMin,
				-1.5,
				0,
				xMax,
				-1.5,
				0,
				xMin,
				1.5,
				0,
				xMax,
				1.5,
				0,
			]);
			const uvs = new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]);
			const indices = new Uint16Array([0, 1, 3, 0, 3, 2]);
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
						TEXCOORD_0: new SDV.AttributeData(
							uvs,
							2,
							8,
							0,
							4,
							false,
							uvs.length,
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
			const node = new SDV.TreeNode("plane");
			node.addData(geometryData);
			return {node, geometryData};
		};

		// unlit materials: the scene has no lights, so the colors show as they are
		const texturedMaterial = new SDV.MaterialUnlitData({
			color: "#ffffff",
			map: new SDV.MapData(image, {flipY: false}),
			side: SDV.MATERIAL_SIDE.DOUBLE,
		});
		const plainMaterial = new SDV.MaterialUnlitData({
			color: "#2060d0",
			side: SDV.MATERIAL_SIDE.DOUBLE,
		});
		const textured = plane(-4, -0.5, texturedMaterial);
		const plain = plane(0.5, 4, plainMaterial);

		const effect = {
			type: "materialMerge",
			definition: {type: "standard", merge: true, color: "#ff0000"},
			maps: {},
		};

		const managers: any[] = [];
		for (const [id, object] of [
			["textured", textured],
			["plain", plain],
		] as const) {
			// a click on the other plane must not clear this selection, so no deselectOnEmpty
			const select = new SelectManager("select_" + id, effect, false);
			managers.push(select);
			new InteractionEngine(viewport).addInteractionManager(select);
			object.node.addData(
				new InteractionData({select: true}, undefined, [select.id]),
			);
			SDV.sceneTree.root.addChild(object.node);
		}

		SDV.sceneTree.root.updateVersion();
		await viewport.update();
		viewport.show = true;
		await viewport.camera.set([0, -0.01, 8], [0, 0, 0], {duration: 0});
		viewport.render();

		(<any>window).mergeState = {
			managers,
			textured: textured.geometryData,
			plain: plain.geometryData,
			texturedMaterial,
			plainMaterial,
			image,
		};
		(<any>window).mergeScreen = (p: number[]) => {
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

const click = async (page: Page, point: number[]) => {
	const [x, y] = (await page.evaluate(
		(p) => (<any>window).mergeScreen(p),
		point,
	)) as [number, number];
	await page.mouse.move(x, y, {steps: 3});
	await page.mouse.down();
	await page.mouse.up();
};

const effects = (page: Page) =>
	page.evaluate(() => {
		const state = (<any>window).mergeState;
		const describe = (geometry: any) =>
			geometry.effectMaterials.map((e: any) => ({
				// the merged material keeps the class of the object's own material
				sameClass:
					e.material.constructor === geometry.material.constructor,
				isUnlit:
					e.material instanceof (<any>window).SDV.MaterialUnlitData,
				color: String(e.material.color).toLowerCase(),
				flipY: e.material.map ? e.material.map.flipY : null,
				sameImage: e.material.map
					? e.material.map.image === state.image
					: null,
				ownMap: e.material.map ? !!e.material.map : false,
				isOriginal:
					e.material === state.texturedMaterial ||
					e.material === state.plainMaterial,
				id: e.material.id,
			}));
		return {
			textured: describe(state.textured),
			plain: describe(state.plain),
			originalTexturedColor: String(
				state.texturedMaterial.color,
			).toLowerCase(),
			originalFlipY: state.texturedMaterial.map.flipY,
		};
	});

test.describe("Material merge effect", () => {
	test("tints each object's own material and restores it on deselect", async ({
		page,
	}) => {
		await setUpScene(page);

		await expect(page).toHaveScreenshot(name + "/initial.png", {
			timeout: 15000,
		});

		await click(page, [-2.25, 0, 0]);
		await click(page, [2.25, 0, 0]);
		await page.mouse.move(0, 0);
		await page.waitForTimeout(500);

		const selected = await effects(page);
		expect(selected.textured).toHaveLength(1);
		expect(selected.plain).toHaveLength(1);
		const texturedEffect = selected.textured[selected.textured.length - 1];
		const plainEffect = selected.plain[selected.plain.length - 1];
		// own map kept, glTF style, tinted red
		expect(texturedEffect.color).toBe("#ff0000");
		expect(texturedEffect.sameImage).toBe(true);
		expect(texturedEffect.flipY).toBe(false);
		expect(texturedEffect.isOriginal).toBe(false);
		// the definition says "standard", the object's own unlit type stays
		expect(texturedEffect.sameClass).toBe(true);
		expect(texturedEffect.isUnlit).toBe(true);
		expect(plainEffect.sameClass).toBe(true);
		expect(plainEffect.isUnlit).toBe(true);
		// the plain plane is tinted without getting a map
		expect(plainEffect.color).toBe("#ff0000");
		expect(plainEffect.ownMap).toBe(false);
		expect(plainEffect.isOriginal).toBe(false);
		// two different materials, the originals unchanged
		expect(texturedEffect.id).not.toBe(plainEffect.id);
		expect(selected.originalTexturedColor).toBe("#ffffff");
		expect(selected.originalFlipY).toBe(false);

		await expect(page).toHaveScreenshot(name + "/selected.png", {
			timeout: 15000,
		});

		await page.evaluate(() =>
			(<any>window).mergeState.managers.forEach((m: any) => m.deselect()),
		);
		await page.mouse.move(0, 0);
		await page.waitForTimeout(500);

		const deselected = await effects(page);
		expect(deselected.textured).toHaveLength(0);
		expect(deselected.plain).toHaveLength(0);

		await expect(page).toHaveScreenshot(name + "/initial.png", {
			timeout: 15000,
		});
	});
});
