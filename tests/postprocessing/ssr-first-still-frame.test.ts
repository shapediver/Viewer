import {expect, test} from "@playwright/test";

import {collectErrors, openScenePage} from "../rendering-options/scene";

/**
 * SS-10767: the first frame of an accumulated still image shows settled
 * reflections.
 *
 * A still image forgets the reflections' previous frame (SS-10610). Its first
 * frame then has nothing to reflect and is drawn again. When it was drawn only
 * once more, it reflected an image without reflections: metal that reflects
 * metal showed the environment instead, and the mean of the still image
 * started off with that frame (visibly brighter on the ring example).
 *
 * Reference: the still image without accumulation (SS-10738) draws 8 frames
 * with the same noise offset until the reflections have settled, without
 * jitter. The first frame of the HDR mean (temporal anti-aliasing off, so the
 * canvas shows the mean itself) must match it where the reflections change
 * the image.
 */
test.describe("Screen space reflections in the first frame of a still image", () => {
	test("the first frame of the mean shows settled reflections", async ({
		browser,
	}) => {
		const page = await openScenePage(browser);
		try {
			const errors = collectErrors(page);
			const result = await page.evaluate(async () => {
				const w = <any>window;
				const viewer = w.viewer;
				viewer.postProcessing.hdr = true;
				viewer.postProcessing.temporalAntiAliasing = false;
				// any effect turns on the post-processing
				viewer.postProcessing.addEffect({
					type: w.SDV.POST_PROCESSING_EFFECT_TYPE.VIGNETTE,
					properties: {darkness: 0},
				});
				viewer.accumulationMode = "hdr";
				viewer.accumulationFrames = 16;
				// the ring band from the front, where it reflects itself
				await viewer.camera.set([0, 0.325, 1.3], [0, 0, 0], {
					duration: 0,
				});

				// the frames drawn for a still image: the number of frames in
				// the HDR mean and the canvas
				let recording = false;
				const frames: {count: number; pixels: Uint8Array}[] = [];
				viewer.postRenderingCallback = (renderer: any) => {
					if (!recording) return;
					const mean =
						viewer.postProcessing.effectComposer.passes.find(
							(p: any) => p.name === "HdrAccumulationPass",
						);
					const gl = renderer.getContext();
					const pixels = new Uint8Array(
						gl.drawingBufferWidth * gl.drawingBufferHeight * 4,
					);
					renderer.setRenderTarget(null);
					gl.readPixels(
						0,
						0,
						gl.drawingBufferWidth,
						gl.drawingBufferHeight,
						gl.RGBA,
						gl.UNSIGNED_BYTE,
						pixels,
					);
					// a loop step that drew nothing leaves a cleared buffer
					// (no preserveDrawingBuffer); the scene's canvas is opaque
					if (pixels[3] === 0) return;
					frames.push({count: mean?.count ?? 0, pixels});
				};
				const still = async () => {
					frames.length = 0;
					recording = true;
					await w.rendered();
					recording = false;
					return frames.slice();
				};

				// single still frames without and with reflections: they
				// differ only by the reflections
				viewer.accumulationFrames = 0;
				const without = await still();
				viewer.postProcessing.addEffect({
					type: w.SDV.POST_PROCESSING_EFFECT_TYPE.SSR,
					// the test scene's metal is rougher than the default limit
					properties: {intensity: 1, maxRoughness: 1},
				});
				await w.rendered();
				const single = await still();
				viewer.accumulationFrames = 16;
				const mean = await still();

				const luma = (p: Uint8Array, i: number) =>
					0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2];
				const withoutImage = without[without.length - 1].pixels;
				const settled = single[single.length - 1].pixels;
				const firstIndex = mean.findIndex((f) => f.count === 1);
				const first = mean[firstIndex]?.pixels;
				let pixels = 0;
				let difference = 0;
				let far = 0;
				if (first)
					for (let i = 0; i < settled.length; i += 4) {
						// where the reflections change the image
						if (
							Math.abs(
								luma(settled, i) - luma(withoutImage, i),
							) <= 8
						)
							continue;
						pixels++;
						const d = Math.abs(luma(first, i) - luma(settled, i));
						difference += d;
						if (d > 8) far++;
					}
				return {
					// from the first frame of the mean on
					counts: mean
						.slice(Math.max(0, firstIndex))
						.map((f) => f.count),
					hasFirst: firstIndex >= 0,
					pixels,
					difference: pixels > 0 ? difference / pixels : 0,
					far,
				};
			});

			// a mean of 16 frames was recorded from its first frame on
			expect(result.hasFirst).toBe(true);
			expect(Math.max(...result.counts)).toBe(16);
			// the reflections change the image clearly
			expect(result.pixels).toBeGreaterThan(1000);
			// drawn twice only (GPU): 1.46 levels on average, 319 of 7786
			// pixels off by more than 8 levels; settled: 0.01 levels, 1 pixel
			expect(result.difference).toBeLessThan(0.5);
			expect(result.far).toBeLessThan(result.pixels * 0.01);
			expect(errors).toEqual([]);
		} finally {
			await page.context().close();
		}
	});
});
