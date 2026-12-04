import {expect, test} from "@playwright/test";

import {collectErrors, openScenePage} from "../rendering-options/scene";

/**
 * SS-10743: `settleReflectionsOverFrames` draws the first frame of a still
 * image again on the next frames until its reflections have settled, instead
 * of six times within one frame (SS-10767). That frame cost 66 to 88 ms on
 * the ring example, a hitch at every camera stop.
 *
 * The frame that enters the mean is the sixth drawing either way, so the
 * still image must stay the same; no frame may draw the composer more than
 * twice (the first frame of the mean draws twice: its reflections had no
 * previous frame).
 */
test.describe("Reflections of a still image settled over several frames", () => {
	test("no frame draws six times, and the still image stays the same", async ({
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
				viewer.postProcessing.addEffect({
					type: w.SDV.POST_PROCESSING_EFFECT_TYPE.SSR,
					// the test scene's metal is rougher than the default limit
					properties: {intensity: 1, maxRoughness: 1},
				});
				viewer.accumulationMode = "hdr";
				viewer.accumulationFrames = 16;
				await viewer.camera.set([0, 0.325, 1.3], [0, 0, 0], {
					duration: 0,
				});
				await w.rendered();

				// composer drawings per frame, and the canvas after the still image
				let draws = 0;
				let most = 0;
				const hook = () => {
					const composer = viewer.postProcessing.effectComposer;
					if (!composer || composer.__counted) return;
					composer.__counted = true;
					const render = composer.render.bind(composer);
					composer.render = (...args: unknown[]) => {
						draws++;
						return render(...args);
					};
				};
				viewer.preRenderingCallback = () => {
					hook();
					draws = 0;
				};
				viewer.postRenderingCallback = () => {
					most = Math.max(most, draws);
				};
				const read = (renderer: any) => {
					renderer.setRenderTarget(null);
					const gl = renderer.getContext();
					const pixels = new Uint8Array(
						gl.drawingBufferWidth * gl.drawingBufferHeight * 4,
					);
					gl.readPixels(
						0,
						0,
						gl.drawingBufferWidth,
						gl.drawingBufferHeight,
						gl.RGBA,
						gl.UNSIGNED_BYTE,
						pixels,
					);
					return pixels;
				};
				const still = async (spread: boolean) => {
					viewer.settleReflectionsOverFrames = spread;
					// a camera change starts a new still image
					await viewer.camera.set([0, 0.33, 1.3], [0, 0, 0], {
						duration: 0,
					});
					await viewer.camera.set([0, 0.325, 1.3], [0, 0, 0], {
						duration: 0,
					});
					most = 0;
					viewer.render();
					await w.rendered();
					// the last frame stays in the drawing buffer only while
					// nothing is drawn after it; read inside the callback
					return new Promise<{most: number; pixels: Uint8Array}>(
						(resolve) => {
							const drawn = most;
							viewer.postRenderingCallback = (renderer: any) => {
								resolve({most: drawn, pixels: read(renderer)});
								viewer.postRenderingCallback = () => {
									most = Math.max(most, draws);
								};
							};
							viewer.render();
						},
					);
				};
				const oneFrame = await still(false);
				const spread = await still(true);
				let differing = 0;
				let largest = 0;
				for (let i = 0; i < oneFrame.pixels.length; i++) {
					const d = Math.abs(oneFrame.pixels[i] - spread.pixels[i]);
					if (d > 0) differing++;
					largest = Math.max(largest, d);
				}
				return {
					mostOneFrame: oneFrame.most,
					mostSpread: spread.most,
					differing,
					largest,
				};
			});
			// SS-10767 in one frame: six drawings
			expect(result.mostOneFrame).toBe(6);
			expect(result.mostSpread).toBeLessThanOrEqual(2);
			// the same still image (one level of rounding at most)
			expect(result.largest).toBeLessThanOrEqual(1);
			expect(errors).toEqual([]);
		} finally {
			await page.close();
		}
	});
});
