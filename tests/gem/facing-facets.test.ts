import {ConsoleMessage, Page, test as base, expect} from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import {installLegacyEngineValues} from "../legacyEngineValues";

/**
 * Light inside a gem at a bounce without a leaving ray (SS-10729). With
 * `gemExitRefraction` "physical" and `gemInternalLight` "lossy" such a bounce
 * is a total internal reflection: its light is carried on. Before, the light
 * was lost where the exit search returned a facet normal that faces the ray,
 * and whole facets were dark. The default options are not touched. The stones
 * are the generated pave asset of the instancing tests, served via request
 * interception.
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
				viewer.groundPlaneVisibility = false;
				viewer.gridVisibility = false;
				// The same white light from every direction: a stone pixel is
				// then as bright as the share of the light the shader keeps,
				// and a facet that lost its light is dark.
				const face = document.createElement("canvas");
				face.width = face.height = 16;
				const faceContext = face.getContext("2d")!;
				faceContext.fillStyle = "#ffffff";
				faceContext.fillRect(0, 0, 16, 16);
				viewer.environmentMap = new Array(6).fill(
					face.toDataURL("image/png"),
				);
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

				const position = viewer.camera!.position;
				const target = viewer.camera!.target;
				const distance = Math.hypot(
					position[0] - target[0],
					position[1] - target[1],
					position[2] - target[2],
				);
				/**
				 * Moves the camera to `degrees` above the plane the stones lie
				 * in (the scene is z-up), closer than the zoomed distance.
				 */
				(<any>window).lookFrom = async (degrees: number) => {
					const angle = (degrees * Math.PI) / 180;
					await viewer.camera!.set(
						[
							target[0] + 0.6 * distance * Math.cos(angle),
							target[1] - 0.3 * distance * Math.cos(angle),
							target[2] + 0.6 * distance * Math.sin(angle),
						],
						target,
						{duration: 0},
					);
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

				/** The largest difference of two images in any channel. */
				(<any>window).maxDifference = (
					a: Uint8ClampedArray,
					b: Uint8ClampedArray,
				) => {
					let max = 0;
					for (let i = 0; i < a.length; i++)
						max = Math.max(max, Math.abs(a[i] - b[i]));
					return max;
				};

				/**
				 * Share of the stone pixels of `image` that are dark: brightest
				 * channel below 120 levels, less than half of the light around
				 * the stones. Stone pixels are the lit pixels of `mask`, an
				 * image of the same stones with the default options.
				 */
				(<any>window).darkShare = (
					image: Uint8ClampedArray,
					mask: Uint8ClampedArray,
				) => {
					let count = 0,
						dark = 0;
					for (let i = 0; i < image.length; i += 4) {
						if (mask[i] + mask[i + 1] + mask[i + 2] < 6) continue;
						count++;
						if (
							Math.max(image[i], image[i + 1], image[i + 2]) < 120
						)
							dark++;
					}
					return {count, share: count ? dark / count : 0};
				};
			}, STONES);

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

// Share of dark stone pixels with "physical" and "lossy", measured on this
// scene: 12.6 % (low angle) and 48.3 % (top) before SS-10729, 5.9 % and 6.6 %
// since. The limits sit between the two.
const SHOTS = [
	{name: "low-angle", degrees: 20, limit: 0.09},
	{name: "top", degrees: 90, limit: 0.2},
];

test.describe("gem light at a bounce without a leaving ray", () => {
	test.describe.configure({mode: "serial"});

	for (const shot of SHOTS)
		test(`"physical" with "lossy" keeps the light, the defaults stay unchanged (${shot.name} shot)`, async ({
			workerPage,
		}) => {
			const errors = collectErrors(workerPage);
			const result = await workerPage.evaluate(
				async (degrees: number) => {
					const w = <any>window;
					await w.lookFrom(degrees);
					const defaults = await w.snapshot();

					w.viewer.gemExitRefraction = "physical";
					w.viewer.gemInternalLight = "lossy";
					const defined = w
						.gemMaterials()
						.map(
							(m: any) =>
								"GEM_PHYSICAL_EXIT" in m.defines &&
								"GEM_LOSSY_INTERNAL_LIGHT" in m.defines,
						);
					const lossy = await w.snapshot();

					// back to the defaults: the same image as before
					w.viewer.gemExitRefraction = "legacy";
					w.viewer.gemInternalLight = "legacy";
					const back = await w.snapshot();

					return {
						defined,
						dark: w.darkShare(lossy, defaults),
						back: w.maxDifference(defaults, back),
					};
				},
				shot.degrees,
			);

			expect(result.defined.length).toBeGreaterThan(0);
			expect(result.defined.every((d) => d)).toBe(true);
			expect(result.dark.count).toBeGreaterThan(10000);
			expect(result.dark.share).toBeLessThan(shot.limit);
			expect(result.back).toBe(0);
			expect(errors).toEqual([]);
		});
});
