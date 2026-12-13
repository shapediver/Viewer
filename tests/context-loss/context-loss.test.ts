import {ConsoleMessage, Page, test as base, expect} from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import {installLegacyEngineValues} from "../legacyEngineValues";

/**
 * Recovery from a lost WebGL context (SS-10504). The scene holds what the
 * viewer renders only once: gem normal maps (stones with a gem material), a
 * prefiltered `.hdr` environment map (a metal stone), the shadow map and the
 * contact shadow. After `WEBGL_lose_context` loses and restores the context,
 * the image must be the one from before the loss. The stones are the
 * generated pave asset of the instancing tests, served via request
 * interception.
 */

const ASSET_HOST = "https://context-loss-assets.viewertests.invalid";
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
				viewer.beautyRenderDelay = 100;
				viewer.beautyRenderBlendingDuration = 100;
				viewer.shadows = true;
				viewer.groundPlaneVisibility = true;
				viewer.groundPlaneShadowVisibility = true;
				viewer.contactShadowVisibility = true;
				viewer.gridVisibility = false;
				viewer.environmentMap = SDV.ENVIRONMENT_MAP.NEUTRAL;
				(<any>window).viewer = viewer;

				await new Promise<void>((resolve) => {
					SDV.addListener(SDV.EVENTTYPE.TASK.TASK_END, (e: any) => {
						if (e.type === SDV.TASK_TYPE.ENVIRONMENT_MAP_LOADING)
							resolve();
					});
				});

				/** Resolves on the next BEAUTY_RENDERING_FINISHED. */
				const finished = () =>
					new Promise<void>((resolve) => {
						const token = SDV.addListener(
							SDV.EVENTTYPE.RENDERING.BEAUTY_RENDERING_FINISHED,
							() => {
								SDV.removeListener(token);
								resolve();
							},
						);
					});
				(<any>window).finished = finished;
				const rendered = () => {
					const p = finished();
					viewer.render();
					return p;
				};

				// gem stones, and one metal stone that reflects the
				// prefiltered environment map
				const node = await DataEngine.instance.loadContent({
					format: "gltf",
					href: uri,
				});
				const visit = (n: any) => {
					for (const d of n.data)
						if (d.primitive !== undefined)
							d.material =
								n.name === "other_stone_node"
									? new SDV.MaterialStandardData({
											color: "#ffd27f",
											metalness: 1,
											roughness: 0.25,
										})
									: new SDV.MaterialGemData({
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
				 * Compares two captures: the share of pixels that differ by
				 * more than 2 levels in a channel, the mean absolute
				 * difference and the largest one, the mean brightness of each.
				 */
				(<any>window).compare = (a: string, b: string) => {
					const x = images[a],
						y = images[b];
					let changed = 0,
						sum = 0,
						max = 0,
						meanA = 0,
						meanB = 0;
					const pixels = x.length / 4;
					for (let i = 0; i < x.length; i += 4) {
						let pixelMax = 0;
						for (let c = 0; c < 3; c++) {
							const d = Math.abs(x[i + c] - y[i + c]);
							sum += d;
							if (d > pixelMax) pixelMax = d;
						}
						if (pixelMax > 2) changed++;
						if (pixelMax > max) max = pixelMax;
						meanA += (x[i] + x[i + 1] + x[i + 2]) / 3;
						meanB += (y[i] + y[i + 1] + y[i + 2]) / 3;
					}
					return {
						changed: changed / pixels,
						mad: sum / (pixels * 3),
						max,
						meanA: meanA / pixels,
						meanB: meanB / pixels,
					};
				};

				/**
				 * Loses the WebGL context, calls `whileLost` and restores it.
				 * Resolves once the viewer drew the restored scene.
				 */
				(<any>window).loseAndRestore = async (
					whileLost: () => void,
				) => {
					const canvas = <HTMLCanvasElement>(
						document.getElementById("canvas")
					);
					const gl = viewer.threeJsCoreObjects.renderer.getContext();
					const extension = gl.getExtension("WEBGL_lose_context");
					if (!extension)
						throw new Error("WEBGL_lose_context missing");
					const event = (type: string) =>
						new Promise<void>((resolve) =>
							canvas.addEventListener(type, () => resolve(), {
								once: true,
							}),
						);
					const lost = event("webglcontextlost");
					extension.loseContext();
					await lost;
					const wasLost = gl.isContextLost();
					whileLost();
					// let the frames and countdowns of the calls above run
					await new Promise((resolve) => setTimeout(resolve, 500));
					const restored = event("webglcontextrestored");
					// the viewer draws the scene again by itself
					let drawnByItself = false;
					const drawn = finished().then(() => {
						drawnByItself = true;
					});
					extension.restoreContext();
					await restored;
					// bounded, so that a viewer that does not draw by itself
					// fails on the assertions instead of a timeout. Every
					// program is compiled again first: slow on SwiftShader.
					await Promise.race([
						drawn,
						new Promise((resolve) => setTimeout(resolve, 90000)),
					]);
					return {
						wasLost,
						isLost: gl.isContextLost(),
						drawnByItself,
					};
				};
			}, STONES);

			await use(page);
			await context.close();
		},
		{scope: "worker"},
	],
});

/** Collects page errors and console errors of the page. */
const collectErrors = (page: Page) => {
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (message: ConsoleMessage) => {
		if (message.type() === "error") errors.push(message.text());
	});
	return errors;
};

test.describe("WebGL context loss", () => {
	// the programs of the whole scene compile again after the restore
	test.describe.configure({mode: "serial", timeout: 300_000});

	test("the scene looks as before after the context is lost and restored", async ({
		workerPage,
	}) => {
		const errors = collectErrors(workerPage);
		const result = await workerPage.evaluate(async () => {
			const w = <any>window;
			await w.capture("before");
			await w.capture("again");
			const context = await w.loseAndRestore(() => {});
			await w.capture("after");
			return {
				context,
				noise: w.compare("before", "again"),
				restored: w.compare("before", "after"),
			};
		});

		test.info().annotations.push({
			type: "images",
			description: JSON.stringify(result),
		});
		expect(result.context.wasLost).toBe(true);
		expect(result.context.isLost).toBe(false);
		// the scene is drawn: not a black canvas
		expect(result.noise.meanA).toBeGreaterThan(10);
		// within the run-to-run difference of two renders without a loss
		expect(result.restored.changed).toBeLessThanOrEqual(
			result.noise.changed + 0.001,
		);
		expect(result.restored.mad).toBeLessThanOrEqual(result.noise.mad + 0.1);
		// drawn without an interaction
		expect(result.context.drawnByItself).toBe(true);
		expect(errors).toEqual([]);
	});

	test("calls while the context is lost throw nothing, and the scene recovers", async ({
		workerPage,
	}) => {
		const errors = collectErrors(workerPage);
		const result = await workerPage.evaluate(async () => {
			const w = <any>window;
			const SDV = w.SDV;
			const viewer = w.viewer;
			await w.capture("before");
			const thrown: string[] = [];
			const context = await w.loseAndRestore(() => {
				try {
					viewer.render();
					viewer.getScreenshot();
					// a scene update and a setting change wait for the context
					SDV.sceneTree.root.updateVersion();
					const opacity = viewer.contactShadowOpacity;
					viewer.contactShadowOpacity = opacity / 2;
					viewer.contactShadowOpacity = opacity;
				} catch (e) {
					thrown.push(String(e));
				}
			});
			await w.capture("after");
			return {
				context,
				thrown,
				restored: w.compare("before", "after"),
			};
		});

		test.info().annotations.push({
			type: "images",
			description: JSON.stringify(result),
		});
		expect(result.context.isLost).toBe(false);
		expect(result.thrown).toEqual([]);
		expect(result.restored.mad).toBeLessThan(0.5);
		expect(result.context.drawnByItself).toBe(true);
		expect(errors).toEqual([]);
	});
});
