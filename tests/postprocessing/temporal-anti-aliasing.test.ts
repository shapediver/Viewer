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
			// SS-10872: gem pixels take no history and the reflections' noise
			// is fixed while the camera moves, so the filter no longer smooths
			// them. The grain is measured on the metal alone.
			await page.evaluate(() => (<any>window).show("metal"));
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
			// the moving image is averaged over the frames (not jittered,
			// SS-10874).
			// SS-10872: with the noise fixed, the filter no longer averages
			// changing noise patterns (measured 0.84 to 0.89 of the grain
			// without the filter, below 0.8 before)
			expect(on.grain).toBeLessThan(off.grain * 0.95);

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

	// SS-10872: the light inside a gem moves differently from its surface, so
	// the filter averaged it into a smear. Gem pixels (alpha 0 in the mask)
	// take the frame alone. The blend is drawn here with fixed inputs.
	test("the resolve leaves gem pixels to the frame", async ({browser}) => {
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
				const target = () =>
					new Target(size, size, {
						type: 1015, // THREE.FloatType
						depthBuffer: false,
						minFilter: 1003, // THREE.NearestFilter
						magFilter: 1003,
					});
				/** Clears columns of `t`: `value(x)` is the colour of column x. */
				const fill = (t: any, value: (x: number) => number[]) => {
					renderer.setRenderTarget(t);
					gl.enable(gl.SCISSOR_TEST);
					for (let x = 0; x < size; x++) {
						gl.scissor(x, 0, 1, size);
						gl.clearBufferfv(gl.COLOR, 0, value(x));
					}
					gl.disable(gl.SCISSOR_TEST);
				};
				const uniforms = pass._resolveMaterial.uniforms;
				const saved = Object.fromEntries(
					[
						"tFrame",
						"tHistory",
						"tDepth",
						"tGemMask",
						"useGemMask",
					].map((name) => [name, uniforms[name].value]),
				);
				const savedMatrix = uniforms.historyClipFromClip.value.clone();
				const savedTexel = uniforms.texelSize.value.clone();

				const resolve = (useGemMask: number) => {
					const frame = target();
					const history = target();
					const depth = target();
					const mask = target();
					const output = target();
					// stripes of 0 and 40 (the history of 20 lies inside the
					// range of the neighbours), a history of 20, a depth that
					// maps every pixel onto itself, and a mask whose left half
					// is a gem (alpha 0)
					fill(frame, (x) => {
						const v = x % 2 === 0 ? 0 : 40;
						return [v, v, v, 1];
					});
					fill(history, () => [20, 20, 20, 1]);
					fill(depth, () => [0.5, 0.5, 0.5, 1]);
					fill(mask, (x) => [1, 1, 1, x < size / 2 ? 0 : 1]);

					uniforms.tFrame.value = frame.texture;
					uniforms.tHistory.value = history.texture;
					uniforms.tDepth.value = depth.texture;
					uniforms.tGemMask.value = mask.texture;
					uniforms.useGemMask.value = useGemMask;
					uniforms.texelSize.value.set(1 / size, 1 / size);
					uniforms.historyClipFromClip.value.identity();
					const previousMaterial = pass.fullscreenMaterial;
					pass.fullscreenMaterial = pass._resolveMaterial;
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
					[frame, history, depth, mask, output].forEach((t) =>
						t.dispose(),
					);
					const at = (x: number) => pixels[(3 * size + x) * 4];
					// columns 1 and 2 lie in the gem half (1 bright, 2 dark),
					// 5 and 6 in the other half (5 bright, 6 dark), all away
					// from the clamped texture border
					return {
						gemBright: at(1),
						gemDark: at(2),
						otherBright: at(5),
						otherDark: at(6),
					};
				};
				const withMask = resolve(1);
				const withoutMask = resolve(0);
				for (const name in saved) uniforms[name].value = saved[name];
				uniforms.historyClipFromClip.value.copy(savedMatrix);
				uniforms.texelSize.value.copy(savedTexel);
				return {
					withMask,
					withoutMask,
					frameWeight: uniforms.frameWeight.value,
				};
			}, PASS);
			test.info().annotations.push({
				type: "measured",
				description: JSON.stringify(result),
			});

			const weight = result.frameWeight;
			expect(weight).toBeGreaterThan(0);
			expect(weight).toBeLessThan(1);
			const dark = 20 * (1 - weight);
			const bright = 20 * (1 - weight) + 40 * weight;
			// gem pixels: the frame as it is, no history
			expect(result.withMask.gemDark).toBeCloseTo(0, 4);
			expect(result.withMask.gemBright).toBeCloseTo(40, 4);
			// the other pixels are blended
			expect(result.withMask.otherDark).toBeCloseTo(dark, 2);
			expect(result.withMask.otherBright).toBeCloseTo(bright, 2);
			// without the mask the same pixels are all blended
			expect(result.withoutMask.gemDark).toBeCloseTo(dark, 2);
			expect(result.withoutMask.gemBright).toBeCloseTo(bright, 2);
			expect(result.withoutMask.otherDark).toBeCloseTo(dark, 2);
			expect(result.withoutMask.otherBright).toBeCloseTo(bright, 2);
		});
	});

	interface FrameLog {
		/** the mouse button was down */
		down: boolean;
		/** the frame went through the filter */
		filtered: boolean;
		/** what ran in the frame, in order: the filter pass starting, the AO normal pass drawing, the gem mask the filter got */
		/** the gem pixels of the GemMaskPass mask: count and bounding box */
		signature?: string;
		events: {
			type: "draw" | "taa" | "ao" | "provider";
			/** provider: name of the returned texture */
			name?: string | null;
			/** provider: the texture is the normal target of the AO */
			aoNormals?: boolean;
			/** provider: the useGemMask uniform at the time of the return */
			use?: number;
		}[];
	}

	/**
	 * Records every frame (use after the effects and the option are set, once
	 * per page): the order of the filter pass starting, the draws of the AO
	 * normal pass and the returns of the filter's gem mask provider. The
	 * provider, the pass and the normal pass are wrapped in place, the
	 * original is still called. `maskStats` holds, of the last moving frame
	 * whose mask was drawn by the GemMaskPass, the number of pixels with
	 * alpha 0 and with alpha 255 and the number of all pixels.
	 */
	const recordFrames = (page: Page) =>
		page.evaluate(() => {
			const w = <any>window;
			const composer = w.viewer.postProcessing.effectComposer;
			const pass = w.temporalPass();
			// the AO that leaves gems out: the "shading" one is held by its
			// pass, a composited one by its effect pass
			const ao =
				composer.passes.find((p: any) => p.name === "AOShadingPass")
					?.effect ??
				composer.passes
					.flatMap((p: any) => p.effects ?? [])
					.find((e: any) => e.normalPass);
			w.frames = [];
			w.maskStats = undefined;
			let events: any[] = [];

			// a frame may draw the composer several times (reflections that
			// have no previous frame yet)
			const composerRender = composer.render;
			composer.render = function (...args: any[]) {
				events.push({type: "draw"});
				return composerRender.apply(this, args);
			};
			const render = pass.render;
			pass.render = function (...args: any[]) {
				events.push({type: "taa"});
				return render.apply(this, args);
			};
			const provider = pass._gemMaskProvider;
			pass._gemMaskProvider = (...args: any[]) => {
				const texture = provider(...args);
				events.push({
					type: "provider",
					name: texture?.name ?? null,
					aoNormals: !!texture && texture === ao?.normalPass?.texture,
					use: 1,
				});
				w.lastMask = texture;
				return texture;
			};
			if (ao?.normalPass) {
				const normalRender = ao.normalPass.render;
				ao.normalPass.render = function (...args: any[]) {
					events.push({type: "ao"});
					return normalRender.apply(this, args);
				};
			}

			const previous = w.viewer.postRenderingCallback;
			w.viewer.postRenderingCallback = (...args: any[]) => {
				previous(...args);
				// events of frames before the recording must not leak into it
				const current = events;
				events = [];
				if (!w.recorded) return;
				const renderer = args[0];
				const uniforms = pass._resolveMaterial.uniforms;
				for (const e of current)
					if (e.type === "provider")
						e.use = uniforms.useGemMask.value;
				const frame: any = {
					down: w.recorded.down,
					filtered: pass.filtered === true,
					events: current,
				};
				w.frames.push(frame);
				const texture = uniforms.tGemMask.value;
				if (!w.recorded.down || texture?.name !== "GemMaskPass.Target")
					return;
				// the mask has just been drawn for this frame: read it
				// through a framebuffer around its texture
				const gl = renderer.getContext();
				const {width, height} = uniforms.tFrame.value.image;
				const pixels = new Uint8Array(width * height * 4);
				const framebuffer = gl.createFramebuffer();
				gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
				gl.framebufferTexture2D(
					gl.FRAMEBUFFER,
					gl.COLOR_ATTACHMENT0,
					gl.TEXTURE_2D,
					renderer.properties.get(texture).__webglTexture,
					0,
				);
				gl.readPixels(
					0,
					0,
					width,
					height,
					gl.RGBA,
					gl.UNSIGNED_BYTE,
					pixels,
				);
				gl.bindFramebuffer(gl.FRAMEBUFFER, null);
				gl.deleteFramebuffer(framebuffer);
				let gem = 0;
				let other = 0;
				let minX = width;
				let maxX = -1;
				let minY = height;
				let maxY = -1;
				for (let i = 3; i < pixels.length; i += 4) {
					if (pixels[i] === 0) {
						gem++;
						const p = (i - 3) / 4;
						const x = p % width;
						const y = Math.floor(p / width);
						if (x < minX) minX = x;
						if (x > maxX) maxX = x;
						if (y < minY) minY = y;
						if (y > maxY) maxY = y;
					} else if (pixels[i] === 255) other++;
				}
				// the gem's pixel count and bounding box
				frame.signature = [gem, minX, maxX, minY, maxY].join(",");
				w.maskStats = {gem, other, all: width * height};
			};
		});

	const readFrames = (page: Page) =>
		page.evaluate(() => {
			const w = <any>window;
			return {
				frames: <FrameLog[]>w.frames,
				stats: <{gem: number; other: number; all: number} | undefined>(
					w.maskStats
				),
			};
		});

	/** The filtered frames drawn with the button down, without the first. */
	const movingFrames = (frames: FrameLog[]) => {
		const moving = frames.filter((f) => f.down && f.filtered).slice(1);
		expect(moving.length).toBeGreaterThan(5);
		return moving;
	};

	const count = (frame: FrameLog, type: string) =>
		frame.events.filter((e) => e.type === type).length;
	const index = (frame: FrameLog, type: string) =>
		frame.events.findIndex((e) => e.type === type);

	/**
	 * A frame that has no previous frame to reflect is drawn several times
	 * (the composer renders again with the same noise, see
	 * `PostProcessingManager.renderComposer`), and only the last draw is kept
	 * by the filter. The events of that last draw: everything after the second
	 * to last provider return.
	 */
	const lastDraw = (frame: FrameLog): FrameLog => {
		const returns = frame.events
			.map((e, i) => (e.type === "provider" ? i : -1))
			.filter((i) => i >= 0);
		return returns.length < 2
			? frame
			: {
					...frame,
					events: frame.events.slice(returns[returns.length - 2] + 1),
				};
	};

	/**
	 * No frame asked the provider twice, and at least 80% of the moving frames
	 * (a stall of the machine may start a still phase or drop the history in
	 * between) asked it once and got `name`.
	 *
	 * @returns the moving frames that asked it
	 */
	const expectMask = (frames: FrameLog[], name: string | null) => {
		const moving = movingFrames(frames);
		// one call per draw of the filter
		for (const frame of moving)
			expect(count(frame, "provider")).toBeLessThanOrEqual(
				count(frame, "taa"),
			);
		const asked = moving
			.map(lastDraw)
			.filter((f) => count(f, "provider") === 1);
		expect(asked.length).toBeGreaterThan(moving.length * 0.8);
		for (const frame of asked) {
			const provided = frame.events[index(frame, "provider")];
			expect(provided.name).toBe(name);
			expect(provided.use).toBe(name ? 1 : 0);
		}
		return asked;
	};

	const addAO = (page: Page, properties: object) =>
		page.evaluate(async (properties) => {
			const w = <any>window;
			w.viewer.postProcessing.addEffect({
				type: w.SDV.POST_PROCESSING_EFFECT_TYPE.SSAO,
				properties,
			});
			await w.rendered();
		}, properties);

	// SS-10872: while the camera moves, the filter takes the gem mask of the
	// current frame. Without an AO that leaves gems out, the GemMaskPass draws
	// it; the AO that leaves gems out already holds it.
	test("moving frames get the gem mask of the current frame from the GemMaskPass", async ({
		browser,
	}) => {
		await withScene(browser, 8, "hdr", async (page) => {
			await setOption(page, true);
			await recordFrames(page);
			await drag(page);
			const {frames, stats} = await readFrames(page);
			expectMask(frames, "GemMaskPass.Target");
			// the mask follows the gem on screen: the drag orbits the camera, so
			// the gem's pixels (count and bounding box) differ between the
			// first and the last moving frame
			const signatures = frames
				.filter((f) => f.down && f.filtered && f.signature)
				.map((f) => f.signature);
			expect(signatures.length).toBeGreaterThan(5);
			expect(signatures[signatures.length - 1]).not.toBe(signatures[0]);
			// the gem is a small part of the view: some pixels alpha 0, most 255
			expect(stats).toBeDefined();
			expect(stats!.gem).toBeGreaterThan(0);
			expect(stats!.other).toBeGreaterThan(stats!.all * 0.5);
			expect(stats!.gem + stats!.other).toBe(stats!.all);
		});
	});

	// SS-10872: the shading AO draws its normals before the scene, so the
	// filter reads the normal target of this frame, and nothing is drawn twice.
	test("moving frames take the gem mask of the shading AO when it leaves gems out", async ({
		browser,
	}) => {
		await withScene(browser, 8, "hdr", async (page) => {
			// the AO is drawn while the camera moves (the default)
			await page.evaluate(() => {
				(<any>window).viewer.ambientOcclusionWhileMoving = true;
			});
			await addAO(page, {mode: "shading", excludeGems: true});
			await setOption(page, true);
			await recordFrames(page);
			await drag(page);
			const {frames, stats} = await readFrames(page);
			for (const frame of expectMask(frames, "NormalPass.Target")) {
				expect(frame.events[index(frame, "provider")].aoNormals).toBe(
					true,
				);
				// drawn in this frame, before the filter
				expect(count(frame, "ao")).toBe(1);
				expect(index(frame, "ao")).toBeLessThan(index(frame, "taa"));
			}
			// the GemMaskPass drew nothing
			expect(stats).toBeUndefined();
		});
	});

	// SS-10872: a composited AO runs after the filter, so the filter makes it
	// draw its normals early and its own update must not draw them again. The
	// skip must not carry over to the still frames.
	test("moving frames take the gem mask of a composited AO, drawn once and early", async ({
		browser,
	}) => {
		await withScene(browser, 8, "hdr", async (page) => {
			// no mode: the AO is composited
			await addAO(page, {excludeGems: true});
			await setOption(page, true);
			await recordFrames(page);
			await drag(page);
			const {frames, stats} = await readFrames(page);
			for (const frame of expectMask(frames, "NormalPass.Target")) {
				expect(frame.events[index(frame, "provider")].aoNormals).toBe(
					true,
				);
				// one draw in the frame, before the filter resolves
				expect(count(frame, "ao")).toBe(1);
				expect(index(frame, "ao")).toBeLessThan(
					index(frame, "provider"),
				);
			}
			// the still frames after the stop draw the normals once per draw of
			// the composer
			const still = frames.filter((f) => !f.down);
			expect(still.length).toBeGreaterThan(2);
			for (const frame of still) {
				expect(count(frame, "draw")).toBeGreaterThan(0);
				expect(count(frame, "ao")).toBe(count(frame, "draw"));
			}
			expect(stats).toBeUndefined();
		});
	});

	// SS-10872: an AO that is suspended while moving holds no mask of the
	// frame, so the GemMaskPass draws it.
	test("moving frames use the GemMaskPass when the shading AO is suspended", async ({
		browser,
	}) => {
		await withScene(browser, 8, "hdr", async (page) => {
			await page.evaluate(() => {
				(<any>window).viewer.ambientOcclusionWhileMoving = false;
			});
			await addAO(page, {mode: "shading", excludeGems: true});
			await setOption(page, true);
			await recordFrames(page);
			await drag(page);
			const {frames, stats} = await readFrames(page);
			expectMask(frames, "GemMaskPass.Target");
			expect(stats).toBeDefined();
			expect(stats!.gem).toBeGreaterThan(0);
		});
	});

	// SS-10872: a composited AO that keeps the gems (no excludeGems) has no
	// gem mask, and one that is suspended while moving holds none of this
	// frame: the GemMaskPass draws it.
	for (const [label, properties, whileMoving] of <
		[string, object, boolean][]
	>[
		["without excludeGems", {}, true],
		[
			"with excludeGems, suspended while moving",
			{excludeGems: true},
			false,
		],
	])
		test(`moving frames use the GemMaskPass with a composited AO ${label}`, async ({
			browser,
		}) => {
			await withScene(browser, 8, "hdr", async (page) => {
				await page.evaluate((whileMoving) => {
					(<any>window).viewer.ambientOcclusionWhileMoving =
						whileMoving;
				}, whileMoving);
				await addAO(page, properties);
				await setOption(page, true);
				await recordFrames(page);
				await drag(page);
				const {frames, stats} = await readFrames(page);
				expectMask(frames, "GemMaskPass.Target");
				expect(stats).toBeDefined();
				expect(stats!.gem).toBeGreaterThan(0);
			});
		});

	test("moving frames of a scene without gems use no gem mask", async ({
		browser,
	}) => {
		await withScene(browser, 8, "hdr", async (page) => {
			await page.evaluate(() => (<any>window).show("metal"));
			await setOption(page, true);
			await recordFrames(page);
			await drag(page);
			const {frames, stats} = await readFrames(page);
			expectMask(frames, null);
			expect(stats).toBeUndefined();
		});
	});

	// SS-10872: the reflections' noise stepped on every moving frame, which
	// showed as grain. It stays fixed while the camera moves and steps again in
	// the still frames, which the HDR mean averages.
	test("the reflection noise is fixed while moving and steps in still frames", async ({
		browser,
	}) => {
		await withScene(browser, 8, "hdr", async (page) => {
			await page.evaluate(() => {
				const w = <any>window;
				w.noiseLog = [];
				const previous = w.viewer.postRenderingCallback;
				w.viewer.postRenderingCallback = (...args: any[]) => {
					previous(...args);
					if (!w.recorded) return;
					// the uniform of the materials, held by the SSR passes
					const pass =
						w.viewer.postProcessing.effectComposer.passes.find(
							(p: any) => p.name === "SSRPreparePass",
						);
					w.noiseLog.push({
						down: w.recorded.down,
						noise: pass._uniforms.sdvSSRNoise.value,
						fixed: pass._effect.fixedNoise,
					});
				};
			});
			await drag(page);
			const log: {down: boolean; noise: number; fixed: boolean}[] =
				await page.evaluate(() => (<any>window).noiseLog);
			const moving = log.filter((e) => e.down);
			const still = log.filter((e) => !e.down);
			expect(moving.length).toBeGreaterThan(5);
			// the first frames of the drag may come before the camera counts as
			// moving; from the first frame on that counts, the SSR effect keeps
			// its noise and the noise does not change. How many frames come
			// first depends on the timing of the drag (up to 5 seen on a GPU),
			// and a stall mid-drag can start the still frames for a moment, so
			// the check runs per run of consecutive fixed frames.
			const runs: (typeof moving)[] = [];
			let run: typeof moving = [];
			for (const e of moving) {
				if (e.fixed) run.push(e);
				else if (run.length > 0) {
					runs.push(run);
					run = [];
				}
			}
			if (run.length > 0) runs.push(run);
			for (const r of runs)
				expect(new Set(r.map((e) => e.noise)).size).toBe(1);
			const fixedCount = moving.filter((e) => e.fixed).length;
			expect(fixedCount).toBeGreaterThan(moving.length * 0.8 - 5);
			expect(
				Math.max(0, ...runs.map((r) => r.length)),
			).toBeGreaterThanOrEqual(5);
			// after the release the camera still glides and counts as moving
			// until the beauty rendering starts: some fixed frames, then only
			// frames that step the noise
			const firstStepping = still.findIndex((e) => !e.fixed);
			expect(firstStepping).toBeGreaterThanOrEqual(0);
			const stepping = still.slice(firstStepping);
			expect(stepping.length).toBeGreaterThanOrEqual(2);
			for (const e of stepping) expect(e.fixed).toBe(false);
			for (let i = 1; i < stepping.length; i++)
				expect(stepping[i].noise).not.toBe(stepping[i - 1].noise);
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
