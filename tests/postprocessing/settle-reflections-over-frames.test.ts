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

				// composer drawings per frame
				let draws = 0;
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
				// every frame of the still image: its drawings, the number of
				// frames in the HDR mean and the canvas. The canvas is read in
				// the callback: the drawing buffer is not preserved.
				let recording = false;
				const frames: {
					draws: number;
					count: number;
					pixels: Uint8Array;
				}[] = [];
				viewer.postRenderingCallback = (renderer: any) => {
					if (!recording) return;
					const mean =
						viewer.postProcessing.effectComposer.passes.find(
							(p: any) => p.name === "HdrAccumulationPass",
						);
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
					frames.push({draws, count: mean?.count ?? 0, pixels});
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
					frames.length = 0;
					recording = true;
					await w.rendered();
					recording = false;
					// the converged mean (a loop step that drew nothing
					// leaves a cleared buffer; the scene's canvas is opaque)
					const last = frames.filter((f) => f.pixels[3] !== 0).pop();
					return {
						most: Math.max(0, ...frames.map((f) => f.draws)),
						count: last?.count ?? 0,
						pixels: last?.pixels ?? new Uint8Array(0),
					};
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
					countOneFrame: oneFrame.count,
					countSpread: spread.count,
					sameSize: oneFrame.pixels.length === spread.pixels.length,
					differing,
					largest,
				};
			});
			// SS-10767 in one frame: six drawings
			expect(result.mostOneFrame).toBe(6);
			expect(result.mostSpread).toBeLessThanOrEqual(2);
			// both means hold all 16 frames
			expect(result.countOneFrame).toBe(16);
			expect(result.countSpread).toBe(16);
			expect(result.sameSize).toBe(true);
			// the same still image (one level of rounding at most)
			expect(result.largest).toBeLessThanOrEqual(1);
			expect(errors).toEqual([]);
		} finally {
			await page.close();
		}
	});
});
