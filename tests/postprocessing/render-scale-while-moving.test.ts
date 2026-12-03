import {type Browser, expect, type Page, test} from "@playwright/test";

import {collectErrors, openScenePage} from "../rendering-options/scene";

/**
 * SS-10762: renderScaleWhileMoving draws the frames of a moving camera at a
 * fraction of the drawing buffer and enlarges them in the last pass. The
 * canvas, the still image and screenshots keep full size.
 *
 * The page records the size of the composer's buffers at every frame the
 * viewer draws while the mouse button is down and after it was released.
 */

interface Recorded {
	/** `[buffer width, canvas width]` of every frame drawn with the button down */
	moving: [number, number][];
	/** the same for the frames after the release */
	after: [number, number][];
	/** the size of the canvas before the drag */
	canvas: [number, number];
}

const setUp = (page: Page) =>
	page.evaluate(async () => {
		const w = <any>window;
		const viewer = w.viewer;
		viewer.postProcessing.hdr = true;
		// any effect turns on the post-processing
		viewer.postProcessing.addEffect({
			type: w.SDV.POST_PROCESSING_EFFECT_TYPE.VIGNETTE,
			properties: {darkness: 0},
		});
		// a stall of the machine during a drag must not start the still
		// phase in the middle of it
		viewer.beautyRenderDelay = 400;
		w.lastFrame = performance.now();
		w.recorded = undefined;
		viewer.postRenderingCallback = (renderer: any) => {
			w.lastFrame = performance.now();
			const r = w.recorded;
			if (!r) return;
			const entry = [
				viewer.postProcessing.effectComposer.inputBuffer.width,
				renderer.getContext().drawingBufferWidth,
			];
			(r.down ? r.moving : r.after).push(entry);
		};
		await w.rendered();
	});

const setOptions = (
	page: Page,
	options: {scale?: number; filter?: "bilinear" | "bicubic"},
) =>
	page.evaluate(async (options) => {
		const w = <any>window;
		if (options.scale !== undefined)
			w.viewer.renderScaleWhileMoving = options.scale;
		if (options.filter !== undefined)
			w.viewer.renderScaleFilter = options.filter;
		await w.rendered();
	}, options);

/** Drags the camera along a fixed path and waits for the settled image. */
const drag = async (
	page: Page,
	whileMoving?: () => Promise<void>,
): Promise<Recorded> => {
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
		const w = <any>window;
		w.recorded = {
			down: true,
			moving: [],
			after: [],
			canvas: [w.viewer.canvas.width, w.viewer.canvas.height],
		};
	});
	// small steps without a pause: the camera never rests during the drag
	for (let step = 1; step <= 60; step++) {
		await page.mouse.move(x + step, y + step * 0.5);
		if (step === 30) await whileMoving?.();
	}
	await page.evaluate(() => {
		const w = <any>window;
		w.recorded.down = false;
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
		// further frame follows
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
	run: (page: Page) => Promise<void>,
) => {
	const page = await openScenePage(browser);
	try {
		const errors = collectErrors(page);
		await setUp(page);
		await run(page);
		expect(errors).toEqual([]);
	} finally {
		await page.context().close();
	}
};

/** The last pass of the composer: its name and the names of its effects. */
const lastPass = (page: Page) =>
	page.evaluate(() => {
		const passes = (<any>window).viewer.postProcessing.effectComposer
			.passes;
		const pass = passes[passes.length - 1];
		return (pass.effects ?? []).map((e: any) => e.name);
	});

test.describe("Render scale while the camera moves", () => {
	test("defaults to 1 and bilinear, is validated and clamped", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			const result = await page.evaluate(() => {
				const viewer = (<any>window).viewer;
				const initial = [
					viewer.renderScaleWhileMoving,
					viewer.renderScaleFilter,
				];
				const rejects = (set: () => void) => {
					try {
						set();
						return false;
					} catch {
						return true;
					}
				};
				const rejected = [
					rejects(() => (viewer.renderScaleWhileMoving = "0.5")),
					rejects(() => (viewer.renderScaleFilter = "lanczos")),
				];
				viewer.renderScaleWhileMoving = 0.1;
				const low = viewer.renderScaleWhileMoving;
				viewer.renderScaleWhileMoving = 3;
				const high = viewer.renderScaleWhileMoving;
				return {initial, rejected, low, high};
			});
			expect(result).toEqual({
				initial: [1, "bilinear"],
				rejected: [true, true],
				low: 0.25,
				high: 1,
			});
		});
	});

	test("scale 1 renders every frame at full size", async ({browser}) => {
		await withScene(browser, async (page) => {
			const recorded = await drag(page);
			expect(recorded.moving.length).toBeGreaterThan(5);
			for (const [buffer, canvas] of [
				...recorded.moving,
				...recorded.after,
			])
				expect(buffer).toBe(canvas);
		});
	});

	test("scale 0.5 renders the moving frames at half size and the settled frame at full size", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			await setOptions(page, {scale: 0.5});
			const recorded = await drag(page);
			expect(recorded.moving.length).toBeGreaterThan(5);
			// the first frame of the drag may still be full size, and a
			// stall may start a still phase in between
			const half = recorded.moving.filter(
				([buffer, canvas]) => buffer === Math.round(canvas * 0.5),
			);
			expect(half.length).toBeGreaterThan(recorded.moving.length * 0.8);
			// the canvas itself never changes size
			for (const [, canvas] of [...recorded.moving, ...recorded.after])
				expect(canvas).toBe(recorded.canvas[0]);
			// the still image is full size
			const last = recorded.after[recorded.after.length - 1];
			expect(last[0]).toBe(last[1]);
		});
	});

	test("a change during the drag does not start the beauty rendering at the small size", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			await setOptions(page, {scale: 0.5});
			const recorded = await drag(page, () =>
				// a request to render, then longer than beautyRenderDelay
				// with the button still down
				page.evaluate(async () => {
					(<any>window).viewer.render();
					await new Promise((r) => setTimeout(r, 1200));
				}),
			);
			// no frame of the drag, in particular none after the change, is
			// drawn full size
			expect(recorded.moving.length).toBeGreaterThan(5);
			for (const [buffer, canvas] of recorded.moving.slice(-5))
				expect(buffer).toBe(Math.round(canvas * 0.5));
			const last = recorded.after[recorded.after.length - 1];
			expect(last[0]).toBe(last[1]);
		});
	});

	test("the settled image is the one without the option, and a screenshot during the drag is full size", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			const shotSize = () =>
				page.evaluate(async () => {
					const w = <any>window;
					const url: string = w.viewer.getScreenshot();
					// read at once: the next frame of the drag is small again
					const buffer =
						w.viewer.postProcessing.effectComposer.inputBuffer
							.width;
					const image = new Image();
					image.src = url;
					await image.decode();
					return {
						image: [image.naturalWidth, image.naturalHeight],
						canvas: [w.viewer.canvas.width, w.viewer.canvas.height],
						buffer,
					};
				});

			await setOptions(page, {scale: 0.5});
			let during: Awaited<ReturnType<typeof shotSize>> | undefined;
			await drag(page, async () => {
				during = await shotSize();
			});
			expect(during!.image).toEqual(during!.canvas);
			// the frame of the screenshot was drawn at full size
			expect(during!.buffer).toBe(during!.canvas[0]);
			const on = await page.locator("#canvas").screenshot();

			await setOptions(page, {scale: 1});
			const now = await page.locator("#canvas").screenshot();
			expect(now.equals(on)).toBe(true);
		});
	});

	test("bicubic adds its pass only below scale 1, and the frames are still half size", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			await setOptions(page, {filter: "bicubic"});
			expect(await lastPass(page)).not.toContain("BicubicUpscaleEffect");

			await setOptions(page, {scale: 0.5});
			expect(await lastPass(page)).toEqual(["BicubicUpscaleEffect"]);
			const recorded = await drag(page);
			const half = recorded.moving.filter(
				([buffer, canvas]) => buffer === Math.round(canvas * 0.5),
			);
			expect(half.length).toBeGreaterThan(recorded.moving.length * 0.8);
			const last = recorded.after[recorded.after.length - 1];
			expect(last[0]).toBe(last[1]);

			await setOptions(page, {filter: "bilinear"});
			expect(await lastPass(page)).not.toContain("BicubicUpscaleEffect");
		});
	});

	test("the option survives saving and applying the viewport settings", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			const stored = await page.evaluate(() => {
				const viewer = (<any>window).viewer;
				viewer.renderScaleWhileMoving = 0.7;
				viewer.renderScaleFilter = "bicubic";
				const settings = viewer.getViewportSettings();
				return [
					settings.rendering.renderScaleWhileMoving,
					settings.rendering.renderScaleFilter,
				];
			});
			expect(stored).toEqual([0.7, "bicubic"]);
		});
	});
});
