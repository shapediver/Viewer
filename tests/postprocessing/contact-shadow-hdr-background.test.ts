import {expect, type Page, test} from "@playwright/test";
import * as fs from "fs";
import * as path from "path";

/**
 * With accumulationMode "hdr" the background is stored as the HDR colour that
 * the tone mapping turns back into the clear colour (SS-10656). The shadow
 * planes (contact shadow, ground plane shadow) were blended over that HDR
 * value, and ACES squeezed most of their darkening: on a light background the
 * contact shadow almost disappeared. The planes now darken the HDR background
 * so that the picture matches "display", where the tone mapping leaves the
 * background (and the shadow on it) untouched.
 *
 * The stored HDR value is capped at 1.0, which ACES shows as #e2e2e2. A
 * lighter clear colour (white) therefore showed as #e2e2e2 in "hdr"; the tone
 * mapping now lifts the background onto the clear colour.
 *
 * Without a session, so it runs against a local build as well.
 */

const ASSET_HOST = "https://shadow-hdr-background.viewertests.invalid";
const MODEL = `${ASSET_HOST}/baked-boxes.glb`;
const assetsDir = path.join(__dirname, "..", "instancing", "assets");

type Shadow = "contact" | "groundPlane";

/** Red channel of each pixel. */
type Shot = number[];

/**
 * Screenshots of the boxes with HDR post-processing and ACES: without the
 * shadow, and with it in "display" and in "hdr".
 */
const shots = async (page: Page, clearColor: string, shadow: Shadow) => {
	await page.route(`${ASSET_HOST}/**`, async (route) => {
		const assetPath = path.join(
			assetsDir,
			path.basename(new URL(route.request().url()).pathname),
		);
		await route.fulfill({
			status: 200,
			contentType: "model/gltf-binary",
			body: fs.readFileSync(assetPath),
		});
	});
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.goto("test-cdn/index.html");

	const result = await page.evaluate(
		async ({href, clearColor, shadow}) => {
			const SDV = (<any>window).SDV;
			const viewport = await SDV.createViewport({
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
				id: "myViewer",
				visibility: SDV.VISIBILITY_MODE.INSTANT,
			});
			const node = await SDV.DataEngine.instance.loadContent({
				format: "gltf",
				href,
			});
			SDV.sceneTree.addNode(node);
			SDV.sceneTree.root.updateVersion();
			viewport.update();
			await viewport.camera!.zoomTo(undefined, {duration: 0});

			viewport.clearColor = clearColor;
			viewport.clearAlpha = 1;
			if (shadow === "groundPlane") {
				viewport.createLightScene();
				viewport.lightScene!.addDirectionalLight({castShadow: true});
				viewport.groundPlaneShadowColor = "#202020a0";
			}
			viewport.postProcessing.hdr = true;
			// an effect turns the post-processing on; nothing here passes the
			// bloom threshold
			viewport.postProcessing.addEffect({
				type: SDV.POST_PROCESSING_EFFECT_TYPE.BLOOM,
				properties: {intensity: 0.2, luminanceThreshold: 2},
			});
			viewport.toneMapping = SDV.TONE_MAPPING.ACES_FILMIC;
			// one frame: both modes then differ only in the background
			viewport.accumulationFrames = 1;

			const shot = async () => {
				viewport.update();
				const image = new Image();
				image.src = await viewport.getSettledScreenshot();
				await image.decode();
				const canvas = document.createElement("canvas");
				canvas.width = image.width;
				canvas.height = image.height;
				const context = canvas.getContext("2d")!;
				context.drawImage(image, 0, 0);
				const data = context.getImageData(
					0,
					0,
					canvas.width,
					canvas.height,
				).data;
				const pixels: number[] = [];
				for (let i = 0; i < data.length; i += 4) pixels.push(data[i]);
				return pixels;
			};
			const setShadow = (visible: boolean) => {
				if (shadow === "contact")
					viewport.contactShadowVisibility = visible;
				else viewport.groundPlaneShadowVisibility = visible;
			};
			viewport.contactShadowVisibility = false;
			viewport.groundPlaneShadowVisibility = false;
			viewport.accumulationMode = "display";
			const none = await shot();
			setShadow(true);
			const display = await shot();
			viewport.accumulationMode = "hdr";
			const hdr = await shot();
			return {width: <number>viewport.canvas.width, none, display, hdr};
		},
		{href: MODEL, clearColor, shadow},
	);
	expect(errors).toEqual([]);
	return result as {width: number; none: Shot; display: Shot; hdr: Shot};
};

/**
 * Over the background pixels (the model and 2 pixels around it left out, its
 * edges differ between the modes): the largest darkening by the shadow in
 * "display", the mean darkening in both modes and the largest difference
 * between them.
 */
const compare = (
	{width, none, display, hdr}: Awaited<ReturnType<typeof shots>>,
	background: number,
) => {
	const height = none.length / width;
	const model = (x: number, y: number) =>
		Math.abs(none[y * width + x] - background) > 1;
	const nearModel = (x: number, y: number) => {
		for (let dy = -2; dy <= 2; dy++)
			for (let dx = -2; dx <= 2; dx++) {
				const nx = x + dx;
				const ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
				if (model(nx, ny)) return true;
			}
		return false;
	};
	let darkening = 0;
	let difference = 0;
	let displaySum = 0;
	let hdrSum = 0;
	let count = 0;
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			if (nearModel(x, y)) continue;
			const i = y * width + x;
			darkening = Math.max(darkening, background - display[i]);
			difference = Math.max(difference, Math.abs(display[i] - hdr[i]));
			// the pixels of the shadow in either mode
			if (display[i] < background - 2 || hdr[i] < background - 2) {
				displaySum += background - display[i];
				hdrSum += background - hdr[i];
				count++;
			}
		}
	return {
		// the top left pixel, which shows the background
		corner: [display[0], hdr[0]],
		darkening,
		difference,
		displayMean: displaySum / Math.max(count, 1),
		hdrMean: hdrSum / Math.max(count, 1),
	};
};

test.describe("Shadow planes over the HDR background", () => {
	test.use({viewport: {width: 400, height: 300}, deviceScaleFactor: 1});

	for (const shadow of ["contact", "groundPlane"] as const)
		for (const [clearColor, background] of [
			["#ffffff", 0xff],
			["#e2e2e2", 0xe2],
			["#808080", 0x80],
		] as const) {
			test(`${shadow} shadow is as dark in hdr as in display on ${clearColor}`, async ({
				page,
			}) => {
				const result = compare(
					await shots(page, clearColor, shadow),
					background,
				);
				// the background shows the clear colour in both modes
				expect(
					Math.abs(result.corner[0] - background),
					JSON.stringify(result),
				).toBeLessThanOrEqual(1);
				expect(
					Math.abs(result.corner[1] - result.corner[0]),
					JSON.stringify(result),
				).toBeLessThanOrEqual(1);
				// the shadow is there at all
				expect(
					result.darkening,
					JSON.stringify(result),
				).toBeGreaterThan(20);
				expect(
					Math.abs(result.hdrMean - result.displayMean),
					JSON.stringify(result),
				).toBeLessThanOrEqual(1);
				// the hard edges of the ground plane shadow differ by a few
				// pixels between two draws; the soft contact shadow does not
				if (shadow === "contact")
					expect(
						result.difference,
						JSON.stringify(result),
					).toBeLessThanOrEqual(3);
			});
		}
});
