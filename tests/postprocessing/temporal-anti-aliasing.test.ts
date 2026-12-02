import {type Browser, expect, type Page, test} from "@playwright/test";

import {collectErrors, openScenePage} from "../rendering-options/scene";

/**
 * SS-10744: postProcessing.temporalAntiAliasing blends the frames drawn
 * while the camera moves with the reprojected previous frame.
 *
 * The scene is a gem in a polished metal ring with screen space reflections,
 * whose noise changes on every frame. The camera is dragged with the mouse;
 * the page records every frame the viewer draws meanwhile, so the checks do
 * not depend on how many frames the machine manages.
 */

const PASS = "TemporalAntiAliasingPass";

interface Recorded {
	/** frames drawn while the mouse button was down */
	moving: number;
	/** of those, the frames that went through the filter */
	movingFiltered: number;
	/** the grain of the last frame with the button down, see `grain` */
	grain: number;
	/** frames drawn after the button was released, until the image settled */
	after: number;
	/** of those, the frames that went through the filter or the cross-fade */
	afterFiltered: number;
	/** of those, the frames of the HDR mean shown through the cross-fade */
	afterCrossFaded: number;
	/** whether the settled frame went through the filter */
	lastFiltered: boolean;
}

/** Adds reflections and the helpers of this file to the scene page. */
const setUp = (
	page: Page,
	accumulationFrames: number,
	accumulationMode: "display" | "hdr",
) =>
	page.evaluate(
		async ({accumulationFrames, accumulationMode}) => {
			const w = <any>window;
			const viewer = w.viewer;
			viewer.postProcessing.hdr = true;
			// any effect turns on the post-processing
			viewer.postProcessing.addEffect({
				type: w.SDV.POST_PROCESSING_EFFECT_TYPE.VIGNETTE,
				properties: {darkness: 0},
			});
			viewer.postProcessing.addEffect({
				type: w.SDV.POST_PROCESSING_EFFECT_TYPE.SSR,
				properties: {intensity: 1},
			});
			viewer.accumulationMode = accumulationMode;
			viewer.accumulationFrames = accumulationFrames;
			// a stall of the machine during a drag must not start the still
			// phase in the middle of it
			viewer.beautyRenderDelay = 400;
			w.lastFrame = performance.now();

			w.temporalPass = () =>
				viewer.postProcessing.effectComposer.passes.find(
					(p: any) => p.name === "TemporalAntiAliasingPass",
				);
			w.home = {
				position: [...viewer.camera.position],
				target: [...viewer.camera.target],
			};

			/**
			 * The mean absolute difference of each pixel's brightness to the
			 * mean of its 3x3 neighbourhood: noise from pixel to pixel.
			 */
			const grain = (
				pixels: Uint8Array,
				width: number,
				height: number,
			) => {
				const luma = new Float32Array(width * height);
				for (let i = 0; i < luma.length; i++)
					luma[i] =
						0.2126 * pixels[i * 4] +
						0.7152 * pixels[i * 4 + 1] +
						0.0722 * pixels[i * 4 + 2];
				let sum = 0;
				for (let y = 1; y < height - 1; y++)
					for (let x = 1; x < width - 1; x++) {
						let mean = 0;
						for (let dy = -1; dy <= 1; dy++)
							for (let dx = -1; dx <= 1; dx++)
								mean += luma[(y + dy) * width + x + dx];
						sum += Math.abs(luma[y * width + x] - mean / 9);
					}
				return sum / ((width - 2) * (height - 2));
			};

			/** Ends the recording of frames with the button down. */
			w.release = () => {
				const r = w.recorded;
				r.down = false;
				if (r.pixels) r.grain = grain(r.pixels, r.size[0], r.size[1]);
				delete r.pixels;
				delete r.size;
			};

			w.recorded = undefined;
			viewer.postRenderingCallback = (renderer: any) => {
				w.lastFrame = performance.now();
				const r = w.recorded;
				if (!r) return;
				const filtered = w.temporalPass()?.filtered === true;
				if (r.down) {
					r.moving++;
					if (filtered) r.movingFiltered++;
					// the frame that was just drawn to the canvas
					const gl = renderer.getContext();
					const width = gl.drawingBufferWidth;
					const height = gl.drawingBufferHeight;
					if (r.pixels?.length !== width * height * 4)
						r.pixels = new Uint8Array(width * height * 4);
					gl.bindFramebuffer(gl.FRAMEBUFFER, null);
					gl.readPixels(
						0,
						0,
						width,
						height,
						gl.RGBA,
						gl.UNSIGNED_BYTE,
						r.pixels,
					);
					r.size = [width, height];
				} else {
					r.after++;
					if (filtered) r.afterFiltered++;
					// the HDR mean took this frame (an inactive pass does
					// not swap the buffers) and holds two or more frames
					const mean =
						viewer.postProcessing.effectComposer.passes.find(
							(p: any) => p.name === "HdrAccumulationPass",
						);
					if (filtered && mean?.needsSwap && mean.count >= 2)
						r.afterCrossFaded++;
				}
				r.lastFiltered = filtered;
			};
			await w.rendered();
		},
		{accumulationFrames, accumulationMode},
	);

/** Puts the camera back where it was after {@link setUp}. */
const goHome = (page: Page) =>
	page.evaluate(async () => {
		const w = <any>window;
		await w.viewer.camera.set(w.home.position, w.home.target, {
			duration: 0,
		});
		await w.rendered();
	});

const setOption = (page: Page, value: boolean) =>
	page.evaluate(async (value) => {
		const w = <any>window;
		w.viewer.postProcessing.temporalAntiAliasing = value;
		await w.rendered();
	}, value);

/**
 * Compares the canvas now with an earlier screenshot of it: the largest
 * difference of a channel value and the share of the values that differ.
 */
const differenceToCanvas = async (page: Page, before: Buffer) => {
	const now = await page.locator("#canvas").screenshot();
	return page.evaluate(
		async (images) => {
			const [a, b] = await Promise.all(
				images.map(async (base64) => {
					const bytes = Uint8Array.from(atob(base64), (c) =>
						c.charCodeAt(0),
					);
					const bitmap = await createImageBitmap(
						new Blob([bytes], {type: "image/png"}),
					);
					const canvas = new OffscreenCanvas(
						bitmap.width,
						bitmap.height,
					);
					const context = canvas.getContext("2d")!;
					context.drawImage(bitmap, 0, 0);
					return context.getImageData(
						0,
						0,
						bitmap.width,
						bitmap.height,
					).data;
				}),
			);
			let max = a.length === b.length ? 0 : 255;
			let changed = 0;
			for (let i = 0; i < Math.min(a.length, b.length); i++) {
				const d = Math.abs(a[i] - b[i]);
				if (d > max) max = d;
				if (d > 0) changed++;
			}
			return {max, share: changed / a.length};
		},
		[before.toString("base64"), now.toString("base64")],
	);
};

/**
 * Two settled images of one view may differ by a single level in a few
 * pixels, with or without the option (the reflections' and the mean's
 * rounding). A filtered frame in the mean would change whole areas.
 */
const expectSameSettledImage = (difference: {max: number; share: number}) => {
	expect(difference.max).toBeLessThanOrEqual(1);
	expect(difference.share).toBeLessThan(0.001);
};

/** Drags the camera along a fixed path and waits for the settled image. */
const drag = async (page: Page): Promise<Recorded> => {
	// On a software renderer a frame of this scene takes more than a second,
	// and the viewer draws no still frames (no beauty rendering) there.
	test.skip(
		await page.evaluate(() => {
			const gl = document.createElement("canvas").getContext("webgl2");
			const info = gl?.getExtension("WEBGL_debug_renderer_info");
			const renderer =
				gl && info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "";
			return /swiftshader|llvmpipe|software/i.test(String(renderer));
		}),
		"needs a GPU: the drag and the still frames do not run on a software renderer",
	);
	const box = (await page.locator("#canvas").boundingBox())!;
	const x = box.x + box.width / 2;
	const y = box.y + box.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.evaluate(() => {
		(<any>window).recorded = {
			down: true,
			moving: 0,
			movingFiltered: 0,
			grain: 0,
			after: 0,
			afterFiltered: 0,
			afterCrossFaded: 0,
			lastFiltered: false,
		};
	});
	// small steps without a pause: the camera never rests during the drag
	for (let step = 1; step <= 60; step++)
		await page.mouse.move(x + step, y + step * 0.5);
	await page.evaluate(() => {
		const w = <any>window;
		w.release();
		w.finished = new Promise<void>((resolve) => {
			const token = w.SDV.addListener(
				w.SDV.EVENTTYPE.RENDERING.BEAUTY_RENDERING_FINISHED,
				() => {
					w.SDV.removeListener(token);
					resolve();
				},
			);
		});
	});
	await page.mouse.up();
	return page.evaluate(async () => {
		const w = <any>window;
		// settled: the still phase after the stop has finished, and no
		// further frame follows (the viewer draws nothing once it is settled)
		await w.finished;
		await new Promise<void>((resolve) => {
			const check = () =>
				performance.now() - w.lastFrame > 500
					? resolve()
					: setTimeout(check, 100);
			check();
		});
		const recorded = w.recorded;
		w.recorded = undefined;
		return recorded;
	});
};

const withScene = async (
	browser: Browser,
	accumulationFrames: number,
	accumulationMode: "display" | "hdr",
	run: (page: Page) => Promise<void>,
) => {
	const page = await openScenePage(browser);
	try {
		const errors = collectErrors(page);
		await setUp(page, accumulationFrames, accumulationMode);
		await run(page);
		expect(errors).toEqual([]);
	} finally {
		await page.context().close();
	}
};

test.describe("Temporal anti-aliasing while the camera moves", () => {
	test("defaults to false, is validated, and adds its pass only when on", async ({
		browser,
	}) => {
		await withScene(browser, 8, "hdr", async (page) => {
			const result = await page.evaluate(async (pass) => {
				const w = <any>window;
				const postProcessing = w.viewer.postProcessing;
				const has = () =>
					postProcessing.effectComposer.passes.some(
						(p: any) => p.name === pass,
					);
				const initial = [
					postProcessing.temporalAntiAliasing,
					postProcessing.temporalAntiAliasingMobile,
					has(),
				];
				let rejected = false;
				try {
					postProcessing.temporalAntiAliasing = <any>"true";
				} catch {
					rejected = true;
				}
				// the option for mobile devices does nothing on this one
				postProcessing.temporalAntiAliasingMobile = true;
				await w.rendered();
				const mobileOnly = has();
				postProcessing.temporalAntiAliasing = true;
				await w.rendered();
				const on = has();
				postProcessing.temporalAntiAliasing = false;
				await w.rendered();
				return {initial, rejected, mobileOnly, on, off: has()};
			}, PASS);
			expect(result).toEqual({
				initial: [false, false, false],
				rejected: true,
				mobileOnly: false,
				on: true,
				off: false,
			});
		});
	});

	test("moving frames are filtered and less grainy; a change of the scene drops the history", async ({
		browser,
	}) => {
		await withScene(browser, 8, "hdr", async (page) => {
			const off = await drag(page);
			expect(off.moving).toBeGreaterThan(5);
			expect(off.movingFiltered).toBe(0);
			expect(off.afterFiltered).toBe(0);

			await setOption(page, true);
			await goHome(page);
			const on = await drag(page);
			expect(on.moving).toBeGreaterThan(5);
			// the frames of the drag went through the filter (a stall of the
			// machine may start a still phase in between)
			expect(on.movingFiltered).toBeGreaterThan(on.moving * 0.8);
			// the reflections' noise is averaged over the frames
			expect(on.grain).toBeLessThan(off.grain * 0.8);

			const history = await page.evaluate(async () => {
				const w = <any>window;
				const before = w.temporalPass().hasHistory;
				// a request to render: something in the scene may have changed
				w.viewer.render();
				const after = w.temporalPass().hasHistory;
				await w.rendered();
				return {before, after};
			});
			expect(history).toEqual({before: true, after: false});
		});
	});

	// SS-10765: the filter averaged in a compressed range, which pulled small
	// glints far above white below their mean light. Bloom was weaker while
	// the camera moved and grew back over the cross-fade after a stop. The
	// filter's blend is drawn here with fixed inputs, so the check does not
	// depend on how many frames a drag draws.
	test("the filter blends in linear HDR and keeps the light of highlights", async ({
		browser,
	}) => {
		await withScene(browser, 8, "hdr", async (page) => {
			await setOption(page, true);
			const result = await page.evaluate(async (passName) => {
				const w = <any>window;
				const composer = w.viewer.postProcessing.effectComposer;
				const pass = composer.passes.find(
					(p: any) => p.name === passName,
				);
				const renderer = composer.getRenderer();
				const gl = renderer.getContext();
				const Target = composer.inputBuffer.constructor;
				const size = 8;
				// float targets, so the values above 1 can be read back
				const target = () =>
					new Target(size, size, {
						type: 1015, // THREE.FloatType
						depthBuffer: false,
						minFilter: 1003, // THREE.NearestFilter
						magFilter: 1003,
					});
				/** Clears columns of `t`: `value(x)` for column x. */
				const fill = (t: any, value: (x: number) => number) => {
					renderer.setRenderTarget(t);
					gl.enable(gl.SCISSOR_TEST);
					for (let x = 0; x < size; x++) {
						const v = value(x);
						gl.scissor(x, 0, 1, size);
						gl.clearBufferfv(gl.COLOR, 0, [v, v, v, 1]);
					}
					gl.disable(gl.SCISSOR_TEST);
				};
				// a frame of stripes far above white (0 and 40), a history of
				// 20 that lies inside the range of each pixel's neighbours, and
				// a depth that maps every pixel onto itself
				// (scaled by 1000: a sun-like glint, far above what the
				// compressed range can give back exactly)
				const material = pass._resolveMaterial;
				const uniforms = material.uniforms;
				const resolve = (scale: number) => {
					const frame = target();
					const history = target();
					const depth = target();
					const output = target();
					fill(frame, (x) => (x % 2 === 0 ? 0 : 40 * scale));
					fill(history, () => 20 * scale);
					fill(depth, () => 0.5);

					uniforms.tFrame.value = frame.texture;
					uniforms.tHistory.value = history.texture;
					uniforms.tDepth.value = depth.texture;
					uniforms.texelSize.value.set(1 / size, 1 / size);
					uniforms.historyClipFromClip.value.identity();
					const previousMaterial = pass.fullscreenMaterial;
					pass.fullscreenMaterial = material;
					renderer.setRenderTarget(output);
					renderer.render(pass.scene, pass.camera);
					pass.fullscreenMaterial = previousMaterial;

					const pixels = new Float32Array(size * size * 4);
					renderer.readRenderTargetPixels(
						output,
						0,
						0,
						size,
						size,
						pixels,
					);
					renderer.setRenderTarget(null);
					[frame, history, depth, output].forEach((t) => t.dispose());
					// inner pixels, away from the clamped texture border,
					// in units of the unscaled stripes
					const at = (x: number, y: number) =>
						pixels[(y * size + x) * 4] / scale;
					return {dark: at(2, 3), bright: at(3, 3)};
				};
				return {
					plain: resolve(1),
					bright: resolve(1000),
					frameWeight: uniforms.frameWeight.value,
				};
			}, PASS);
			test.info().annotations.push({
				type: "measured",
				description: JSON.stringify(result),
			});

			// mix(history, frame, weight) in linear values: 18 and 22, so the
			// mean light of the stripes (20) is kept. A blend in the
			// compressed range gives about 6 and 21, and expanding the
			// history from that range gives about 9 and 13 at 1000 times.
			const weight = result.frameWeight;
			expect(weight).toBeGreaterThan(0);
			expect(weight).toBeLessThan(1);
			for (const stripes of [result.plain, result.bright]) {
				expect(stripes.dark).toBeCloseTo(20 * (1 - weight), 2);
				expect(stripes.bright).toBeCloseTo(
					20 * (1 - weight) + 40 * weight,
					2,
				);
			}
		});
	});

	test("after a stop the HDR mean is cross-faded in, and the settled image is the one without the option", async ({
		browser,
	}) => {
		await withScene(browser, 12, "hdr", async (page) => {
			await setOption(page, true);
			const recorded = await drag(page);
			// the first frames of the mean are shown through the cross-fade,
			// the settled frame is the mean alone
			// (frames 2 to 7 of the mean of 12)
			expect(recorded.afterCrossFaded).toBeGreaterThanOrEqual(6);
			expect(recorded.lastFiltered).toBe(false);
			const on = await page.locator("#canvas").screenshot();

			await setOption(page, false);
			expectSameSettledImage(await differenceToCanvas(page, on));
		});
	});

	for (const [frames, mode] of <[number, "display" | "hdr"][]>[
		[8, "display"],
		[0, "hdr"],
	])
		test(`without an HDR mean (${frames} frames, ${mode}) the still image is drawn as without the option`, async ({
			browser,
		}) => {
			await withScene(browser, frames, mode, async (page) => {
				await setOption(page, true);
				const recorded = await drag(page);
				expect(recorded.movingFiltered).toBeGreaterThan(
					recorded.moving * 0.8,
				);
				expect(recorded.lastFiltered).toBe(false);
				const on = await page.locator("#canvas").screenshot();

				await setOption(page, false);
				expectSameSettledImage(await differenceToCanvas(page, on));
			});
		});
});
