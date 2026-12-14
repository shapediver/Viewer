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
		return {
			buffer: [canvas.width, canvas.height],
			maximum: perf.viewport.maximumRenderingSize,
		};
	});

test.describe("SS-10506 maximum rendering size in the viewer settings", () => {
	// 2560x1440 physical pixels: above the cap of 1920x1080
	test.use({viewport: {width: 1280, height: 720}, deviceScaleFactor: 2});

	test("applying settings gives the size of settings 7.1", async ({page}) => {
		await open(page);
		await createViewport(page);
		expect(await readSize(page)).toEqual({
			buffer: [1920, 1080],
			maximum: {width: 1920, height: 1080},
		});

		// settings 7.1 do not store the size; applying them sets 1920x1080
		await page.evaluate(async () => {
			const viewport = (window as any).__perf.viewport;
			const settings = viewport.getViewportSettings();
			// a value set through the API is replaced by that size
			viewport.maximumRenderingSize = {width: 2200, height: 1300};
			await viewport.applyViewportSettings(settings, {scene: true});
		});
		expect(await readSize(page)).toEqual({
			buffer: [1920, 1080],
			maximum: {width: 1920, height: 1080},
		});
	});

	test("every preset gives the desktop size 1920x1080", async ({page}) => {
		await open(page);
		await createViewport(page);
		const applyPreset = (preset: string) =>
			page.evaluate(async (preset) => {
				const SDV = (window as any).SDV;
				const settings = SDV.defaultSettings[preset]();
				// a different size first, so the preset's reset is proven
				(window as any).__perf.viewport.maximumRenderingSize = {
					width: 2200,
					height: 1300,
				};
				await (window as any).__perf.viewport.applyViewportSettings(
					settings,
					{scene: true},
				);
			}, preset);

		for (const preset of ["default", "highPerformance", "jewelry"]) {
			await applyPreset(preset);
			expect(await readSize(page), preset).toEqual({
				buffer: [1920, 1080],
				maximum: {width: 1920, height: 1080},
			});
		}
	});

	test("a viewport without settings keeps the engine's size 2560x1440", async ({
		page,
	}) => {
		await open(page);
		// no applyLegacyEngineValues on purpose: this checks the engine default
		const maximum = await page.evaluate(async () => {
			const SDV = (window as any).SDV;
			const viewport = await SDV.createViewport({
				canvas: document.getElementById("canvas"),
				id: "no-settings",
				visibility: SDV.VISIBILITY_MODE.MANUAL,
			});
			return viewport.maximumRenderingSize;
		});
		expect(maximum).toEqual({width: 2560, height: 1440});
	});

	test("the settings don't store the maximum rendering size", async ({
		page,
	}) => {
		await open(page);
		await createViewport(page);

		// a value set through the API is used until settings are applied
		await page.evaluate(() => {
			(window as any).__perf.viewport.maximumRenderingSize = {
				width: 3840,
				height: 2160,
			};
		});
		expect(await readSize(page)).toEqual({
			buffer: [2560, 1440],
			maximum: {width: 3840, height: 2160},
		});

		// saving writes settings 7.1 without the size
		const saved = await page.evaluate(() => {
			const settings = (
				window as any
			).__perf.viewport.getViewportSettings();
			return {
				version: settings.settings_version,
				desktop: "maximumRenderingSize" in settings.rendering,
				mobile: "maximumRenderingSizeMobile" in settings.rendering,
			};
		});
		expect(saved).toEqual({version: "7.1", desktop: false, mobile: false});

		// applying them sets 1920x1080 again
		await page.evaluate(async () => {
			const viewport = (window as any).__perf.viewport;
			await viewport.applyViewportSettings(
				viewport.getViewportSettings(),
				{
					scene: true,
				},
			);
		});
		expect(await readSize(page)).toEqual({
			buffer: [1920, 1080],
			maximum: {width: 1920, height: 1080},
		});
	});
});
