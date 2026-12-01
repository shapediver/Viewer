import {type Browser, expect, test} from "@playwright/test";

import {collectErrors, openScenePage} from "../rendering-options/scene";

/**
 * SS-10610: a still scene with screen space reflections and accumulated
 * frames gives the same settled image on every load.
 *
 * The reflections jitter their ray start with a noise whose offset moves on
 * with every frame. A load draws a varying number of frames before the scene
 * stands still, so the test draws a different number of them per load.
 *
 * SS-10738: the same without accumulation, where the still image is a single
 * frame. The length of the still phase (`beautyRenderBlendingDuration`)
 * changes how many frames it draws.
 */

/**
 * Loads the scene in a new page, draws `framesBefore` settled images with
 * reflections, then draws the still image with `accumulationFrames` (0: no
 * accumulation) and returns the canvas.
 */
const settledCanvas = async (
	browser: Browser,
	framesBefore: number,
	reflections: boolean,
	accumulationFrames = 8,
	blendingDuration = 100,
) => {
	const page = await openScenePage(browser);
	try {
		const errors = collectErrors(page);
		await page.evaluate(
			async ({
				framesBefore,
				reflections,
				accumulationFrames,
				blendingDuration,
			}) => {
				const w = <any>window;
				const viewer = w.viewer;
				viewer.postProcessing.hdr = true;
				// any effect turns on the post-processing
				viewer.postProcessing.addEffect({
					type: w.SDV.POST_PROCESSING_EFFECT_TYPE.VIGNETTE,
					properties: {darkness: 0},
				});
				if (reflections)
					viewer.postProcessing.addEffect({
						type: w.SDV.POST_PROCESSING_EFFECT_TYPE.SSR,
						properties: {intensity: 1},
					});
				for (let i = 0; i < framesBefore; i++) await w.rendered();
				viewer.accumulationMode = "hdr";
				viewer.accumulationFrames = accumulationFrames;
				viewer.beautyRenderBlendingDuration = blendingDuration;
				await w.rendered();
			},
			{framesBefore, reflections, accumulationFrames, blendingDuration},
		);
		const image = await page.locator("#canvas").screenshot();
		expect(errors).toEqual([]);
		return image;
	} finally {
		await page.context().close();
	}
};

test.describe("Screen space reflections on a still scene", () => {
	test("the accumulated image is the same on every load", async ({
		browser,
	}) => {
		const without = await settledCanvas(browser, 1, false);
		const first = await settledCanvas(browser, 1, true);
		const second = await settledCanvas(browser, 2, true);
		const third = await settledCanvas(browser, 4, true);

		// the scene shows reflections at all
		expect(first.equals(without)).toBe(false);
		expect(second.equals(first)).toBe(true);
		expect(third.equals(first)).toBe(true);
	});

	test("the image without accumulation is the same on every load", async ({
		browser,
	}) => {
		const without = await settledCanvas(browser, 1, false, 0);
		const first = await settledCanvas(browser, 1, true, 0);
		const second = await settledCanvas(browser, 2, true, 0);
		const third = await settledCanvas(browser, 4, true, 0);
		// a longer still phase draws more frames
		const longer = await settledCanvas(browser, 1, true, 0, 400);

		// the scene shows reflections at all
		expect(first.equals(without)).toBe(false);
		expect(second.equals(first)).toBe(true);
		expect(third.equals(first)).toBe(true);
		expect(longer.equals(first)).toBe(true);
	});
});
