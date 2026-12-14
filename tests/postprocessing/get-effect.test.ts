import {devices, expect, type Page, test} from "@playwright/test";
import * as ShapeDiverViewer from "@shapediver/viewer";

const boxUrl = `${(
	process.env.GLTF_SAMPLE_MODELS_BASE_URL ??
	"https://viewer.shapediver.com/v3/glTF-Sample-Models/2.0"
).replace(/\/$/, "")}/Box/glTF-Binary/Box.glb`;

/**
 * Loads a model with the jewelry preset and calls `getEffect` for every token
 * that `getEffectTokens` lists, once the passes are built. Returns per effect
 * type whether an effect was returned, or the error if the call threw.
 */
const effectsOfJewelryPreset = (page: Page) =>
	page.evaluate(async (boxUrl: string) => {
		const SDV: typeof ShapeDiverViewer = (<any>window).SDV;
		const viewport = await SDV.createViewport({
			id: "myViewport",
			canvas: <HTMLCanvasElement>document.getElementById("canvas"),
		});
		// the passes are built once the scene has a bounding box; a glTF
		// needs no session, so the test also runs on a local server
		const node = await (<any>SDV).DataEngine.instance.loadContent({
			format: "gltf",
			href: boxUrl,
		});
		SDV.sceneTree.addNode(node);
		SDV.sceneTree.root.updateVersion();
		const settings = (<any>SDV.defaultSettings).jewelry();
		await viewport.applyViewportSettings(settings, {
			ar: true,
			camera: true,
			environment: true,
			general: true,
			light: true,
			postprocessing: true,
			scene: true,
		});
		// the 7.1 jewelry preset has only a bloom (SSAO and reflections are
		// not part of it in 3.24.0): add both through the API
		viewport.postProcessing.addEffect({
			type: SDV.POST_PROCESSING_EFFECT_TYPE.SSAO,
		});
		viewport.postProcessing.addEffect({
			type: SDV.POST_PROCESSING_EFFECT_TYPE.SSR,
			properties: {},
		});
		const tokens = viewport.postProcessing.getEffectTokens();
		const tokenOf = (type: string) =>
			Object.keys(tokens).find((t) => tokens[t] === type)!;
		// wait until the passes of the preset are built: bloom is built on
		// every device
		const start = performance.now();
		while (
			viewport.postProcessing.getEffect(tokenOf("bloom")) === undefined
		) {
			if (performance.now() - start > 30_000)
				throw new Error("The effects were not built.");
			await new Promise((resolve) => setTimeout(resolve, 50));
		}

		const result: Record<string, string> = {};
		for (const token in tokens) {
			try {
				result[tokens[token]] =
					viewport.postProcessing.getEffect(token) === undefined
						? "undefined"
						: "effect";
			} catch (e) {
				result[tokens[token]] = `threw: ${(e as Error).message}`;
			}
		}
		result.unknownToken =
			viewport.postProcessing.getEffect("no-such-token") === undefined
				? "undefined"
				: "effect";
		return result;
	}, boxUrl);

/**
 * Sets a post-processing switch on the viewport that `effectsOfJewelryPreset`
 * created and returns, right after, per effect type whether `getEffect`
 * returns an effect.
 */
const effectsAfterSwitch = (
	page: Page,
	property: "manualPostProcessing" | "enablePostProcessingOnMobile",
	value: boolean,
) =>
	page.evaluate(
		({property, value}) => {
			const SDV: typeof ShapeDiverViewer = (<any>window).SDV;
			const viewport = SDV.viewports["myViewport"]!;
			viewport.postProcessing[property] = value;
			const tokens = viewport.postProcessing.getEffectTokens();
			const result: Record<string, string> = {};
			for (const token in tokens)
				result[tokens[token]] =
					viewport.postProcessing.getEffect(token) === undefined
						? "undefined"
						: "effect";
			return result;
		},
		{property, value},
	);

test.describe("getEffect after post-processing is turned off at runtime (SS-10731)", () => {
	test.describe("on a mobile device", () => {
		// eslint-disable-next-line @typescript-eslint/no-unused-vars
		const {defaultBrowserType, ...pixel7} = devices["Pixel 7"];
		test.use(pixel7);

		test.beforeEach(async ({page}) => {
			await page.goto("test-cdn/index.html");
		});

		test("enablePostProcessingOnMobile off clears the effects, on builds them again", async ({
			page,
		}) => {
			await effectsOfJewelryPreset(page);
			expect(
				await effectsAfterSwitch(
					page,
					"enablePostProcessingOnMobile",
					false,
				),
			).toEqual({
				ssao: "undefined",
				ssr: "undefined",
				bloom: "undefined",
			});
			expect(
				await effectsAfterSwitch(
					page,
					"enablePostProcessingOnMobile",
					true,
				),
			).toEqual({ssao: "effect", ssr: "undefined", bloom: "effect"});
		});
	});

	test.describe("on desktop", () => {
		test.beforeEach(async ({page}) => {
			await page.goto("test-cdn/index.html");
		});

		test("manualPostProcessing on clears the effects, off builds them again", async ({
			page,
		}) => {
			await effectsOfJewelryPreset(page);
			expect(
				await effectsAfterSwitch(page, "manualPostProcessing", true),
			).toEqual({
				ssao: "undefined",
				ssr: "undefined",
				bloom: "undefined",
			});
			expect(
				await effectsAfterSwitch(page, "manualPostProcessing", false),
			).toEqual({ssao: "effect", ssr: "effect", bloom: "effect"});
		});

		test("enablePostProcessingOnMobile off keeps the effects on desktop", async ({
			page,
		}) => {
			await effectsOfJewelryPreset(page);
			expect(
				await effectsAfterSwitch(
					page,
					"enablePostProcessingOnMobile",
					false,
				),
			).toEqual({ssao: "effect", ssr: "effect", bloom: "effect"});
		});
	});
});

test.describe("getEffect for skipped effects (SS-10612)", () => {
	test.describe("on a mobile device", () => {
		// the user agent makes the viewer treat the page as mobile
		// (without `defaultBrowserType`, which a describe group cannot set)
		// eslint-disable-next-line @typescript-eslint/no-unused-vars
		const {defaultBrowserType, ...pixel7} = devices["Pixel 7"];
		test.use(pixel7);

		test.beforeEach(async ({page}) => {
			await page.goto("test-cdn/index.html");
		});

		test("the jewelry preset's reflections are skipped and getEffect returns undefined", async ({
			page,
		}) => {
			// the preset keeps post-processing on mobile, but not the
			// screen-space reflections (no `enableOnMobile`)
			expect(await effectsOfJewelryPreset(page)).toEqual({
				ssao: "effect",
				ssr: "undefined",
				bloom: "effect",
				unknownToken: "undefined",
			});
		});
	});

	test.describe("on desktop", () => {
		test.beforeEach(async ({page}) => {
			await page.goto("test-cdn/index.html");
		});

		test("every effect of the jewelry preset is returned", async ({
			page,
		}) => {
			expect(await effectsOfJewelryPreset(page)).toEqual({
				ssao: "effect",
				ssr: "effect",
				bloom: "effect",
				unknownToken: "undefined",
			});
		});
	});
});
