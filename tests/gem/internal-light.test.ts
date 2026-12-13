import {ConsoleMessage, Page, test as base, expect} from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import {installLegacyEngineValues} from "../legacyEngineValues";

/**
 * Inner light model of gems (SS-10705): the viewer setting `gemInternalLight`.
 * "legacy" (default) must leave the stones exactly as before, "lossy" must
 * change them. The stones are the generated pave asset of the instancing
 * tests, served via request interception.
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

			await page.evaluate(async () => {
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

				/** Loads the stones once, each with a plain gem material. */
				(<any>window).loadStones = async (uri: string) => {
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
				};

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

				/** Renders and keeps the pixels of the screenshot under `name`. */
				const images: {[name: string]: Uint8ClampedArray} = {};
				(<any>window).capture = async (name: string) => {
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
					images[name] = context.getImageData(
						0,
						0,
						canvas.width,
						canvas.height,
					).data;
				};

				/**
				 * Compares two captures on the pixels that are a stone in
				 * either: count, mean absolute difference and largest
				 * difference per channel, mean brightness of each.
				 */
				(<any>window).compare = (a: string, b: string) => {
					const x = images[a],
						y = images[b];
					let count = 0,
						sum = 0,
						max = 0,
						meanA = 0,
						meanB = 0;
					for (let i = 0; i < x.length; i += 4) {
						const sa = x[i] + x[i + 1] + x[i + 2];
						const sb = y[i] + y[i + 1] + y[i + 2];
						if (sa < 6 && sb < 6) continue;
						count++;
						meanA += sa / 3;
						meanB += sb / 3;
						for (let c = 0; c < 3; c++) {
							const d = Math.abs(x[i + c] - y[i + c]);
							sum += d;
							if (d > max) max = d;
						}
					}
					return {
						count,
						mad: count ? sum / (count * 3) : 0,
						max,
						meanA: count ? meanA / count : 0,
						meanB: count ? meanB / count : 0,
					};
				};
			});

			await use(page);
			await context.close();
		},
		{scope: "worker"},
	],
});

/** Collects page errors and shader compile errors of the page. */
const collectErrors = (page: Page) => {
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (message: ConsoleMessage) => {
		if (
			message.type() === "error" &&
			/shader|program/i.test(message.text())
		)
			errors.push(message.text());
	});
	return errors;
};

test.describe("gem inner light model", () => {
	test.describe.configure({mode: "serial"});

	for (const gemTracing of ["sphere", "facets"] as const)
		test(`"legacy" is the default and leaves the stones unchanged, "lossy" changes them (${gemTracing} tracing)`, async ({
			workerPage,
		}) => {
			const errors = collectErrors(workerPage);
			const result = await workerPage.evaluate(
				async ({uri, gemTracing}) => {
					const w = <any>window;
					if (w.gemMaterials().length === 0) await w.loadStones(uri);
					w.viewer.gemTracing = gemTracing;
					const defined = () =>
						w
							.gemMaterials()
							.map(
								(m: any) =>
									"GEM_LOSSY_INTERNAL_LIGHT" in m.defines,
							);

					const defaultValue = w.viewer.gemInternalLight;
					const definedByDefault = defined();
					await w.capture("default");
					// setting the default explicitly changes nothing
					w.viewer.gemInternalLight = "legacy";
					await w.capture("legacy");

					w.viewer.gemInternalLight = "lossy";
					const definedLossy = defined();
					await w.capture("lossy");

					// and back: the old stones again
					w.viewer.gemInternalLight = "legacy";
					const definedBack = defined();
					await w.capture("back");
					w.viewer.gemTracing = "sphere";

					return {
						count: w.gemMaterials().length,
						defaultValue,
						definedByDefault,
						definedLossy,
						definedBack,
						legacy: w.compare("default", "legacy"),
						lossy: w.compare("default", "lossy"),
						back: w.compare("default", "back"),
					};
				},
				{uri: STONES, gemTracing},
			);

			expect(result.count).toBeGreaterThan(0);
			expect(result.defaultValue).toBe("legacy");
			expect(result.definedByDefault.every((d) => !d)).toBe(true);
			expect(result.definedLossy.every((d) => d)).toBe(true);
			expect(result.definedBack.every((d) => !d)).toBe(true);

			// "legacy" set explicitly, and switching back, are bit-identical
			expect(result.legacy.count).toBeGreaterThan(1000);
			expect(result.legacy.max).toBe(0);
			expect(result.back.max).toBe(0);

			// "lossy" changes the stones clearly
			expect(result.lossy.mad).toBeGreaterThan(2);
			expect(result.lossy.max).toBeGreaterThan(40);

			expect(errors).toEqual([]);
		});
});
