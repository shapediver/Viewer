import {Page, test as base, expect} from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import {installLegacyEngineValues} from "../legacyEngineValues";

/**
 * How rays bend when they leave a gem (SS-10704): the viewport option
 * `gemExitRefraction`. "legacy" (default) keeps the stones exactly as before,
 * "physical" bends the leaving rays with the IOR. The stones are the generated
 * pave asset of the instancing tests, served via request interception.
 */

const ASSET_HOST = "https://gem-assets.viewertests.invalid";
const STONES = `${ASSET_HOST}/pave-stones.glb`;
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

			await page.evaluate(async (uri: string) => {
				const SDV = (<any>window).SDV;
				const DataEngine = SDV.DataEngine;

				const viewer = await SDV.createViewport({
					canvas: <HTMLCanvasElement>(
						document.getElementById("canvas")
					),
					id: "myViewer",
					branding: {backgroundColor: "#000000"},
				});
				(<any>window).__applyLegacyEngineValues(viewer);
				// black, so that every lit pixel is a stone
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
					SDV.addListener(SDV.EVENTTYPE.TASK.TASK_END, (e: any) => {
						if (e.type === SDV.TASK_TYPE.ENVIRONMENT_MAP_LOADING)
							resolve();
					});
				});

				const rendered = () =>
					new Promise<void>((resolve) => {
						const token = SDV.addListener(
							SDV.EVENTTYPE.RENDERING.BEAUTY_RENDERING_FINISHED,
							() => {
								SDV.removeListener(token);
								resolve();
							},
						);
						viewer.render();
					});
				(<any>window).rendered = rendered;

				const node = await DataEngine.instance.loadContent({
					format: "gltf",
					href: uri,
				});
				const visit = (n: any) => {
					for (const d of n.data)
						if (d.primitive !== undefined)
							d.material = new SDV.MaterialGemData({
								refractionIndex: 2.42,
							});
					n.children.forEach(visit);
				};
				visit(node);
				SDV.sceneTree.addNode(node);
				SDV.sceneTree.root.updateVersion();
				viewer.show = true;
				await rendered();
				await viewer.camera!.zoomTo(undefined, {duration: 0});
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
				 * Mean absolute difference per channel over the stone pixels
				 * (not black in either image), the share of those pixels that
				 * changed by more than 8 levels, and how many there are.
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
			}, STONES);

			await use(page);
			await context.close();
		},
		{scope: "worker"},
	],
});

test.describe("gem exit point search", () => {
	test.describe.configure({mode: "serial"});

	test("reference and exact change the stones, legacy is the default and stays unchanged", async ({
		workerPage,
	}) => {
		const pageErrors: string[] = [];
		workerPage.on("pageerror", (error) => pageErrors.push(error.message));
		const result = await workerPage.evaluate(async () => {
			const w = <any>window;
			await w.rendered();
			const defaultValue = w.viewer.gemExitPointSearch;
			const defines = () =>
				w
					.gemMaterials()
					.map((m: any) => [
						"GEM_EXIT_SEARCH_REFERENCE" in m.defines,
						"GEM_EXIT_SEARCH_EXACT" in m.defines,
					]);
			const definedByDefault = defines();
			const before = await w.snapshot();
			// setting the default again recompiles nothing and changes nothing
			w.viewer.gemExitPointSearch = "legacy";
			const legacyAgain = w.compare(before, await w.snapshot());

			w.viewer.gemExitPointSearch = "reference";
			const definedReference = defines();
			const reference = await w.snapshot();
			const referenceChanged = w.compare(before, reference);

			w.viewer.gemExitPointSearch = "exact";
			const definedExact = defines();
			const materialValues = w
				.gemMaterials()
				.map((m: any) => m.exitPointSearch);
			const exact = await w.snapshot();
			const exactChanged = w.compare(before, exact);

			w.viewer.gemExitPointSearch = "legacy";
			const definedBack = defines();
			const back = w.compare(before, await w.snapshot());
			return {
				defaultValue,
				definedByDefault,
				legacyAgain,
				definedReference,
				referenceChanged,
				definedExact,
				materialValues,
				exactChanged,
				definedBack,
				back,
			};
		});

		expect(result.defaultValue).toBe("legacy");
		expect(result.definedByDefault.length).toBeGreaterThan(0);
		expect(result.definedByDefault.every((d) => !d[0] && !d[1])).toBe(true);
		expect(result.legacyAgain.mad).toBe(0);

		// each value reaches every gem material and changes the stones
		expect(result.definedReference.every((d) => d[0] && !d[1])).toBe(true);
		expect(result.referenceChanged.count).toBeGreaterThan(1000);
		expect(result.referenceChanged.mad).toBeGreaterThan(0.5);
		expect(result.definedExact.every((d) => !d[0] && d[1])).toBe(true);
		expect(result.materialValues.every((v) => v === "exact")).toBe(true);
		expect(result.exactChanged.mad).toBeGreaterThan(0.1);

		// back to "legacy": the same image as before
		expect(result.definedBack.every((d) => !d[0] && !d[1])).toBe(true);
		expect(result.back.mad).toBe(0);
		expect(pageErrors).toEqual([]);
	});

	test("the settings don't store it and applying settings sets it back to legacy", async ({
		workerPage,
	}) => {
		const result = await workerPage.evaluate(async () => {
			const w = <any>window;
			const SDV = w.SDV;
			const settings = SDV.defaultSettings.default();
			w.viewer.gemExitPointSearch = "reference";
			// the API has set the define on the gem materials
			const gemCount = w.gemMaterials().length;
			const definedBefore = w
				.gemMaterials()
				.every((m: any) => "GEM_EXIT_SEARCH_REFERENCE" in m.defines);
			await w.viewer.applyViewportSettings(settings, {
				ar: false,
				camera: false,
				environment: false,
				general: true,
				light: false,
				postprocessing: false,
				scene: false,
			});
			const applied = w.viewer.gemExitPointSearch;
			const defined = w
				.gemMaterials()
				.some((m: any) => "GEM_EXIT_SEARCH_REFERENCE" in m.defines);
			const saved =
				"gemExitPointSearch" in w.viewer.getViewportSettings().material;
			return {gemCount, definedBefore, applied, defined, saved};
		});
		expect(result.applied).toBe("legacy");
		expect(result.defined).toBe(false);
		expect(result.gemCount).toBeGreaterThan(0);
		expect(result.definedBefore).toBe(true);
		expect(result.saved).toBe(false);
	});
});
