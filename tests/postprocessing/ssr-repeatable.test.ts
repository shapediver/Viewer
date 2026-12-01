import {type Browser, expect, test} from "@playwright/test";

import {collectErrors, openScenePage} from "../rendering-options/scene";

/**
 * SS-10610: a still scene with screen space reflections and accumulated
 * frames gives the same settled image on every load.
 *
 * The reflections jitter their ray start with a noise whose offset moves on
 * with every frame. A load draws a varying number of frames before the scene
 * stands still, so the test draws a different number of them per load.
 */

/**
 * Loads the scene in a new page, draws `framesBefore` settled images with
 * reflections, then accumulates the still image and returns the canvas.
 */
const settledCanvas = async (
	browser: Browser,
	framesBefore: number,
	reflections: boolean,
) => {
	const page = await openScenePage(browser);
	try {
		const errors = collectErrors(page);
		await page.evaluate(
			async ({framesBefore, reflections}) => {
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
				viewer.accumulationFrames = 8;
				await w.rendered();
			},
			{framesBefore, reflections},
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
});
