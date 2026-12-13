import {Browser, ConsoleMessage, Page, test as base} from "@playwright/test";
import {Buffer} from "buffer";
import {installLegacyEngineValues} from "../legacyEngineValues";

/**
 * Shared scene of the rendering-option regression tests (SS-10503): one
 * brilliant-cut gem sitting in a polished metal ring, lit by a small generated
 * studio `.hdr`. Both files are generated here and served via request
 * interception, so the tests need no session, no model online and no
 * committed binaries.
 *
 * The tests compare pixels inside one page (no baseline images): the default
 * of an option, set explicitly, must leave the image bit-identical, the new
 * value must change it clearly, and switching back must restore it exactly.
 */

export const ASSET_HOST = "https://rendering-options.viewertests.invalid";
export const SCENE_URL = `${ASSET_HOST}/gem-on-metal.glb`;
export const STUDIO_HDR_URL = `${ASSET_HOST}/studio.hdr`;

// #region generated assets

type Geometry = {positions: number[]; normals: number[]; indices: number[]};

/**
 * Round brilliant with flat facets, table up (+y in glTF), centred at the
 * girdle. Every facet has its own vertices, so the normals are per facet.
 */
const createBrilliant = (radius: number): Geometry => {
	const sides = 16;
	const ring = (r: number, y: number, offset: number) =>
		Array.from({length: sides}, (_, i) => {
			const a = ((i + offset) / sides) * Math.PI * 2;
			return [Math.cos(a) * r, y, Math.sin(a) * r];
		});
	const girdle = ring(radius, 0, 0);
	const crown = ring(radius * 0.8, radius * 0.18, 0.5);
	const table = ring(radius * 0.55, radius * 0.32, 0);
	const culet = [0, -radius * 0.86, 0];
	const triangles: number[][][] = [];
	for (let i = 0; i < sides; i++) {
		const j = (i + 1) % sides;
		// crown: girdle to the crown ring (kites split in triangles), crown to table
		triangles.push([girdle[i], girdle[j], crown[i]]);
		triangles.push([crown[i], girdle[j], crown[j]]);
		triangles.push([crown[i], crown[j], table[j]]);
		triangles.push([crown[i], table[j], table[i]]);
		// pavilion
		triangles.push([girdle[j], girdle[i], culet]);
		// table
		if (i > 0 && i < sides - 1)
			triangles.push([table[0], table[i + 1], table[i]]);
	}
	const positions: number[] = [];
	const normals: number[] = [];
	const indices: number[] = [];
	for (const [a, b, c] of triangles) {
		const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
		const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
		let n = [
			u[1] * v[2] - u[2] * v[1],
			u[2] * v[0] - u[0] * v[2],
			u[0] * v[1] - u[1] * v[0],
		];
		const l = Math.hypot(n[0], n[1], n[2]);
		n = n.map((x) => x / l);
		// wind every facet to face outwards (the gem is convex around the
		// point half way between girdle and culet)
		const centre = [0, -radius * 0.3, 0];
		const outward =
			n[0] * (a[0] - centre[0]) +
				n[1] * (a[1] - centre[1]) +
				n[2] * (a[2] - centre[2]) >
			0;
		const corners = outward ? [a, b, c] : [a, c, b];
		if (!outward) n = n.map((x) => -x);
		const o = positions.length / 3;
		for (const p of corners) {
			positions.push(p[0], p[1], p[2]);
			normals.push(n[0], n[1], n[2]);
		}
		indices.push(o, o + 1, o + 2);
	}
	return {positions, normals, indices};
};

/** A smooth torus around the y axis (a ring band), centred at `y`. */
const createTorus = (
	major: number,
	minor: number,
	y: number,
	segments = 96,
	sides = 32,
): Geometry => {
	const positions: number[] = [];
	const normals: number[] = [];
	const indices: number[] = [];
	for (let i = 0; i <= segments; i++) {
		const u = (i / segments) * Math.PI * 2;
		for (let j = 0; j <= sides; j++) {
			const v = (j / sides) * Math.PI * 2;
			const n = [
				Math.cos(v) * Math.cos(u),
				Math.sin(v),
				Math.cos(v) * Math.sin(u),
			];
			positions.push(
				(major + minor * Math.cos(v)) * Math.cos(u),
				y + minor * Math.sin(v),
				(major + minor * Math.cos(v)) * Math.sin(u),
			);
			normals.push(n[0], n[1], n[2]);
		}
	}
	for (let i = 0; i < segments; i++)
		for (let j = 0; j < sides; j++) {
			const a = i * (sides + 1) + j;
			const b = a + sides + 1;
			indices.push(a, a + 1, b, a + 1, b + 1, b);
		}
	return {positions, normals, indices};
};

/** A .glb with the nodes "gem" and "metal", each with one primitive. */
export const createGemOnMetalGlb = (): Buffer => {
	const parts: {name: string; geometry: Geometry}[] = [
		{name: "gem", geometry: createBrilliant(0.35)},
		{name: "metal", geometry: createTorus(0.42, 0.09, -0.06)},
	];
	const chunks: Buffer[] = [];
	let offset = 0;
	const bufferViews: object[] = [];
	const accessors: object[] = [];
	const addView = (data: Buffer) => {
		bufferViews.push({
			buffer: 0,
			byteOffset: offset,
			byteLength: data.length,
		});
		chunks.push(data);
		offset += data.length;
		return bufferViews.length - 1;
	};
	const meshes = parts.map(({geometry}) => {
		const count = geometry.positions.length / 3;
		const min = [Infinity, Infinity, Infinity];
		const max = [-Infinity, -Infinity, -Infinity];
		for (let i = 0; i < geometry.positions.length; i++) {
			min[i % 3] = Math.min(min[i % 3], geometry.positions[i]);
			max[i % 3] = Math.max(max[i % 3], geometry.positions[i]);
		}
		accessors.push({
			bufferView: addView(
				Buffer.from(new Float32Array(geometry.positions).buffer),
			),
			componentType: 5126,
			count,
			type: "VEC3",
			min,
			max,
		});
		accessors.push({
			bufferView: addView(
				Buffer.from(new Float32Array(geometry.normals).buffer),
			),
			componentType: 5126,
			count,
			type: "VEC3",
		});
		accessors.push({
			bufferView: addView(
				Buffer.from(new Uint32Array(geometry.indices).buffer),
			),
			componentType: 5125,
			count: geometry.indices.length,
			type: "SCALAR",
		});
		const first = accessors.length - 3;
		return {
			primitives: [
				{
					attributes: {POSITION: first, NORMAL: first + 1},
					indices: first + 2,
				},
			],
		};
	});
	const bin = Buffer.concat(chunks);
	let json = Buffer.from(
		JSON.stringify({
			asset: {version: "2.0", generator: "SS-10503 rendering options"},
			scene: 0,
			scenes: [{nodes: parts.map((_, i) => i)}],
			nodes: parts.map(({name}, i) => ({name, mesh: i})),
			meshes,
			buffers: [{byteLength: bin.length}],
			bufferViews,
			accessors,
		}),
	);
	json = Buffer.concat([
		json,
		Buffer.alloc((4 - (json.length % 4)) % 4, 0x20),
	]);
	const chunk = (type: number, data: Buffer) => {
		const header = Buffer.alloc(8);
		header.writeUInt32LE(data.length, 0);
		header.writeUInt32LE(type, 4);
		return Buffer.concat([header, data]);
	};
	const header = Buffer.alloc(12);
	header.writeUInt32LE(0x46546c67, 0);
	header.writeUInt32LE(2, 4);
	header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
	return Buffer.concat([
		header,
		chunk(0x4e4f534a, json),
		chunk(0x004e4942, bin),
	]);
};

/**
 * A small equirectangular studio map as a flat (not run-length encoded)
 * Radiance .hdr: a blue-grey sky, a dark floor, a white softbox of 20 times
 * white and a smaller orange one of 6 times white on another side. The map is
 * not symmetric, so its orientation shows, and its softboxes are far above
 * white, so HDR buffers, bloom thresholds and clamps show.
 */
export const createStudioHdr = (): Buffer => {
	const width = 128;
	const height = 64;
	const header = Buffer.from(
		`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`,
		"ascii",
	);
	const pixels = Buffer.alloc(width * height * 4);
	const rgbe = (r: number, g: number, b: number) => {
		const m = Math.max(r, g, b);
		if (m < 1e-32) return [0, 0, 0, 0];
		const e = Math.floor(Math.log2(m)) + 1;
		const scale = 256 / 2 ** e;
		return [
			Math.min(255, Math.floor(r * scale)),
			Math.min(255, Math.floor(g * scale)),
			Math.min(255, Math.floor(b * scale)),
			e + 128,
		];
	};
	for (let y = 0; y < height; y++) {
		// elevation from +90 (top row) to -90 degrees
		const elevation = 90 - ((y + 0.5) / height) * 180;
		for (let x = 0; x < width; x++) {
			const azimuth = ((x + 0.5) / width) * 360;
			let color =
				elevation > 0
					? [
							0.25 + elevation / 300,
							0.3 + elevation / 280,
							0.4 + elevation / 250,
						]
					: [0.08, 0.06, 0.05];
			if (
				azimuth > 70 &&
				azimuth < 110 &&
				elevation > 15 &&
				elevation < 55
			)
				color = [20, 20, 20];
			else if (
				azimuth > 220 &&
				azimuth < 240 &&
				elevation > 5 &&
				elevation < 30
			)
				color = [6, 3.5, 1.5];
			pixels.set(rgbe(color[0], color[1], color[2]), (y * width + x) * 4);
		}
	}
	return Buffer.concat([header, pixels]);
};

// #endregion

// #region page setup

/** Hides the float colour-buffer extensions of WebGL, as on devices without them. */
const hideFloatColorBufferExtensions = () => {
	const hidden = ["EXT_color_buffer_float", "EXT_color_buffer_half_float"];
	for (const context of [WebGLRenderingContext, WebGL2RenderingContext]) {
		const getExtension = context.prototype.getExtension;
		context.prototype.getExtension = function (name: string) {
			return hidden.includes(name) ? null : getExtension.call(this, name);
		} as any;
		const getSupported = context.prototype.getSupportedExtensions;
		context.prototype.getSupportedExtensions = function () {
			return (getSupported.call(this) || []).filter(
				(name: string) => !hidden.includes(name),
			);
		};
	}
};

/**
 * `metalRoughness`: roughness of the metal ring (default 0.2). A smooth ring
 * reflects itself sharply, which keeps screen space reflections from settling.
 */
type SceneOptions = {hideFloatColorBuffers?: boolean; metalRoughness?: number};

/**
 * Opens a page with the viewer, the generated studio map and the gem in the
 * metal ring. The page gets helpers on `window`, see below.
 */
export const openScenePage = async (
	browser: Browser,
	options: SceneOptions = {},
): Promise<Page> => {
	const context = await browser.newContext({
		viewport: {width: 640, height: 480},
		deviceScaleFactor: 1,
	});
	const page = await context.newPage();
	try {
		await setUpScene(page, options);
	} catch (error) {
		await context.close();
		throw error;
	}
	return page;
};

/** Routes the generated assets, loads the viewer and the scene. */
const setUpScene = async (page: Page, options: SceneOptions) => {
	if (options.hideFloatColorBuffers)
		await page.addInitScript(hideFloatColorBufferExtensions);

	await page.route(`${ASSET_HOST}/**`, async (route) => {
		const url = route.request().url();
		if (url === SCENE_URL)
			await route.fulfill({
				status: 200,
				contentType: "model/gltf-binary",
				body: createGemOnMetalGlb(),
			});
		else if (url === STUDIO_HDR_URL)
			await route.fulfill({
				status: 200,
				contentType: "image/vnd.radiance",
				headers: {"Access-Control-Allow-Origin": "*"},
				body: createStudioHdr(),
			});
		else await route.fulfill({status: 404});
	});

	await page.goto("test-cdn/index.html");
	await installLegacyEngineValues(page);

	await page.evaluate(
		async ({sceneUrl, hdrUrl, metalRoughness}) => {
			const w = <any>window;
			const SDV = w.SDV;
			const viewer = await SDV.createViewport({
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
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
			w.viewer = viewer;

			/** Renders once and waits until the beauty rendering has finished. */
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
			w.rendered = rendered;

			/** Runs `change` and waits until the environment map has loaded again. */
			w.reloadingEnvironment = async (change: () => void) => {
				const loaded = new Promise<void>((resolve) => {
					const token = SDV.addListener(
						SDV.EVENTTYPE.TASK.TASK_END,
						(e: any) => {
							if (
								e.type === SDV.TASK_TYPE.ENVIRONMENT_MAP_LOADING
							) {
								SDV.removeListener(token);
								resolve();
							}
						},
					);
				});
				change();
				await loaded;
				// a hidden viewport (before the scene is shown) does not render
				if (viewer.show) await rendered();
			};
			await w.reloadingEnvironment(() => {
				viewer.environmentMap = hdrUrl;
			});

			const node = await SDV.DataEngine.instance.loadContent({
				format: "gltf",
				href: sceneUrl,
			});
			const parts: {[name: string]: any} = {};
			const visit = (n: any, part?: string) => {
				if (n.name === "gem" || n.name === "metal") {
					part = n.name;
					parts[n.name] = n;
				}
				for (const d of n.data)
					if (d.primitive !== undefined)
						d.material =
							part === "gem"
								? new SDV.MaterialGemData({
										color: "#ffffff",
										refractionIndex: 2.42,
										dispersion: 0.044,
									})
								: new SDV.MaterialStandardData({
										color: "#ffc75a",
										metalness: 1,
										roughness: metalRoughness,
									});
				n.children.forEach((c: any) => visit(c, part));
			};
			visit(node);
			SDV.sceneTree.addNode(node);
			SDV.sceneTree.root.updateVersion();
			viewer.show = true;
			await rendered();
			await viewer.camera!.zoomTo(undefined, {duration: 0});
			await rendered();

			/** Shows both parts, or only the gem or only the metal. */
			w.show = async (which: "all" | "gem" | "metal") => {
				parts.gem.visible = which !== "metal";
				parts.metal.visible = which !== "gem";
				SDV.sceneTree.root.updateVersion();
				await rendered();
			};

			const images: {[name: string]: Uint8ClampedArray} = {};
			/** Renders and keeps the pixels of the screenshot under `name`. */
			w.capture = async (name: string) => {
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
				images[name] = context.getImageData(
					0,
					0,
					canvas.width,
					canvas.height,
				).data;
			};

			const masks: {[name: string]: Uint8Array} = {};
			/**
			 * Keeps the pixels of capture `image` that differ from the colour
			 * `background` (0 to 255 per channel) as the mask `name`.
			 */
			w.mask = (name: string, image: string, background = [0, 0, 0]) => {
				const x = images[image];
				const mask = new Uint8Array(x.length / 4);
				for (let i = 0; i < mask.length; i++)
					mask[i] =
						Math.abs(x[i * 4] - background[0]) +
							Math.abs(x[i * 4 + 1] - background[1]) +
							Math.abs(x[i * 4 + 2] - background[2]) >
						3
							? 1
							: 0;
				masks[name] = mask;
			};

			/** Keeps the pixels that are not in mask `source` as the mask `name`. */
			w.invertMask = (name: string, source: string) => {
				masks[name] = masks[source].map((v) => 1 - v);
			};

			/**
			 * Compares two captures on the pixels of `mask` (all pixels without
			 * one): pixel count, pixels that differ by more than 2 levels in a
			 * channel, mean absolute and largest difference per channel, mean
			 * brightness, brightest channel value and count of white pixels of each.
			 */
			w.compare = (a: string, b: string, mask?: string) => {
				const x = images[a],
					y = images[b],
					m = mask ? masks[mask] : undefined;
				let count = 0,
					sum = 0,
					max = 0,
					meanA = 0,
					meanB = 0,
					whiteA = 0,
					whiteB = 0,
					changed = 0,
					peakA = 0,
					peakB = 0;
				for (let p = 0; p < x.length / 4; p++) {
					if (m && !m[p]) continue;
					const i = p * 4;
					count++;
					meanA += (x[i] + x[i + 1] + x[i + 2]) / 3;
					meanB += (y[i] + y[i + 1] + y[i + 2]) / 3;
					if (x[i] >= 254 && x[i + 1] >= 254 && x[i + 2] >= 254)
						whiteA++;
					if (y[i] >= 254 && y[i + 1] >= 254 && y[i + 2] >= 254)
						whiteB++;
					peakA = Math.max(peakA, x[i], x[i + 1], x[i + 2]);
					peakB = Math.max(peakB, y[i], y[i + 1], y[i + 2]);
					let pixelMax = 0;
					for (let c = 0; c < 3; c++) {
						const d = Math.abs(x[i + c] - y[i + c]);
						sum += d;
						if (d > pixelMax) pixelMax = d;
					}
					if (pixelMax > max) max = pixelMax;
					if (pixelMax > 2) changed++;
				}
				return {
					count,
					changed,
					mad: count ? sum / (count * 3) : 0,
					max,
					meanA: count ? meanA / count : 0,
					meanB: count ? meanB / count : 0,
					whiteA,
					whiteB,
					peakA,
					peakB,
				};
			};
		},
		{
			sceneUrl: SCENE_URL,
			hdrUrl: STUDIO_HDR_URL,
			metalRoughness: options.metalRoughness ?? 0.2,
		},
	);
};

/** A test whose worker shares one scene page, as the gem tests do. */
export const test = base.extend<Record<string, never>, {scenePage: Page}>({
	scenePage: [
		async ({browser}, use) => {
			const page = await openScenePage(browser);
			await use(page);
			await page.context().close();
		},
		{scope: "worker"},
	],
});

/** Collects page errors, WebGL errors and shader compile errors of the page. */
export const collectErrors = (page: Page) => {
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (message: ConsoleMessage) => {
		if (
			(message.type() === "error" &&
				/shader|program/i.test(message.text())) ||
			/GL_INVALID|WebGL: INVALID/.test(message.text())
		)
			errors.push(message.text());
	});
	return errors;
};

/** The result of the page's `compare` helper. */
export type Comparison = {
	count: number;
	changed: number;
	mad: number;
	max: number;
	meanA: number;
	meanB: number;
	whiteA: number;
	whiteB: number;
	peakA: number;
	peakB: number;
};

// #endregion
