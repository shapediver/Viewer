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

type Filter = "bilinear" | "bicubic" | "sharp";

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
	options: {
		scale?: number;
		/** renderScaleWhileMovingMin */
		min?: number;
		filter?: Filter;
		taa?: boolean;
		/** frames of the still image, averaged after the stop */
		accumulation?: number;
		/** anti-aliasing technique of the post-processing */
		technique?: string;
		/** where the frames of the still image are averaged, after `accumulation` */
		mode?: "display" | "hdr";
	},
) =>
	page.evaluate(async (options) => {
		const w = <any>window;
		if (options.technique !== undefined)
			w.viewer.postProcessing.antiAliasingTechnique = options.technique;
		if (options.scale !== undefined)
			w.viewer.renderScaleWhileMoving = options.scale;
		if (options.min !== undefined)
			w.viewer.renderScaleWhileMovingMin = options.min;
		if (options.filter !== undefined)
			w.viewer.renderScaleFilter = options.filter;
		if (options.taa !== undefined)
			w.viewer.postProcessing.temporalAntiAliasing = options.taa;
		if (options.accumulation !== undefined) {
			w.viewer.accumulationMode = "hdr";
			w.viewer.accumulationFrames = options.accumulation;
		}
		if (options.mode !== undefined)
			w.viewer.accumulationMode = options.mode;
		await w.rendered();
	}, options);

/** One frame the viewer drew, see {@link recordFrames}. */
interface Frame {
	/** drawn with the button down */
	down: boolean;
	/** width of the composer's buffers and of the canvas */
	buffer: number;
	canvas: number;
	/** mean absolute difference (0 to 255) to the frame before, null for the first */
	diff: number | null;
	/** mean absolute Laplacian of the luma: how much fine detail the frame shows */
	sharpness: number;
	/** the temporal pass held an image of the frames before at this frame */
	hadHistory: boolean;
	/** the share of the sharpening the frame still shows (0 to 1) */
	weight: number;
	/** the temporal pass filtered or cross-faded the frame (false: pass-through) */
	filtered: boolean;
	/** the last pass (the upscale pass) drew the frame instead of copying it */
	upscaleRan: boolean;
	/** the `sharpness` uniform of the upscale effect at this frame (0 without one) */
	sharpUniform: number;
	/** on-screen width of the green points in pixels, see {@link addPoint} */
	point: number;
}

/**
 * Reads the canvas after every frame the viewer draws (the canvas is only
 * readable inside the frame) and keeps its numbers in `window.frameLog`, from
 * {@link startFrames} to {@link takeFrames}.
 */
const recordFrames = (page: Page) =>
	page.evaluate(() => {
		const w = <any>window;
		const viewer = w.viewer;
		const previous = viewer.postRenderingCallback;
		const copy = document.createElement("canvas");
		const context = copy.getContext("2d", {willReadFrequently: true})!;
		let last: Float32Array | undefined;
		w.startFrames = () => {
			w.frameLog = [];
			last = undefined;
		};
		w.takeFrames = () => {
			const frames = w.frameLog;
			w.frameLog = undefined;
			return frames;
		};
		/** The numbers of the canvas as it is now. */
		const readCanvas = (track: boolean) => {
			const width = viewer.canvas.width;
			const height = viewer.canvas.height;
			copy.width = width;
			copy.height = height;
			context.drawImage(viewer.canvas, 0, 0);
			const data = context.getImageData(0, 0, width, height).data;
			const luma = new Float32Array(width * height);
			let green = 0;
			let peak = 0;
			for (let i = 0; i < luma.length; i++) {
				const r = data[i * 4];
				const g = data[i * 4 + 1];
				const b = data[i * 4 + 2];
				luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
				const g2 = Math.max(0, g - Math.max(r, b));
				green += g2;
				peak = Math.max(peak, g2);
			}
			let sharpness = 0;
			for (let y = 1; y < height - 1; y++)
				for (let x = 1; x < width - 1; x++) {
					const i = y * width + x;
					sharpness += Math.abs(
						4 * luma[i] -
							luma[i - 1] -
							luma[i + 1] -
							luma[i - width] -
							luma[i + width],
					);
				}
			let diff: number | null = null;
			if (last && last.length === luma.length) {
				diff = 0;
				for (let i = 0; i < luma.length; i++)
					diff += Math.abs(luma[i] - last[i]);
				diff /= luma.length;
			}
			if (track) last = luma;
			else (w.grabbedLumas ??= []).push(luma);
			return {
				diff,
				sharpness: sharpness / ((width - 2) * (height - 2)),
				// a square point of n pixels sums to n * n * peak, blur keeps it
				point: peak > 0 ? Math.sqrt(green / peak) : 0,
			};
		};
		viewer.postRenderingCallback = (...args: unknown[]) => {
			previous(...args);
			if (w.grab) {
				w.grab = false;
				w.grabbed = {
					buffer: viewer.postProcessing.effectComposer.inputBuffer
						.width,
					canvas: viewer.canvas.width,
					...readCanvas(false),
				};
			}
			if (!w.frameLog) return;
			const pass = viewer.postProcessing.effectComposer.passes.find(
				(p: any) => p.name === "TemporalAntiAliasingPass",
			);
			const passes = viewer.postProcessing.effectComposer.passes;
			const last = passes[passes.length - 1];
			const upscale = (last?.effects ?? []).find(
				(e: any) => e.name === "BicubicUpscaleEffect",
			);
			w.frameLog.push({
				down: !!w.recorded?.down,
				buffer: viewer.postProcessing.effectComposer.inputBuffer.width,
				canvas: viewer.canvas.width,
				hadHistory: pass?._hadHistory === true,
				weight: pass?.sharpenWeight ?? 0,
				filtered: pass?.filtered === true,
				// a pass that is skipped leaves needsSwap off
				upscaleRan: !!upscale && last.needsSwap === true,
				sharpUniform: upscale?.uniforms.get("sharpness").value ?? 0,
				...readCanvas(true),
			});
		};
	});

const startFrames = (page: Page) =>
	page.evaluate(() => (<any>window).startFrames());

const takeFrames = (page: Page): Promise<Frame[]> =>
	page.evaluate(() => (<any>window).takeFrames());

/**
 * The largest change between two frames from the switch to full size on: from
 * the first full-size frame after the last small one (the whole stop when no
 * frame was small). The change of the last moving frames is not the stop.
 */
const stopJump = (frames: Frame[]) => {
	const lastSmall = frames.map((f) => f.buffer < f.canvas).lastIndexOf(true);
	const from =
		lastSmall >= 0 ? lastSmall + 1 : frames.findIndex((f) => !f.down);
	return Math.max(
		...frames
			.slice(from)
			.filter((f) => f.diff !== null)
			.map((f) => f.diff!),
	);
};

/**
 * How far the last frame {@link movingFrame} grabbed goes beyond the range of
 * the 5x5 neighbourhood of the same pixel in the frame grabbed before it: the
 * mean over the pixels of the excess over the maximum or below the minimum of
 * the luma (0 to 255). The mean, not the largest excess: the frames differ by
 * noise of single pixels (sparkles) that the largest excess only measures.
 */
const overshoot = (page: Page) =>
	page.evaluate(() => {
		const w = <any>window;
		const lumas: Float32Array[] = w.grabbedLumas;
		const x = lumas[lumas.length - 1];
		const y = lumas[lumas.length - 2];
		const width = w.viewer.canvas.width;
		const height = w.viewer.canvas.height;
		const radius = 2;
		let sum = 0;
		for (let j = radius; j < height - radius; j++)
			for (let i = radius; i < width - radius; i++) {
				let max = -Infinity;
				let min = Infinity;
				for (let dj = -radius; dj <= radius; dj++)
					for (let di = -radius; di <= radius; di++) {
						const v = y[(j + dj) * width + i + di];
						max = Math.max(max, v);
						min = Math.min(min, v);
					}
				const v = x[j * width + i];
				sum += Math.max(0, v - max) + Math.max(0, min - v);
			}
		return sum / (width * height);
	});

/**
 * Draws one more frame during the drag and returns its numbers. The camera
 * rests on the spot for it, so it is still a frame of the moving camera.
 */
const movingFrame = (page: Page) =>
	page.evaluate(async () => {
		const w = <any>window;
		await new Promise((r) => setTimeout(r, 100));
		w.grabbed = undefined;
		w.grab = true;
		w.viewer.render();
		while (!w.grabbed) await new Promise((r) => setTimeout(r, 20));
		return w.grabbed;
	});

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

const toDataUrl = (png: Buffer) =>
	"data:image/png;base64," + png.toString("base64");

/** The largest difference of a colour channel (0 to 255) of two images. */
const largestDifference = (page: Page, a: string, b: string) =>
	page.evaluate(
		async ([a, b]) => {
			const load = async (url: string) => {
				const img = new Image();
				img.src = url;
				await img.decode();
				const c = document.createElement("canvas");
				c.width = img.width;
				c.height = img.height;
				const x = c.getContext("2d")!;
				x.drawImage(img, 0, 0);
				return x.getImageData(0, 0, c.width, c.height).data;
			};
			const x = await load(a);
			const y = await load(b);
			if (x.length !== y.length) return Infinity;
			let max = 0;
			for (let i = 0; i < x.length; i++)
				max = Math.max(max, Math.abs(x[i] - y[i]));
			return max;
		},
		[a, b],
	);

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

/**
 * SS-10785: replaces the ring with one green square point of 10 pixels that
 * keeps its size on screen (no size attenuation). With `ownSize` the material
 * has its own size (a factor of the point size) and the point is created after
 * the viewport applied the point size, as a model loaded later is.
 */
const addPoint = async (page: Page, ownSize?: number) => {
	// the viewport applies the point size to its materials when the canvas
	// is resized
	const applyPointSize = async () => {
		await page.setViewportSize({width: 641, height: 480});
		await page.evaluate(() => new Promise((r) => setTimeout(r, 1000)));
		await page.setViewportSize({width: 640, height: 480});
		await page.evaluate(() => new Promise((r) => setTimeout(r, 1000)));
	};
	if (ownSize !== undefined) {
		await page.evaluate(() => {
			(<any>window).viewer.pointSize = 22.5;
		});
		await applyPointSize();
	}
	await page.evaluate(async (ownSize) => {
		const w = <any>window;
		const SDV = w.SDV;
		const hide = (node: any) => {
			node.visible = false;
			node.children.forEach(hide);
		};
		SDV.sceneTree.root.children.forEach(hide);
		const geometry = new SDV.GeometryData(
			new SDV.PrimitiveData({
				POSITION: new SDV.AttributeData(
					new Float32Array([0, 0, 0]),
					3,
					12,
					0,
					4,
					false,
					1,
					[0, 0, 0],
					[0, 0, 0],
				),
			}),
			SDV.PRIMITIVE_MODE.POINTS,
		);
		geometry.material = new SDV.MaterialPointData({
			color: "#00ff00",
			sizeAttenuation: false,
			...(ownSize !== undefined ? {size: ownSize} : {}),
		});
		const node = new SDV.TreeNode("point");
		node.data.push(geometry);
		SDV.sceneTree.addNode(node);
		// the point is 10 pixels at the height of this viewport (480 of 1080)
		w.viewer.pointSize = 22.5;
		SDV.sceneTree.root.updateVersion();
		const before = w.lastFrame;
		w.viewer.render();
		while (w.lastFrame === before)
			await new Promise((r) => setTimeout(r, 50));
		await new Promise((r) => setTimeout(r, 500));
	}, ownSize);
	if (ownSize === undefined) await applyPointSize();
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

	test("renderScaleWhileMovingMin defaults to 1, is validated and clamped", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			const result = await page.evaluate(() => {
				const viewer = (<any>window).viewer;
				const initial = viewer.renderScaleWhileMovingMin;
				let rejected = false;
				try {
					viewer.renderScaleWhileMovingMin = "0.5";
				} catch {
					rejected = true;
				}
				viewer.renderScaleWhileMovingMin = 0.1;
				const low = viewer.renderScaleWhileMovingMin;
				viewer.renderScaleWhileMovingMin = 3;
				const high = viewer.renderScaleWhileMovingMin;
				return {initial, rejected, low, high};
			});
			expect(result).toEqual({
				initial: 1,
				rejected: true,
				low: 0.25,
				high: 1,
			});
		});
	});

	// SS-10743: each frame is held 30 ms, slower than the 22 ms limit
	for (const min of [0.5, 1])
		test(`slow moving frames step the scale down to renderScaleWhileMovingMin ${min}`, async ({
			browser,
		}) => {
			await withScene(browser, async (page) => {
				await setOptions(page, {scale: 0.7});
				const canvas = await page.evaluate(async (min) => {
					const w = <any>window;
					const viewer = w.viewer;
					viewer.renderScaleWhileMovingMin = min;
					// cheap frames, also on a software renderer (the drag of
					// `drag` needs still frames, which it does not draw)
					viewer.maximumRenderingSize = {width: 64, height: 48};
					await w.rendered();
					viewer.preRenderingCallback = () => {
						const end = performance.now() + 30;
						while (performance.now() < end);
					};
					w.recorded = {down: true, moving: [], after: []};
					return viewer.canvas.width;
				}, min);
				const box = (await page.locator("#canvas").boundingBox())!;
				const x = box.x + box.width / 2;
				const y = box.y + box.height / 2;
				await page.mouse.move(x, y);
				await page.mouse.down();
				// small steps without a pause: the camera never rests
				for (let step = 1; step <= 60; step++)
					await page.mouse.move(x + step, y + step * 0.5);
				const widths = await page.evaluate(() => {
					const w = <any>window;
					w.recorded.down = false;
					w.viewer.preRenderingCallback = () => {};
					return w.recorded.moving.map(
						([buffer]: number[]) => buffer,
					);
				});
				await page.mouse.up();
				// one decision reaches 0.5 (the first step jumps), after
				// more than 20 moving frames in total
				expect(widths.length).toBeGreaterThan(20);
				const lowest = Math.round(canvas * Math.min(min, 0.7));
				// never below the minimum, and it reaches it
				for (const width of widths)
					expect(width).toBeGreaterThanOrEqual(lowest);
				expect(widths[widths.length - 1]).toBe(lowest);
			});
		});

	// SS-10881: scale 1 with a lower minimum adapts: each move starts at full
	// size, the first step down jumps to the scale the frame time asks for
	test("renderScaleWhileMoving 1: slow moving frames step the scale down to renderScaleWhileMovingMin 0.5, and the frames after the stop are full size (SS-10881)", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			await setOptions(page, {scale: 1});
			await page.evaluate(async () => {
				const w = <any>window;
				const viewer = w.viewer;
				viewer.renderScaleWhileMovingMin = 0.5;
				// cheap frames, also on a software renderer
				viewer.maximumRenderingSize = {width: 64, height: 48};
				await w.rendered();
			});
			const box = (await page.locator("#canvas").boundingBox())!;
			const x = box.x + box.width / 2;
			const y = box.y + box.height / 2;
			// one drag with every frame held 30 ms, slower than the 22 ms limit
			const slowDrag = async () => {
				await page.evaluate(() => {
					const w = <any>window;
					w.viewer.preRenderingCallback = () => {
						const end = performance.now() + 30;
						while (performance.now() < end);
					};
					w.recorded = {down: true, moving: [], after: []};
				});
				await page.mouse.move(x, y);
				await page.mouse.down();
				// small steps without a pause: the camera never rests
				for (let step = 1; step <= 60; step++)
					await page.mouse.move(x + step, y + step * 0.5);
				const moving = await page.evaluate(() => {
					const w = <any>window;
					w.recorded.down = false;
					w.viewer.preRenderingCallback = () => {};
					// the number of frames recorded when the camera ended (the
					// last CAMERA_END counts: a stall can send one mid-drag)
					w.cameraEndIndex = -1;
					w.SDV.addListener(w.SDV.EVENTTYPE.CAMERA.CAMERA_END, () => {
						w.cameraEndIndex =
							w.recorded.moving.length + w.recorded.after.length;
					});
					return w.recorded.moving as [number, number][];
				});
				await page.mouse.up();
				// the frames after the stop, until no further frame follows
				const after = await page.evaluate(async () => {
					const w = <any>window;
					await new Promise<void>((resolve) => {
						const check = () =>
							performance.now() - w.lastFrame > 1000
								? resolve()
								: setTimeout(check, 100);
						check();
					});
					return {
						after: w.recorded.after as [number, number][],
						endIndex: w.cameraEndIndex as number,
					};
				});
				return {moving, after: after.after, endIndex: after.endIndex};
			};
			const {moving, after, endIndex} = await slowDrag();

			// 2 skipped frames + 3 decisions of 8 moving frames each
			expect(moving.length).toBeGreaterThan(26);
			const canvas = moving[0][1];
			const at = (scale: number) => Math.round(canvas * scale);
			const widths = moving.map(([buffer]) => buffer);
			// the move starts at full size
			expect(widths[0]).toBe(canvas);
			// never below the minimum, and it reaches it
			for (const width of widths)
				expect(width).toBeGreaterThanOrEqual(at(0.5));
			expect(widths[widths.length - 1]).toBe(at(0.5));
			// the first step down skips at least one 0.1 step (it jumps to
			// the scale the frame time asks for; the frame time comes from
			// the animation frame timestamps, so the exact value depends
			// on the refresh rate) and stays in range
			const firstChange = widths.findIndex((width) => width !== canvas);
			expect(firstChange).toBeGreaterThan(0);
			// frames of 30 ms or more ask for 0.7 at most
			expect(widths[firstChange]).toBeLessThanOrEqual(at(0.7));
			expect(widths[firstChange]).toBeGreaterThanOrEqual(at(0.5));
			expect(widths).not.toContain(at(0.9));
			// every frame from the camera end on is full size (the camera
			// keeps moving with damping after the release, so the frames
			// before CAMERA_END may still be small)
			const all = [...moving, ...after];
			expect(endIndex).toBeGreaterThan(0);
			const stop = all.slice(endIndex);
			expect(stop.length).toBeGreaterThan(0);
			for (const [buffer, size] of stop) expect(buffer).toBe(size);
			// a second move starts at full size again
			const second = await slowDrag();
			expect(second.moving.length).toBeGreaterThan(0);
			expect(second.moving[0][0]).toBe(second.moving[0][1]);
		});
	});

	test("renderScaleWhileMoving 1 with a lower min: fast moving frames stay full size and are neither upscaled nor sharpened (SS-10881)", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			await recordFrames(page);
			await setOptions(page, {
				scale: 1,
				filter: "sharp",
				taa: true,
				accumulation: 16,
			});
			await page.evaluate(async () => {
				const w = <any>window;
				w.viewer.renderScaleWhileMovingMin = 0.5;
				// recordFrames reads the whole canvas at every frame: a small
				// drawing buffer keeps the frames fast enough for full size
				w.viewer.maximumRenderingSize = {width: 160, height: 120};
				await w.rendered();
			});
			// the pass stays in the chain at scale 1 with a lower minimum
			expect(await lastPass(page)).toContain("BicubicUpscaleEffect");
			await startFrames(page);
			await drag(page);
			const frames = await takeFrames(page);
			const moving = frames.filter((f) => f.down);
			expect(moving.length).toBeGreaterThan(5);
			// the move starts at full size on any machine
			expect(moving[0].buffer).toBe(moving[0].canvas);
			// on a slow machine the scale may legitimately step down
			test.skip(
				frames.some((f) => f.buffer < f.canvas),
				"a moving frame was small: the machine is too slow for full size",
			);
			// a movement without small frames is never upscaled or sharpened,
			// also after the stop
			for (const frame of frames) {
				expect(frame.buffer).toBe(frame.canvas);
				expect(frame.upscaleRan).toBe(false);
				expect(frame.sharpUniform).toBe(0);
			}
		});
	});

	test("renderScaleWhileMoving 1: after a move whose last frames were small, the frames after the stop are sharpened (SS-10881)", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			await recordFrames(page);
			await setOptions(page, {
				scale: 1,
				filter: "sharp",
				taa: true,
				accumulation: 16,
			});
			await page.evaluate(async () => {
				const w = <any>window;
				const viewer = w.viewer;
				viewer.renderScaleWhileMovingMin = 0.5;
				// cheap frames, also on a software renderer
				viewer.maximumRenderingSize = {width: 64, height: 48};
				await w.rendered();
				// each frame is held 30 ms, slower than the 22 ms limit
				viewer.preRenderingCallback = () => {
					const end = performance.now() + 30;
					while (performance.now() < end);
				};
				w.recorded = {down: true, moving: [], after: []};
			});
			await startFrames(page);
			const box = (await page.locator("#canvas").boundingBox())!;
			const x = box.x + box.width / 2;
			const y = box.y + box.height / 2;
			await page.mouse.move(x, y);
			await page.mouse.down();
			// small steps without a pause: the camera never rests
			for (let step = 1; step <= 60; step++)
				await page.mouse.move(x + step, y + step * 0.5);
			// the frames stay slow until the camera ended (CAMERA_END comes
			// after the damping), so the last moving frame is small on any
			// refresh rate
			await page.evaluate(() => {
				const w = <any>window;
				w.recorded.down = false;
				const token = w.SDV.addListener(
					w.SDV.EVENTTYPE.CAMERA.CAMERA_END,
					() => {
						w.viewer.preRenderingCallback = () => {};
						w.SDV.removeListener(token);
					},
				);
			});
			await page.mouse.up();
			await page.evaluate(async () => {
				const w = <any>window;
				await new Promise<void>((resolve) => {
					const check = () =>
						performance.now() - w.lastFrame > 1000
							? resolve()
							: setTimeout(check, 100);
					check();
				});
			});
			const frames = await takeFrames(page);
			const lastSmall = frames
				.map((f) => f.buffer < f.canvas)
				.lastIndexOf(true);
			expect(lastSmall).toBeGreaterThan(0);
			// the frames after the last small one are the stop frames
			const stop = frames.slice(lastSmall + 1);
			expect(stop.length).toBeGreaterThan(0);
			expect(stop[0].upscaleRan).toBe(true);
			expect(stop[0].sharpUniform).toBeGreaterThan(0);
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

	for (const filter of ["bilinear", "sharp"] as const)
		test(`the settled image is the one without the option, and a screenshot during the drag is full size (${filter})`, async ({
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
							canvas: [
								w.viewer.canvas.width,
								w.viewer.canvas.height,
							],
							buffer,
						};
					});

				await setOptions(page, {scale: 0.5, filter});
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
				// the largest difference of a colour channel (0 to 255)
				const largest = await largestDifference(
					page,
					toDataUrl(on),
					toDataUrl(now),
				);
				// bilinear: the same bytes. sharp: the image goes through the
				// upscale pass at the last frame (a half-float copy), 1 level
				// at most
				expect(largest).toBeLessThanOrEqual(filter === "sharp" ? 1 : 0);
			});
		});

	// SS-10796: the settled image and a screenshot are the same chain with the
	// "sharp" and the "bicubic" filter, also with the temporal filter and the
	// HDR accumulation (the sharpening fades out there).
	test("TAA with HDR accumulation: sharp and bicubic give the same settled image and screenshot", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			await setOptions(page, {
				scale: 0.5,
				filter: "sharp",
				taa: true,
				accumulation: 16,
			});
			// one drag, so the camera is the same for both filters: a
			// screenshot in the middle of it, the filter switched, and the
			// same screenshot again (the camera rests while the button is down)
			const shots: string[] = [];
			await drag(page, async () => {
				shots.push(
					...(await page.evaluate(async () => {
						const w = <any>window;
						const out = [w.viewer.getScreenshot()];
						w.viewer.renderScaleFilter = "bicubic";
						out.push(w.viewer.getScreenshot());
						w.viewer.renderScaleFilter = "sharp";
						return out;
					})),
				);
			});
			// the settled image of the same camera, with both filters
			const settledSharp = toDataUrl(
				await page.locator("#canvas").screenshot(),
			);
			await setOptions(page, {filter: "bicubic"});
			const settledBicubic = toDataUrl(
				await page.locator("#canvas").screenshot(),
			);
			// a screenshot is never sharpened: the same pixels
			expect(await largestDifference(page, shots[0], shots[1])).toBe(0);
			// the settled image: the last frame goes through the half-float
			// copy of the upscale pass, 1 level at most
			expect(
				await largestDifference(page, settledSharp, settledBicubic),
			).toBeLessThanOrEqual(1);
		});
	});

	// SS-10873: the settled image does not change with the option, also with
	// the temporal filter and the HDR accumulation.
	test("TAA with HDR accumulation: the settled image is the one without the option", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			await setOptions(page, {
				scale: 0.5,
				filter: "bilinear",
				taa: true,
				accumulation: 16,
			});
			await drag(page);
			const on = await page.locator("#canvas").screenshot();

			// the same camera, without the option
			await setOptions(page, {scale: 1});
			const now = await page.locator("#canvas").screenshot();
			expect(
				await largestDifference(page, toDataUrl(on), toDataUrl(now)),
			).toBe(0);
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

	// SS-10796: without a jump at the stop. The first full-size frame used to
	// start a new image (the history was dropped by the switch of the size).
	for (const taa of [true, false])
		test(`no jump at the stop (temporal anti-aliasing ${taa ? "on" : "off"})`, async ({
			browser,
		}) => {
			await withScene(browser, async (page) => {
				await recordFrames(page);
				// the still image is the mean of 16 frames, the first ones
				// fade in over the frames of the moving camera
				await setOptions(page, {taa, accumulation: 16});

				// reference: full size all the time, only the cross-fade
				// to the still image changes the image after the stop
				await startFrames(page);
				await drag(page);
				const full = await takeFrames(page);
				const reference = stopJump(full);

				await setOptions(page, {scale: 0.5});
				await startFrames(page);
				await drag(page);
				const frames = await takeFrames(page);
				const jump = stopJump(frames);

				// the first full-size frame of the stop still has the image
				// of the frames before
				const first = frames.findIndex(
					(f) => !f.down && f.buffer === f.canvas,
				);
				expect(first).toBeGreaterThan(0);
				// (in fade-only mode `hadHistory` is not updated by still
				// frames, so the cross-fade itself is the check there)
				if (taa) expect(frames[first].hadHistory).toBe(true);
				expect(frames[first].filtered).toBe(true);
				expect(frames[first].weight).toBeGreaterThan(0);
				// the cross-fade spreads the change of resolution over
				// frames; dropping the history shows the sharp still image
				// in one step. The largest step after the switch (mean
				// absolute luma difference, 0 to 255) measured, kept /
				// dropped: temporal anti-aliasing on 0.85 to 0.96 / 2.02 to
				// 2.16, off (fade only) 1.05 to 1.16 / 1.71 to 1.74; the
				// reference (full size all the time) is 0.19 to 0.37.
				// 1.45 separates both variants.
				expect(jump).toBeGreaterThan(reference);
				expect(jump).toBeLessThan(1.45);
			});
		});

	// SS-10873: the countdown to the beauty rendering draws full-size frames
	// that keep the moving look.
	test("the frames after the stop are full size before the beauty rendering starts (SS-10873)", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			await recordFrames(page);
			await setOptions(page, {scale: 0.5, taa: true});
			await page.evaluate(() => {
				const w = <any>window;
				w.viewer.beautyRenderDelay = 400;
				w.cameraEndedAt = undefined;
				w.SDV.addListener(w.SDV.EVENTTYPE.CAMERA.CAMERA_END, () => {
					// the LAST CAMERA_END counts: a stall can send one mid-drag
					w.cameraEndedAt = performance.now();
				});
				// stamp every recorded frame with its time
				const previous = w.viewer.postRenderingCallback;
				w.viewer.postRenderingCallback = (...args: unknown[]) => {
					previous(...args);
					const log = w.frameLog;
					if (!log || !log.length) return;
					log[log.length - 1].time = performance.now();
				};
			});
			await startFrames(page);
			await drag(page);
			const lastEnd = <number>(
				await page.evaluate(() => (<any>window).cameraEndedAt)
			);
			expect(lastEnd).toBeDefined();
			const frames = (<(Frame & {time: number})[]>(
				await takeFrames(page)
			)).map((f) => ({...f, sinceEnd: f.time - lastEnd}));

			// frames drawn after the last stop, with the button up
			const after = frames.filter((f) => !f.down && f.sinceEnd > 0);
			// the countdown is 400 ms: a frame drawn within 300 ms of the
			// stop is certainly drawn before the beauty rendering starts
			const countdown = after.filter((f) => f.sinceEnd < 300);
			expect(countdown.length).toBeGreaterThan(0);
			for (const frame of after) expect(frame.buffer).toBe(frame.canvas);
			// the frames before the stop are small
			expect(frames.some((f) => f.down && f.buffer < f.canvas)).toBe(
				true,
			);
			// the first frame of the countdown keeps the moving image
			expect(after[0].hadHistory).toBe(true);
			expect(after[0].filtered).toBe(true);
		});
	});

	test("a canvas resize during the drag still drops the history of the temporal pass", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			await recordFrames(page);
			await setOptions(page, {scale: 0.5, taa: true});
			await startFrames(page);
			await drag(page, () =>
				page.setViewportSize({width: 600, height: 450}),
			);
			const frames = await takeFrames(page);
			const at = frames.findIndex(
				(f, i) => i > 0 && f.canvas !== frames[i - 1].canvas,
			);
			expect(at).toBeGreaterThan(0);
			// the frames before had one; of the first frames after the
			// resize (the first one is not filtered, it is the resize
			// itself) one starts a new image
			expect(frames[at - 1].hadHistory).toBe(true);
			expect(frames.slice(at, at + 3).some((f) => !f.hadHistory)).toBe(
				true,
			);
		});
	});

	// SS-10796: a screenshot with its own resolution resizes the canvas in a
	// frame outside the loop and leaves the temporal pass idle; the kept image
	// must not be used for the next frames of the drag. Other resets of the pass
	// (a frame that is not moving) usually cover this too, so the test does not
	// fail without the check of the rendering manager (_canvasResizedBeforeFrame).
	test("a screenshot with a resolution during the drag drops the history of the temporal pass", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			await recordFrames(page);
			await setOptions(page, {scale: 0.5, taa: true, accumulation: 16});
			await startFrames(page);
			await drag(page, async () => {
				// the screenshot resizes the canvas and back outside the
				// loop (no fit of the camera: it would disable the
				// controls); it ends the interaction, so the button goes
				// down again for the camera to move once more
				await page.evaluate(() =>
					(<any>window).viewer.getScreenshotAdvanced(
						"image/png",
						1,
						{width: 600, height: 450},
						{initialAutoAdjust: false},
					),
				);
				await page.mouse.up();
				await page.mouse.down();
			});
			const frames = await takeFrames(page);
			const size = frames[0].canvas;
			// the last frame at the size of the screenshot
			const shot = frames.map((f) => f.canvas !== size).lastIndexOf(true);
			expect(shot).toBeGreaterThan(0);
			const first = frames.findIndex(
				(f, i) => i > shot && f.buffer < f.canvas,
			);
			expect(first).toBeGreaterThan(shot);
			// the first small frames start a new image: the kept one
			// is from before the screenshot
			expect(
				frames.slice(first, first + 2).some((f) => !f.hadHistory),
			).toBe(true);
		});
	});

	test("sharp only differs from the other filters below scale 1", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			await recordFrames(page);
			// at full size the filter changes nothing
			await setOptions(page, {filter: "bilinear"});
			const bilinear = await page.locator("#canvas").screenshot();
			await setOptions(page, {filter: "sharp"});
			const sharp = await page.locator("#canvas").screenshot();
			expect(sharp.equals(bilinear)).toBe(true);

			// at half size a frame of the drag is sharper than the bicubic
			// one: both frames come from the same drag, so the camera is
			// the same (it rests while the button is down)
			await setOptions(page, {scale: 0.5, filter: "bicubic"});
			let bicubic: Awaited<ReturnType<typeof movingFrame>> | undefined;
			let sharpened: Awaited<ReturnType<typeof movingFrame>> | undefined;
			await drag(page, async () => {
				bicubic = await movingFrame(page);
				await page.evaluate(() => {
					(<any>window).viewer.renderScaleFilter = "sharp";
				});
				sharpened = await movingFrame(page);
			});
			for (const frame of [bicubic!, sharpened!])
				expect(frame.buffer).toBe(Math.round(frame.canvas * 0.5));
			// measured (mean |Laplacian| of the luma): bicubic 2.71 to 2.79,
			// sharp 3.11 to 3.21, a ratio of 1.15 to 1.17; 1 would mean no
			// sharpening ran
			expect(sharpened!.sharpness).toBeGreaterThan(
				bicubic!.sharpness * 1.08,
			);
			// the sharpening stays inside the range of the neighbours (the
			// clamp of the effect): the mean excess over the 5x5
			// neighbourhood in the bicubic frame measured 0.02 to 0.04
			// with the clamp, 0.26 without it; the bicubic frames differ
			// from each other by 0.05 to 0.07
			expect(await overshoot(page)).toBeLessThan(0.12);
		});
	});

	// with the filter and in the fade-only mode (no filter)
	for (const taa of [true, false])
		test(`the sharpening fades out after the stop without a dip (temporal anti-aliasing ${taa ? "on" : "off"})`, async ({
			browser,
		}) => {
			await withScene(browser, async (page) => {
				await recordFrames(page);
				await setOptions(page, {
					scale: 0.5,
					filter: "sharp",
					taa,
					accumulation: 16,
				});
				await startFrames(page);
				await drag(page);
				const after = (await takeFrames(page)).filter((f) => !f.down);
				expect(after.length).toBeGreaterThan(3);
				// the share of the sharpening only falls (it fades with the
				// cross-fade) and is gone at the end
				let rise = 0;
				for (let i = 1; i < after.length; i++)
					rise = Math.max(
						rise,
						after[i].weight - after[i - 1].weight,
					);
				expect(rise).toBeLessThan(0.001);
				expect(after.some((f) => f.weight > 0 && f.weight < 1)).toBe(
					true,
				);
				// it fades over several frames (not gone after the first one):
				// measured 6 (filter) and 12 (fade only, the weight also
				// stays at 0.875 for 6 frames) frames between 0 and 1
				expect(after[0].weight).toBeGreaterThan(0);
				expect(
					after.filter((f) => f.weight > 0 && f.weight < 1).length,
				).toBeGreaterThanOrEqual(4);
				expect(after[after.length - 1].weight).toBe(0);
				// the upscale pass gets that weight: its sharpness is 0.5 times
				// it at every full-size frame it draws, and it only stops
				// drawing once the weight is 0
				const full = after.filter((f) => f.buffer === f.canvas);
				expect(
					full.some((f) => f.upscaleRan && f.sharpUniform > 0),
				).toBe(true);
				for (const f of full) {
					if (f.upscaleRan)
						expect(f.sharpUniform).toBeCloseTo(0.5 * f.weight, 6);
					else expect(f.weight).toBe(0);
				}
				expect(full[full.length - 1].upscaleRan).toBe(false);
				// the image shows no dip: the edge contrast of a frame is never
				// much below the one before. The steps measured are up to 7.4 %
				// (the jitter of the still frames and the switch to the full
				// size); the whole sharpening is worth 7 %, so this only catches
				// a gross drop, the weight above is the exact check.
				let dip = 0;
				for (let i = 1; i < after.length; i++)
					dip = Math.max(
						dip,
						(after[i - 1].sharpness - after[i].sharpness) /
							after[i - 1].sharpness,
					);
				expect(dip).toBeLessThan(0.12);
			});
		});

	// SS-10796: which temporal pass the chain builds
	const temporalCases: {
		name: string;
		options: Parameters<typeof setOptions>[1];
		expected: null | {fadeOnly: boolean};
	}[] = [
		{
			name: "the filter is unbuildable (SSAA without a depth copy): a fade-only pass",
			options: {
				taa: true,
				technique: "ssaa",
				scale: 0.5,
				accumulation: 16,
			},
			expected: {fadeOnly: true},
		},
		{
			name: "no filter, display accumulation: no temporal pass",
			options: {
				taa: false,
				scale: 0.5,
				accumulation: 16,
				mode: "display",
			},
			expected: null,
		},
		{
			name: "no filter, HDR accumulation of 1 frame: no temporal pass",
			options: {taa: false, scale: 0.5, accumulation: 1},
			expected: null,
		},
		{
			name: "no filter, HDR accumulation of 16 frames: a fade-only pass",
			options: {taa: false, scale: 0.5, accumulation: 16},
			expected: {fadeOnly: true},
		},
		{
			name: "the filter on: the filter pass, not a fade-only one",
			options: {taa: true, scale: 0.5, accumulation: 16},
			expected: {fadeOnly: false},
		},
		{
			name: "no filter, scale 1, HDR accumulation of 16 frames: no temporal pass",
			options: {taa: false, scale: 1, accumulation: 16},
			expected: null,
		},
		{
			name: "no filter, scale 1 with a minimum of 0.5, HDR accumulation of 16 frames: a fade-only pass (SS-10881)",
			options: {taa: false, scale: 1, min: 0.5, accumulation: 16},
			expected: {fadeOnly: true},
		},
	];
	for (const {name, options, expected} of temporalCases)
		test(`temporal pass: ${name}`, async ({browser}) => {
			await withScene(browser, async (page) => {
				await setOptions(page, options);
				const found = await page.evaluate(() => {
					const pass = (<any>(
						window
					)).viewer.postProcessing.effectComposer.passes.find(
						(p: any) => p.name === "TemporalAntiAliasingPass",
					);
					return pass ? {fadeOnly: pass._fadeOnly === true} : null;
				});
				expect(found).toEqual(expected);
			});
		});

	// SS-10785
	for (const scale of [1, 0.5])
		test(`points keep their size on screen at scale ${scale}`, async ({
			browser,
		}) => {
			await withScene(browser, async (page) => {
				await addPoint(page);
				await recordFrames(page);
				await setOptions(page, {scale});
				await startFrames(page);
				await drag(page);
				const frames = await takeFrames(page);
				const moving = frames.filter((f) => f.down);
				const rest = frames[frames.length - 1].point;
				const sizes = moving.map((f) => f.point);
				// the square point is 10 pixels (measured 9.9 at rest)
				expect(rest).toBeGreaterThan(8);
				expect(rest).toBeLessThan(12);
				expect(moving.length).toBeGreaterThan(5);
				// measured 0.8 off at scale 0.5 (the enlarged edge is soft), 0
				// at scale 1; without the fix it is 10 off (twice the size)
				for (const size of sizes.slice(2))
					expect(Math.abs(size - rest)).toBeLessThanOrEqual(1.5);
			});
		});

	// SS-10796: a material with its own size starts with the size the render
	// scale switch gives it (the switch applies the point size again)
	test("a point with its own size keeps the size it was loaded with", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			await addPoint(page, 0.5);
			await recordFrames(page);
			const loaded = (await movingFrame(page)).point;
			await setOptions(page, {scale: 0.5});
			await startFrames(page);
			await drag(page);
			const frames = await takeFrames(page);
			const rest = frames[frames.length - 1].point;
			// the point is 5 pixels (the factor 0.5 of 10)
			expect(loaded).toBeGreaterThan(4);
			expect(loaded).toBeLessThan(6);
			expect(Math.abs(rest - loaded)).toBeLessThanOrEqual(1);
		});
	});

	test("the settings don't store the option, and applying settings sets it back", async ({
		browser,
	}) => {
		await withScene(browser, async (page) => {
			const result = await page.evaluate(async () => {
				const viewer = (<any>window).viewer;
				viewer.renderScaleWhileMoving = 0.7;
				viewer.renderScaleFilter = "bicubic";
				viewer.renderScaleWhileMovingMin = 0.4;
				const settings = viewer.getViewportSettings();
				const stored = [
					"renderScaleWhileMoving",
					"renderScaleFilter",
					"renderScaleWhileMovingMin",
				].filter((k) => k in settings.rendering);
				await viewer.applyViewportSettings(settings, {
					ar: false,
					camera: false,
					environment: false,
					general: true,
					light: false,
					postprocessing: true,
					// the render scale values are reset with the scene section
					scene: true,
				});
				return {
					stored,
					applied: [
						viewer.renderScaleWhileMoving,
						viewer.renderScaleFilter,
						viewer.renderScaleWhileMovingMin,
					],
				};
			});
			expect(result.stored).toEqual([]);
			expect(result.applied).toEqual([1, "bilinear", 1]);
		});
	});
});
