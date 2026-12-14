import {expect, type Page} from "@playwright/test";
import {open, test} from "./harness";

/** Creates a viewport with one box and draws a frame. */
const createViewport = (page: Page) =>
	page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});
		perf.addBoxes(
			1,
			new SDV.MaterialStandardData({
				color: "#888888",
				side: SDV.MATERIAL_SIDE.FRONT,
			}),
		);
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.nextFrame();
	});

/** The drawing buffer after the next frame, and the cap of the viewport. */
const readSize = (page: Page) =>
	page.evaluate(async () => {
		const perf = (window as any).__perf;
		perf.viewport.update();
		await perf.nextFrame();
		const canvas = perf.renderer.domElement as HTMLCanvasElement;
		const parent = canvas.parentNode as HTMLElement;
		return {
			buffer: [canvas.width, canvas.height],
			css: [parent.clientWidth, parent.clientHeight],
			maximum: perf.viewport.maximumRenderingSize,
		};
	});

/** Settings 7.1 don't store a size; converted to 8.0 they get 1920x1080. */
const applyLegacySettings = (page: Page) =>
	page.evaluate(async () => {
		const viewport = (window as any).__perf.viewport;
		const settings = viewport.getViewportSettings();
		delete settings.rendering.maximumRenderingSize;
		delete settings.rendering.maximumRenderingSizeMobile;
		settings.settings_version = "7.1";
		await viewport.applyViewportSettings(settings, {scene: true});
	});

const expectBuffer = (actual: number[], expected: number[]) => {
	// the canvas size is rounded, allow one pixel
	expect(Math.abs(actual[0] - expected[0])).toBeLessThanOrEqual(1);
	expect(Math.abs(actual[1] - expected[1])).toBeLessThanOrEqual(1);
};

test.describe("SS-10918 desktop portrait view", () => {
	// 1440x2560 physical pixels: the cap of 1920x1080 is turned to 1080x1920
	test.use({viewport: {width: 720, height: 1280}, deviceScaleFactor: 2});

	test("the cap is turned to a portrait view", async ({page}) => {
		await open(page);
		await createViewport(page);
		const size = await readSize(page);
		expect(size.maximum).toEqual({width: 1920, height: 1080});
		expectBuffer(size.buffer, [1080, 1920]);
	});

	test("an explicit screenshot resolution is exact, either way round", async ({
		page,
	}) => {
		await open(page);
		await createViewport(page);
		const shot = (width: number, height: number) =>
			page.evaluate(
				async ({width, height}) => {
					const viewport = (window as any).__perf.viewport;
					const url: string = await viewport.getScreenshotAdvanced(
						"image/png",
						1,
						{width, height},
					);
					const image = new Image();
					image.src = url;
					await image.decode();
					return [image.naturalWidth, image.naturalHeight];
				},
				{width, height},
			);
		expect(await shot(1080, 1920)).toEqual([1080, 1920]);
		expect(await shot(1600, 900)).toEqual([1600, 900]);
		// the cap is back afterwards
		expect((await readSize(page)).maximum).toEqual({
			width: 1920,
			height: 1080,
		});
	});
});

// The user agent makes the viewer a mobile device. No `isMobile`: the test
// page has no viewport meta tag, so Chromium would lay it out 980 px wide.
const PHONE = {
	deviceScaleFactor: 3,
	hasTouch: true,
	userAgent:
		"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
};

test.describe("SS-10918 mobile portrait", () => {
	test.use({viewport: {width: 390, height: 844}, ...PHONE});

	test("the mobile cap is 1920x1080 and turned to the view", async ({
		page,
	}) => {
		await open(page);
		await createViewport(page);
		const size = await readSize(page);
		expect(size.css).toEqual([390, 844]);
		expect(size.maximum).toEqual({width: 1920, height: 1080});
		expectBuffer(size.buffer, [887, 1920]);
		// the viewer runs as a mobile device (else the cap would be the desktop one)
		const isMobile = await page.evaluate(
			() => (window as any).SDV.SystemInfo.instance.isMobile,
		);
		expect(isMobile).toBe(true);
	});

	test("an explicit cap is turned too", async ({page}) => {
		await open(page);
		await createViewport(page);
		await page.evaluate(() => {
			(window as any).__perf.viewport.maximumRenderingSize = {
				width: 1280,
				height: 720,
			};
		});
		const size = await readSize(page);
		expect(size.maximum).toEqual({width: 1280, height: 720});
		expectBuffer(size.buffer, [591, 1280]);
	});

	test("settings without a size get 1920x1080 on mobile", async ({page}) => {
		await open(page);
		await createViewport(page);
		// a value set through the API is replaced by the legacy size
		await page.evaluate(() => {
			(window as any).__perf.viewport.maximumRenderingSize = {
				width: 2200,
				height: 1300,
			};
		});
		await applyLegacySettings(page);
		const size = await readSize(page);
		expect(size.maximum).toEqual({width: 1920, height: 1080});
		expectBuffer(size.buffer, [887, 1920]);
	});
});

test.describe("SS-10918 mobile landscape", () => {
	test.use({viewport: {width: 844, height: 390}, ...PHONE});

	test("the mobile cap fits a landscape view", async ({page}) => {
		await open(page);
		await createViewport(page);
		const size = await readSize(page);
		expect(size.maximum).toEqual({width: 1920, height: 1080});
		expect(size.css).toEqual([844, 390]);
		// 3.23 drew 2532x1170, before this change 1280x591
		expectBuffer(size.buffer, [1920, 887]);
	});
});
