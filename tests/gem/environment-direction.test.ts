import {Page, test as base, expect} from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import {installLegacyEngineValues} from "../legacyEngineValues";

/**
 * Gems look up the environment in world space (SS-10703), like metal does.
 * Both tests compare pixels inside the page; no baseline images.
 *
 * Turn test (mean luma difference of image A vs the rigidly turned image B,
 * 90 degrees around the scene's vertical axis, environment rotated by the
 * same angle as +90 degrees around y; 0 = identical):
 *   fixed build:  metal 0.00 / gem 0.00 (LDR and HDR), unrotated env: metal 60 / 23, gem 21 / 14
 *   development: metal 0.00, gem 26.6 (LDR) / 21.0 (HDR)
 * Same-direction test (luma correlation of a mirror gem sphere with its own
 * map and a mirror metal sphere, environment turned 1.2 rad about y):
 *   fixed build:  0.999 (LDR and HDR), brightness ratio 1.00
 *   development: -0.31 (LDR) / 0.27 (HDR)
 */

const ASSET_HOST = "https://gem-assets.viewertests.invalid";
const STONES = `${ASSET_HOST}/pave-stones.glb`;
const SPHERE = `${ASSET_HOST}/sphere.glb`;
const assetsDir = path.join(__dirname, "..", "instancing", "assets");

/** A smooth UV sphere of radius 0.5 as a GLB file, served as `sphere.glb`. */
const createSphereGlb = (): Buffer => {
	const rings = 48;
	const segments = 96;
	const positions: number[] = [];
	const indices: number[] = [];
	for (let i = 0; i <= rings; i++) {
		const v = (i / rings) * Math.PI;
		for (let j = 0; j <= segments; j++) {
			const u = (j / segments) * 2 * Math.PI;
			positions.push(
				0.5 * Math.sin(v) * Math.cos(u),
				0.5 * Math.sin(v) * Math.sin(u),
				0.5 * Math.cos(v),
			);
		}
	}
	for (let i = 0; i < rings; i++)
		for (let j = 0; j < segments; j++) {
			const a = i * (segments + 1) + j;
			const b = a + segments + 1;
			// counter-clockwise seen from outside: gems draw front faces only
			indices.push(a, b, a + 1, a + 1, b, b + 1);
		}
	const normals = positions.map((c) => c * 2);
	const bin = Buffer.concat([
		Buffer.from(new Float32Array(positions).buffer),
		Buffer.from(new Float32Array(normals).buffer),
		Buffer.from(new Uint32Array(indices).buffer),
	]);
	const count = positions.length / 3;
	const json = Buffer.from(
		JSON.stringify({
			asset: {version: "2.0"},
			scene: 0,
			scenes: [{nodes: [0]}],
			nodes: [{mesh: 0}],
			meshes: [
				{
					primitives: [
						{attributes: {POSITION: 0, NORMAL: 1}, indices: 2},
					],
				},
			],
			buffers: [{byteLength: bin.length}],
			bufferViews: [
				{buffer: 0, byteOffset: 0, byteLength: count * 12},
				{buffer: 0, byteOffset: count * 12, byteLength: count * 12},
				{
					buffer: 0,
					byteOffset: count * 24,
					byteLength: indices.length * 4,
				},
			],
			accessors: [
				{
					bufferView: 0,
					componentType: 5126,
					count,
					type: "VEC3",
					min: [-0.5, -0.5, -0.5],
					max: [0.5, 0.5, 0.5],
				},
				{bufferView: 1, componentType: 5126, count, type: "VEC3"},
				{
					bufferView: 2,
					componentType: 5125,
					count: indices.length,
					type: "SCALAR",
				},
			],
		}) + "   ",
	);
	const jsonChunk = json.subarray(0, json.length - (json.length % 4));
	const total = 12 + 8 + jsonChunk.length + 8 + bin.length;
	const header = Buffer.alloc(12);
	header.writeUInt32LE(0x46546c67, 0);
	header.writeUInt32LE(2, 4);
	header.writeUInt32LE(total, 8);
	const chunk = (type: number, data: Buffer) => {
		const h = Buffer.alloc(8);
		h.writeUInt32LE(data.length, 0);
		h.writeUInt32LE(type, 4);
		return Buffer.concat([h, data]);
	};
	return Buffer.concat([
		header,
		chunk(0x4e4f534a, jsonChunk),
		chunk(0x004e4942, bin),
	]);
};

const MAPS = [
	{kind: "LDR", name: "georgentor"},
	{kind: "HDR", name: "photo_studio"},
] as const;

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
				if (url.pathname.endsWith("sphere.glb")) {
					await route.fulfill({
						status: 200,
						contentType: "model/gltf-binary",
						body: createSphereGlb(),
					});
					return;
				}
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
				const GL = (<any>window).GL_MATRIX;

				const viewer = await SDV.createViewport({
					canvas: <HTMLCanvasElement>(
						document.getElementById("canvas")
					),
					id: "myViewer",
					branding: {backgroundColor: "#000000"},
				});
				(<any>window).__applyLegacyEngineValues(viewer);
				viewer.clearColor = "#000000";
				viewer.clearAlpha = 1;
				viewer.beautyRenderDelay = 100;
				viewer.beautyRenderBlendingDuration = 100;
				viewer.shadows = false;
				viewer.groundPlaneVisibility = false;
				viewer.gridVisibility = false;
				(<any>window).viewer = viewer;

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

				/** Sets the environment map and waits until it is loaded. */
				(<any>window).setMap = async (name: string) => {
					const loaded = new Promise<void>((resolve) => {
						const token = SDV.addListener(
							SDV.EVENTTYPE.TASK.TASK_END,
							(e: any) => {
								if (
									e.type ===
									SDV.TASK_TYPE.ENVIRONMENT_MAP_LOADING
								) {
									SDV.removeListener(token);
									resolve();
								}
							},
						);
					});
					viewer.environmentMapRotation = [0, 0, 0, 1];
					viewer.environmentMap = name;
					await loaded;
				};

				let node: any;
				/** Loads the stones once as a gem or as mirror-like metal. */
				(<any>window).loadScene = async (
					uri: string,
					kind: "gem" | "metal",
					gemProperties: any = {},
				) => {
					if (node) SDV.sceneTree.removeNode(node);
					node = await DataEngine.instance.loadContent({
						format: "gltf",
						href: uri,
					});
					const visit = (n: any) => {
						for (const d of n.data)
							if (d.primitive !== undefined)
								d.material =
									kind === "gem"
										? new SDV.MaterialGemData({
												refractionIndex: 2.42,
												...gemProperties,
											})
										: new SDV.MaterialStandardData({
												color: "#ffffff",
												metalness: 1,
												roughness: 0,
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

				/** Turns the camera and the stones rigidly around the world z axis through the origin. */
				(<any>window).spin = async (
					angle: number,
					position: number[],
					target: number[],
				) => {
					const old = node.getTransformation("spin");
					if (old) node.removeTransformation(old);
					const rotation = GL.mat4.fromZRotation(
						GL.mat4.create(),
						angle,
					);
					node.addTransformation({id: "spin", matrix: rotation});
					viewer.updateNodeTransformation(node);
					const turn = (v: number[]) =>
						GL.vec3.transformMat4(GL.vec3.create(), v, rotation);
					await viewer.camera!.set(turn(position), turn(target), {
						duration: 0,
					});
					await rendered();
				};

				(<any>window).cameraPose = () => ({
					position: Array.from(viewer.camera!.position),
					target: Array.from(viewer.camera!.target),
				});

				const lum = (p: number[], i: number) =>
					0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2];
				/** Mean absolute luma difference over the pixels that are lit in one of the images. */
				(<any>window).meanDiff = (a: number[], b: number[]) => {
					let sum = 0,
						n = 0;
					for (let i = 0; i < a.length; i += 4) {
						if (lum(a, i) < 1 && lum(b, i) < 1) continue;
						sum += Math.abs(lum(a, i) - lum(b, i));
						n++;
					}
					return {mean: sum / Math.max(n, 1), count: n};
				};
				/** Pearson correlation of the luma over the pixels that are lit in both images. */
				(<any>window).correlation = (a: number[], b: number[]) => {
					const xs: number[] = [],
						ys: number[] = [];
					for (let i = 0; i < a.length; i += 4) {
						if (lum(a, i) < 1 || lum(b, i) < 1) continue;
						xs.push(lum(a, i));
						ys.push(lum(b, i));
					}
					const n = xs.length;
					const mx = xs.reduce((s, v) => s + v, 0) / n;
					const my = ys.reduce((s, v) => s + v, 0) / n;
					let sxy = 0,
						sxx = 0,
						syy = 0;
					for (let i = 0; i < n; i++) {
						sxy += (xs[i] - mx) * (ys[i] - my);
						sxx += (xs[i] - mx) ** 2;
						syy += (ys[i] - my) ** 2;
					}
					return {
						r: sxy / Math.sqrt(sxx * syy),
						count: n,
						scale: my / mx,
					};
				};

				/** The canvas as RGBA bytes. */
				(<any>window).pixels = async () => {
					await rendered();
					const image = new Image();
					await new Promise((resolve, reject) => {
						image.onload = resolve;
						image.onerror = reject;
						image.src = viewer.getScreenshot();
					});
					const canvas = document.createElement("canvas");
					canvas.width = image.width;
					canvas.height = image.height;
					const context = canvas.getContext("2d")!;
					context.drawImage(image, 0, 0);
					return Array.from(
						context.getImageData(0, 0, canvas.width, canvas.height)
							.data,
					);
				};
			});

			await use(page);
			await context.close();
		},
		{scope: "worker"},
	],
});

/** A rotation around the y axis (up in three.js) as a quaternion. */
const yRotation = (angle: number) => [
	0,
	Math.sin(angle / 2),
	0,
	Math.cos(angle / 2),
];

test.describe("gem environment direction", () => {
	test.describe.configure({mode: "serial"});

	for (const map of MAPS) {
		test(`a turned scene looks the same, gem like metal (${map.kind})`, async ({
			workerPage,
		}) => {
			const pageErrors: string[] = [];
			workerPage.on("pageerror", (error) =>
				pageErrors.push(error.message),
			);
			const result = await workerPage.evaluate(
				async ({uri, map, angle}) => {
					const w = <any>window;
					const out: any = {};
					await w.setMap(map);
					for (const kind of ["metal", "gem"] as const) {
						await w.loadScene(uri, kind);
						const pose = w.cameraPose();
						await w.spin(0, pose.position, pose.target);
						const a = await w.pixels();
						// the environment turns with the scene around the vertical axis
						w.viewer.environmentMapRotation = [
							0,
							Math.sin(angle / 2),
							0,
							Math.cos(angle / 2),
						];
						await w.spin(angle, pose.position, pose.target);
						const b = await w.pixels();
						out[kind] = w.meanDiff(a, b);
						// without the matching rotation the images differ
						w.viewer.environmentMapRotation = [0, 0, 0, 1];
						await w.spin(angle, pose.position, pose.target);
						out[`${kind}Unrotated`] = w.meanDiff(
							a,
							await w.pixels(),
						);
					}
					return out;
				},
				{uri: STONES, map: map.name, angle: Math.PI / 2},
			);
			console.log("TURN", map.kind, JSON.stringify(result));
			// sanity check of the sign convention: the metal is unchanged by the turn ...
			expect(result.metal.count).toBeGreaterThan(5000);
			expect(result.metal.mean).toBeLessThan(1);
			// ... and without the environment rotation it is not
			expect(result.metalUnrotated.mean).toBeGreaterThan(10);
			// the gem sees the same environment from the turned camera
			expect(result.gem.count).toBeGreaterThan(5000);
			expect(result.gem.mean).toBeLessThan(1);
			expect(result.gemUnrotated.mean).toBeGreaterThan(5);
			expect(pageErrors).toEqual([]);
		});

		// The outer reflection of a gem (refractionIndex 1000 makes the stone
		// a mirror, tracingDepth 1 is the minimum) is compared with a mirror
		// metal sphere under the same turned environment map.
		test(`gem and metal reflect the same direction (${map.kind})`, async ({
			workerPage,
		}) => {
			const pageErrors: string[] = [];
			workerPage.on("pageerror", (error) =>
				pageErrors.push(error.message),
			);
			const result = await workerPage.evaluate(
				async ({uri, map, rotation}) => {
					const w = <any>window;
					await w.setMap(map);
					w.viewer.environmentMapRotation = rotation;
					w.viewer.gemLighting = "environment";
					await w.loadScene(uri, "metal");
					const metal = await w.pixels();
					await w.loadScene(uri, "gem", {
						refractionIndex: 1000,
						tracingDepth: 1,
						tracingOpacity: 1,
						envMap: map,
					});
					const gem = await w.pixels();
					w.viewer.gemLighting = "all";
					return w.correlation(gem, metal);
				},
				{uri: SPHERE, map: map.name, rotation: yRotation(1.2)},
			);
			console.log("SAME", map.kind, JSON.stringify(result));
			expect(result.count).toBeGreaterThan(20000);
			expect(result.r).toBeGreaterThan(0.9);
			expect(pageErrors).toEqual([]);
		});
	}
});
