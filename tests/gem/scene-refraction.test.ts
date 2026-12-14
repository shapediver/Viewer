import {Page, test as base, expect} from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import {installLegacyEngineValues} from "../legacyEngineValues";

/**
 * The opaque scene behind gems (SS-10512): the viewport option
 * `gemSceneRefraction`. false (default) keeps the stones exactly as before;
 * true lets the light leaving a stone show the opaque objects behind it, read
 * from three.js's transmission pass. Where no opaque object is behind a stone
 * the environment map is used as before. The stones are the generated pave
 * asset of the instancing tests, the opaque objects its baked boxes, both
 * served via request interception.
 */

const ASSET_HOST = "https://gem-assets.viewertests.invalid";
const STONES = `${ASSET_HOST}/pave-stones.glb`;
const BOXES = `${ASSET_HOST}/baked-boxes.glb`;
const assetsDir = path.join(__dirname, "..", "instancing", "assets");

const test = base.extend<Record<string, never>, {workerPage: Page}>({
	workerPage: [
		async ({browser}, use) => {
			const context = await browser.newContext({
				viewport: {width: 800, height: 600},
				deviceScaleFactor: 1,
			});
			const page = await context.newPage();

			await page.route(`${ASSET_HOST}/**`, async (route) => {
				const url = new URL(route.request().url());
				const assetPath = path.join(
					assetsDir,
					path.basename(url.pathname),
				);
				if (!fs.existsSync(assetPath)) {
					await route.fulfill({status: 404});
					return;
				}
				await route.fulfill({
					status: 200,
					contentType: "model/gltf-binary",
					body: fs.readFileSync(assetPath),
				});
			});

			await page.goto("test-cdn/index.html");
			await installLegacyEngineValues(page);

			await page.evaluate(
				async ({stones, boxes}: {stones: string; boxes: string}) => {
					const SDV = (<any>window).SDV;
					const DataEngine = SDV.DataEngine;
					const mat4 = (<any>window).GL_MATRIX.mat4;

					const viewer = await SDV.createViewport({
						canvas: <HTMLCanvasElement>(
							document.getElementById("canvas")
						),
						id: "myViewer",
						branding: {backgroundColor: "#000000"},
					});
					(<any>window).__applyLegacyEngineValues(viewer);
					// black, so that every lit pixel is a stone or a box
					viewer.clearColor = "#000000";
					viewer.clearAlpha = 1;
					viewer.beautyRenderDelay = 100;
					viewer.beautyRenderBlendingDuration = 100;
					viewer.shadows = false;
					viewer.gemTracing = "facets";
					viewer.groundPlaneVisibility = false;
					viewer.gridVisibility = false;
					viewer.environmentMap = SDV.ENVIRONMENT_MAP.NEUTRAL;
					(<any>window).viewer = viewer;

					await new Promise<void>((resolve) => {
						SDV.addListener(
							SDV.EVENTTYPE.TASK.TASK_END,
							(e: any) => {
								if (
									e.type ===
									SDV.TASK_TYPE.ENVIRONMENT_MAP_LOADING
								)
									resolve();
							},
						);
					});

					const rendered = () =>
						new Promise<void>((resolve) => {
							const token = SDV.addListener(
								SDV.EVENTTYPE.RENDERING
									.BEAUTY_RENDERING_FINISHED,
								() => {
									SDV.removeListener(token);
									resolve();
								},
							);
							viewer.render();
						});
					(<any>window).rendered = rendered;

					const stoneNode = await DataEngine.instance.loadContent({
						format: "gltf",
						href: stones,
					});
					const visit = (n: any) => {
						for (const d of n.data)
							if (d.primitive !== undefined)
								d.material = new SDV.MaterialGemData({
									refractionIndex: 2.42,
								});
						n.children.forEach(visit);
					};
					visit(stoneNode);
					SDV.sceneTree.addNode(stoneNode);
					SDV.sceneTree.root.updateVersion();
					viewer.show = true;
					await rendered();
					await viewer.camera!.zoomTo(undefined, {duration: 0});
					await rendered();

					// The boxes (opaque) go behind the stones as seen from the
					// camera, scaled to cover twice the stones.
					const boxNode = await DataEngine.instance.loadContent({
						format: "gltf",
						href: boxes,
					});
					SDV.sceneTree.addNode(boxNode);
					SDV.sceneTree.root.updateVersion();
					await rendered();
					const size = (box: any) =>
						Math.max(
							box.max[0] - box.min[0],
							box.max[1] - box.min[1],
							box.max[2] - box.min[2],
						);
					const center = (box: any) =>
						[0, 1, 2].map((i) => (box.min[i] + box.max[i]) / 2);
					const stoneBox = stoneNode.boundingBox;
					const boxBox = boxNode.boundingBox;
					const position = viewer.camera!.position;
					const target = viewer.camera!.target;
					const direction = [0, 1, 2].map(
						(i) => target[i] - position[i],
					);
					const length = Math.hypot(...direction);
					const behind = [0, 1, 2].map(
						(i) =>
							target[i] +
							(direction[i] / length) * size(stoneBox) * 1.5,
					);
					const scale = (2 * size(stoneBox)) / size(boxBox);
					const matrix = mat4.fromTranslation(mat4.create(), behind);
					mat4.scale(matrix, matrix, [scale, scale, scale]);
					mat4.translate(
						matrix,
						matrix,
						center(boxBox).map((v: number) => -v),
					);
					boxNode.addTransformation({id: "behind", matrix});
					boxNode.updateVersion();
					(<any>window).boxNode = boxNode;
					await rendered();

					/** The gem materials of the converted stones. */
					(<any>window).gemMaterials = () => {
						const materials: any[] = [];
						const visit = (n: any) => {
							for (const d of n.data) {
								const mesh = d.convertedObject?.[viewer.id];
								if (mesh?.material?.isGemMaterial)
									materials.push(mesh.material);
							}
							n.children.forEach(visit);
						};
						visit(SDV.sceneTree.root);
						return materials;
					};

					/** The pixels of a fresh screenshot. */
					(<any>window).snapshot =
						async (): Promise<Uint8ClampedArray> => {
							await rendered();
							const url = viewer.getScreenshot();
							const image = new Image();
							await new Promise((resolve, reject) => {
								image.onload = resolve;
								image.onerror = reject;
								image.src = url;
							});
							const canvas = document.createElement("canvas");
							canvas.width = image.width;
							canvas.height = image.height;
							const context = canvas.getContext("2d")!;
							context.drawImage(image, 0, 0);
							return context.getImageData(
								0,
								0,
								canvas.width,
								canvas.height,
							).data;
						};

					/**
					 * Mean absolute difference per channel over the lit pixels
					 * (not black in either image), the share of those pixels
					 * that changed by more than 8 levels, and how many there are.
					 */
					(<any>window).compare = (
						a: Uint8ClampedArray,
						b: Uint8ClampedArray,
					) => {
						let count = 0,
							sum = 0,
							changed = 0;
						for (let i = 0; i < a.length; i += 4) {
							const litA = a[i] + a[i + 1] + a[i + 2] >= 6;
							const litB = b[i] + b[i + 1] + b[i + 2] >= 6;
							if (!litA && !litB) continue;
							let d = 0;
							for (let c = 0; c < 3; c++)
								d = Math.max(d, Math.abs(a[i + c] - b[i + c]));
							sum +=
								(Math.abs(a[i] - b[i]) +
									Math.abs(a[i + 1] - b[i + 1]) +
									Math.abs(a[i + 2] - b[i + 2])) /
								3;
							if (d > 8) changed++;
							count++;
						}
						return {
							count,
							mad: count ? sum / count : 0,
							changed: count ? changed / count : 0,
						};
					};
				},
				{stones: STONES, boxes: BOXES},
			);

			await use(page);
			await context.close();
		},
		{scope: "worker"},
	],
});

test.describe("gem scene refraction", () => {
	test.describe.configure({mode: "serial"});

	test("true shows the opaque boxes in the stones, false is the default and stays unchanged", async ({
		workerPage,
	}) => {
		const pageErrors: string[] = [];
		workerPage.on("pageerror", (error) => pageErrors.push(error.message));
		const result = await workerPage.evaluate(async () => {
			const w = <any>window;
			await w.rendered();
			const defaultValue = w.viewer.gemSceneRefraction;
			const state = () =>
				w
					.gemMaterials()
					.map((m: any) => [
						"GEM_SCENE_REFRACTION" in m.defines,
						m.transmission,
					]);
			const stateByDefault = state();
			const before = await w.snapshot();
			// setting the default again recompiles nothing and changes nothing
			w.viewer.gemSceneRefraction = false;
			const falseAgain = w.compare(before, await w.snapshot());

			w.viewer.gemSceneRefraction = true;
			const stateOn = state();
			const on = w.compare(before, await w.snapshot());

			w.viewer.gemSceneRefraction = false;
			const stateBack = state();
			const back = w.compare(before, await w.snapshot());
			return {
				defaultValue,
				stateByDefault,
				falseAgain,
				stateOn,
				on,
				stateBack,
				back,
			};
		});

		expect(result.defaultValue).toBe(false);
		expect(result.stateByDefault.length).toBeGreaterThan(0);
		expect(result.stateByDefault.every((s) => !s[0] && s[1] === 0)).toBe(
			true,
		);
		expect(result.falseAgain.mad).toBe(0);

		// every gem material gets it, and the stones show the boxes
		expect(result.stateOn.every((s) => s[0] && s[1] === 1)).toBe(true);
		expect(result.on.count).toBeGreaterThan(1000);
		expect(result.on.mad).toBeGreaterThan(0.5);

		// back to false: the same image as before
		expect(result.stateBack.every((s) => !s[0] && s[1] === 0)).toBe(true);
		expect(result.back.mad).toBe(0);
		expect(pageErrors).toEqual([]);
	});

	test("without opaque objects behind the stones, true keeps the environment map", async ({
		workerPage,
	}) => {
		const result = await workerPage.evaluate(async () => {
			const w = <any>window;
			w.boxNode.visible = false;
			w.boxNode.updateVersion();
			w.viewer.gemSceneRefraction = false;
			const before = await w.snapshot();
			w.viewer.gemSceneRefraction = true;
			const on = w.compare(before, await w.snapshot());
			w.viewer.gemSceneRefraction = false;
			w.boxNode.visible = true;
			w.boxNode.updateVersion();
			return {count: before.length, on};
		});
		expect(result.on.count).toBeGreaterThan(1000);
		expect(result.on.mad).toBeLessThan(0.05);
	});

	test("the settings don't store it and applying settings sets it back to false", async ({
		workerPage,
	}) => {
		const result = await workerPage.evaluate(async () => {
			const w = <any>window;
			const SDV = w.SDV;
			const settings = SDV.defaultSettings.default();
			w.viewer.gemSceneRefraction = true;
			// the API has set the define on the gem materials
			const gemCount = w.gemMaterials().length;
			const definedBefore = w
				.gemMaterials()
				.every((m: any) => "GEM_SCENE_REFRACTION" in m.defines);
			await w.viewer.applyViewportSettings(settings, {
				ar: false,
				camera: false,
				environment: false,
				general: true,
				light: false,
				postprocessing: false,
				scene: false,
			});
			const applied = w.viewer.gemSceneRefraction;
			const defined = w
				.gemMaterials()
				.some((m: any) => "GEM_SCENE_REFRACTION" in m.defines);
			const saved =
				"gemSceneRefraction" in w.viewer.getViewportSettings().material;
			return {gemCount, definedBefore, applied, defined, saved};
		});
		expect(result.applied).toBe(false);
		expect(result.defined).toBe(false);
		expect(result.gemCount).toBeGreaterThan(0);
		expect(result.definedBefore).toBe(true);
		expect(result.saved).toBe(false);
	});
});
