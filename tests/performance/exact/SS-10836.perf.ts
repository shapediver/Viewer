import {expect, type Page} from "@playwright/test";
import {
	isSoftwareRenderer,
	open,
	skipOnSoftwareRenderer,
	test,
} from "./harness";

/**
 * SS-10836: a setting that changes the shader programs (gem options, tone
 * mapping, shadows, a whole settings preset) compiles the visible scene
 * before the next frame and keeps the old frame on screen until the programs
 * are ready, as a scene update does (SS-10384). No program is linked inside
 * a frame, and no frame waits for a program the driver has not finished.
 *
 * Each case shows the scene, clears the counters, changes the setting and
 * draws frames until 5 animation frames in a row linked no program outside
 * a frame and a canvas frame was drawn after the last such link. Then:
 * - no program linked inside `renderer.render`, no blocked first use and
 *   no first use after the wait limit,
 * - a canvas frame was drawn,
 * - at least one program was linked outside a frame (the change really
 *   built a program, so the check is not vacuous).
 *
 * A program the driver has not finished within the 5 s wait limit is linked
 * on first use by design; that is counted as `stallsAfterLimit` (linked at
 * least 5 s before, and no canvas frame drawn since), not as `stalls`. Only
 * the first phase of the wait-limit case may have it.
 *
 * The cold-load cases create the viewport with a setting that is on at load
 * (lights off, shadows, accumulation, linear output) and assert the same for
 * the counters of the first show.
 *
 * The wait-limit case: a wait that runs into the 5 s limit ends only that
 * wait, and each compile has its own 5 s: programs of a later compile are
 * held for a second and no frame is drawn meanwhile.
 *
 * Link times: on the NVIDIA PC a gem program with shadows on takes 3 to 12 s
 * to report ready (shadows alone 4.6 s, with the exit dispersion mode 12 s).
 * That is the documented limit path (a wait ends after 5 s and three.js links
 * the rest on first use), so the settings cases keep the gem options without
 * shadows and the limit path has its own case.
 *
 * SwiftShader: without KHR_parallel_shader_compile the compile links the
 * programs at once, outside the frame, so the cases without shadows hold
 * there too, with the links in a frame as the signal. Skipped there (GPU
 * only):
 * - shadows switched on, the cold load with shadows, the renderer type case
 *   (the shadow map is off on SwiftShader),
 * - the still-frame accumulation cases and the cold load with accumulation
 *   (soft shadow rendering is off, so the accumulator never draws),
 * - the outputEncoding case with the accumulator,
 * - the wait-limit case (no parallel shader compile).
 * The jewelry preset case runs there without the beauty phase. The viewer
 * disables only the shadow map on SwiftShader (`usingSwiftShader`), not the
 * contact shadow, so the contact shadow part of the lights-off case runs on
 * both renderers.
 */

interface Counters {
	/** Programs linked inside `renderer.render`, by name. */
	inRender: string[];
	/** Programs linked anywhere else, by name. */
	outside: string[];
	/**
	 * Programs first used inside `renderer.render` before the driver
	 * reported them finished (KHR_parallel_shader_compile): the frame
	 * blocked on the link. Always 0 without the extension.
	 */
	stalls: number;
	/**
	 * Like `stalls`, for a program linked at least 5 s (the wait limit)
	 * before its first use: the wait ended and three.js links on first use.
	 */
	stallsAfterLimit: number;
	/** Draws to the canvas, to know that frames were drawn at all. */
	canvasDraws: number;
	/** Draws with a program of the still-frame accumulator. */
	accumulatorUses: number;
	/** Width of every cube render target a frame was drawn into. */
	cubeRenders: number[];
}

test.describe.configure({timeout: 120_000});

/**
 * No link, no blocked first use and no first use after the wait limit
 * inside a frame, and a frame was drawn.
 */
function expectNoLinkInFrame(
	counters: Counters,
	note: string,
	requireOutside = true,
) {
	expect(counters.canvasDraws, note).toBeGreaterThan(0);
	expect(counters.inRender, note).toEqual([]);
	expect(counters.stalls, note).toBe(0);
	expect(counters.stallsAfterLimit, note).toBe(0);
	// the change built a program outside the frame
	if (requireOutside)
		expect(counters.outside.length, note).toBeGreaterThan(0);
}

/** Opens the page, creates the viewport and counts the links. */
async function prepare(
	page: Page,
	settings: {
		shadowLight?: boolean;
		gem?: boolean;
		/** Adds the SSAO effect (its normal pass) before the first show. */
		ssao?: boolean;
		/** Options of `perf.create`, default: shadows off. */
		create?: Record<string, unknown>;
		/** Viewport properties set before the first show (on at load). */
		viewport?: Record<string, unknown>;
	} = {},
) {
	await open(page);
	await page.evaluate(async (settings) => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create(settings.create ?? {shadows: false});
		for (const [key, value] of Object.entries(settings.viewport ?? {}))
			perf.viewport[key] = value;
		if (settings.ssao)
			perf.viewport.postProcessing.addEffect({
				type: SDV.POST_PROCESSING_EFFECT_TYPE.SSAO,
			});
		// a light that casts shadows, so that the shadows setting changes
		// the programs of the lit materials
		if (settings.shadowLight)
			(
				perf.viewport.lightScene ?? perf.viewport.createLightScene()
			).addDirectionalLight({castShadow: true, direction: [-1, -1, -2]});
		const gl = perf.gl;
		const renderer = perf.renderer;
		const counters: Counters = {
			inRender: [],
			outside: [],
			stalls: 0,
			stallsAfterLimit: 0,
			canvasDraws: 0,
			accumulatorUses: 0,
			cubeRenders: [],
		};
		let rendering = 0;
		// programs the driver is made to report as never finished
		// (`on`: programs linked now are held; `holding: false` releases all)
		const held = new WeakSet<WebGLProgram>();
		const hold = {on: false, holding: true};
		// when a program was linked: the time, and the canvas draws so far
		const linkedAt = new WeakMap<
			WebGLProgram,
			{time: number; canvasTotal: number}
		>();
		// order of the last link outside a frame and of the last canvas draw,
		// and all canvas draws (`take` does not reset them)
		const state = {
			seq: 0,
			lastLinkSeq: 0,
			lastCanvasSeq: 0,
			canvasTotal: 0,
			/** Links outside a frame so far (`take` does not reset it). */
			outsideLinks: 0,
			/** BEAUTY_RENDERING_FINISHED events so far. */
			beautyFinished: 0,
		};
		(window as any).__state = state;
		SDV.addListener(
			SDV.EVENTTYPE.RENDERING.BEAUTY_RENDERING_FINISHED,
			() => state.beautyFinished++,
		);

		// the material type three.js puts into every shader it builds, and
		// the programs of the still-frame accumulator, so that a note says
		// which program linked
		const shaderNames = new WeakMap<WebGLShader, string>();
		const programNames = new WeakMap<WebGLProgram, string>();
		const accumulatorPrograms = new WeakSet<WebGLProgram>();
		const shaderSource = gl.shaderSource.bind(gl);
		gl.shaderSource = (shader: WebGLShader, source: string) => {
			let name = /#define SHADER_TYPE (\S+)/.exec(source)?.[1];
			if (name && source.includes("tAccumulation"))
				name += "(accumulator)";
			if (name) shaderNames.set(shader, name);
			return shaderSource(shader, source);
		};
		const attachShader = gl.attachShader.bind(gl);
		gl.attachShader = (program: WebGLProgram, shader: WebGLShader) => {
			const name = shaderNames.get(shader);
			if (name) {
				programNames.set(program, name);
				if (name.endsWith("(accumulator)"))
					accumulatorPrograms.add(program);
			}
			return attachShader(program, shader);
		};
		const useProgram = gl.useProgram.bind(gl);
		gl.useProgram = (program: WebGLProgram | null) => {
			if (program && accumulatorPrograms.has(program))
				counters.accumulatorUses++;
			return useProgram(program);
		};

		const linkProgram = gl.linkProgram.bind(gl);
		gl.linkProgram = (program: WebGLProgram) => {
			const name = programNames.get(program) ?? "?";
			(rendering > 0 ? counters.inRender : counters.outside).push(name);
			if (rendering === 0) {
				state.lastLinkSeq = ++state.seq;
				state.outsideLinks++;
			}
			if (hold.on) held.add(program);
			linkedAt.set(program, {
				time: performance.now(),
				canvasTotal: state.canvasTotal,
			});
			return linkProgram(program);
		};
		// On the first use of a program three.js reads its info log (or its
		// uniforms), which blocks until the driver has linked it. Asking for
		// COMPLETION_STATUS_KHR first does not block.
		const parallel = gl.getExtension("KHR_parallel_shader_compile");
		const getProgramParameter = gl.getProgramParameter.bind(gl);
		const queried = new WeakSet<WebGLProgram>();
		const firstQuery = (program: WebGLProgram) => {
			if (queried.has(program)) return;
			queried.add(program);
			if (
				parallel &&
				rendering > 0 &&
				((hold.holding && held.has(program)) ||
					!getProgramParameter(
						program,
						parallel.COMPLETION_STATUS_KHR,
					))
			) {
				// The wait ends after PARALLEL_COMPILE_WAIT_LIMIT (5000 ms, see
				// ParallelCompileStatus.ts); a program the driver still has not
				// linked by then is linked on first use by design. That is the
				// first frame drawn since the link, after the limit.
				const linked = linkedAt.get(program);
				if (
					linked !== undefined &&
					performance.now() - linked.time >= 5000 &&
					state.canvasTotal === linked.canvasTotal
				)
					counters.stallsAfterLimit++;
				else counters.stalls++;
			}
		};
		gl.getProgramParameter = (program: WebGLProgram, pname: number) => {
			if (parallel && pname === parallel.COMPLETION_STATUS_KHR)
				return hold.holding && held.has(program)
					? false
					: getProgramParameter(program, pname);
			firstQuery(program);
			return getProgramParameter(program, pname);
		};
		const getProgramInfoLog = gl.getProgramInfoLog.bind(gl);
		gl.getProgramInfoLog = (program: WebGLProgram) => {
			firstQuery(program);
			return getProgramInfoLog(program);
		};

		const render = renderer.render.bind(renderer);
		renderer.render = (...args: unknown[]) => {
			rendering++;
			const target = renderer.getRenderTarget();
			if (target?.isWebGLCubeRenderTarget)
				counters.cubeRenders.push(target.width);
			try {
				return render(...args);
			} finally {
				rendering--;
				if (renderer.getRenderTarget() === null) {
					counters.canvasDraws++;
					state.canvasTotal++;
					state.lastCanvasSeq = ++state.seq;
				}
			}
		};
		(window as any).__counters = counters;
		(window as any).__hold = hold;

		if (settings.gem) {
			// plane tracing, where the exit point search and the dispersion
			// mode have an effect
			perf.viewport.gemTracing = "facets";
			perf.addBoxes(
				3,
				new SDV.MaterialGemData({
					refractionIndex: 2.42,
					dispersion: 0.044,
				}),
			);
		} else {
			perf.addBoxes(
				3,
				new SDV.MaterialStandardData({
					color: "#dddddd",
					side: SDV.MATERIAL_SIDE.FRONT,
				}),
			);
		}
	}, settings);
}

/** Shows the scene and waits for the first frame and a settled one. */
async function show(page: Page) {
	await page.evaluate(async () => {
		const perf = (window as any).__perf;
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.nextFrame();
		await perf.nextFrame();
	});
}

/** The counters, cleared afterwards. */
async function take(page: Page): Promise<Counters> {
	return page.evaluate(() => {
		const counters: Counters = (window as any).__counters;
		const result = {
			inRender: [...counters.inRender],
			outside: [...counters.outside],
			stalls: counters.stalls,
			stallsAfterLimit: counters.stallsAfterLimit,
			canvasDraws: counters.canvasDraws,
			accumulatorUses: counters.accumulatorUses,
			cubeRenders: [...counters.cubeRenders],
		};
		counters.inRender.length = 0;
		counters.outside.length = 0;
		counters.stalls = 0;
		counters.stallsAfterLimit = 0;
		counters.canvasDraws = 0;
		counters.accumulatorUses = 0;
		counters.cubeRenders.length = 0;
		return result;
	});
}

/**
 * Draws frames until 5 animation frames in a row linked no program
 * outside a frame and a canvas frame was drawn after the last such link (so
 * the frame that uses the last compiled program is counted, also when the
 * change is applied asynchronously). The compile wait keeps the old frame on
 * screen, so this can take a while: at most 600 animation frames, then the
 * test fails.
 *
 * `render: false` does not call `viewport.render()` per frame: the beauty
 * countdown runs, and with `beauty: true` the window then also waits for
 * BEAUTY_RENDERING_FINISHED (the soft shadows and the still-frame
 * accumulator draw in that phase) and for the quiet frames after it.
 */
async function frames(
	page: Page,
	options: {render?: boolean; beauty?: boolean} = {},
) {
	const done = await page.evaluate(
		async ({render, beauty}) => {
			const perf = (window as any).__perf;
			const counters: Counters = (window as any).__counters;
			const state = (window as any).__state;
			const frame = () =>
				new Promise<void>((resolve) =>
					requestAnimationFrame(() => resolve()),
				);
			const finishedBefore = state.beautyFinished;
			let quiet = 0;
			let links = state.outsideLinks;
			// the beauty phase runs in real time: more frames
			for (let i = 0; i < (beauty ? 1500 : 600); i++) {
				if (
					quiet >= 5 &&
					counters.canvasDraws > 0 &&
					state.lastCanvasSeq > state.lastLinkSeq &&
					(!beauty || state.beautyFinished > finishedBefore)
				)
					return true;
				if (render) perf.viewport.render();
				await frame();
				quiet = state.outsideLinks === links ? quiet + 1 : 0;
				links = state.outsideLinks;
			}
			return false;
		},
		{render: options.render !== false, beauty: options.beauty === true},
	);
	expect(done, "the window did not settle").toBe(true);
}

/**
 * Cold load: the viewport is created with the setting on, then shown for the
 * first time. The programs of the first frame (and of the beauty phase) were
 * all created and waited for before it.
 */
async function coldLoad(
	page: Page,
	settings: Parameters<typeof prepare>[1],
	options: {render?: boolean; beauty?: boolean} = {},
): Promise<Counters> {
	await prepare(page, settings);
	await page.evaluate(() => {
		const perf = (window as any).__perf;
		perf.viewport.update();
		perf.viewport.show = true;
	});
	await frames(page, options);
	return take(page);
}

/** Shows the scene, clears the counters, changes a setting, draws frames. */
async function changeSetting(
	page: Page,
	change: () => void | Promise<void>,
	options: {render?: boolean; beauty?: boolean} = {},
): Promise<Counters> {
	await show(page);
	await take(page);
	await page.evaluate(change);
	await frames(page, options);
	return take(page);
}

test("SS-10836 gemExitPointSearch: no program links in a frame", async ({
	page,
}) => {
	await prepare(page, {gem: true});
	const result = await changeSetting(page, () => {
		(window as any).__perf.viewport.gemExitPointSearch = "exact";
	});
	const note = JSON.stringify(result);
	expectNoLinkInFrame(result, note);
});

test("SS-10836 gemTracing: the recapture switches the tracing define, no program links in a frame", async ({
	page,
}) => {
	await prepare(page, {gem: true});
	// the capture shader of each tracing mode links in the setter's render
	// call, into a render target and not in a frame: run both once first
	await changeSetting(page, () => {
		(window as any).__perf.viewport.gemTracing = "sphere";
	});
	const result = await changeSetting(page, () => {
		(window as any).__perf.viewport.gemTracing = "facets";
	});
	const note = JSON.stringify(result);
	expectNoLinkInFrame(result, note);
	// the setter recaptured the gem normal maps into a cube render target
	expect(result.cubeRenders.length, note).toBeGreaterThan(0);
});

test("SS-10836 gemDispersionMode: no program links in a frame", async ({
	page,
}) => {
	await prepare(page, {gem: true});
	const result = await changeSetting(page, () => {
		(window as any).__perf.viewport.gemDispersionMode = "exit";
	});
	const note = JSON.stringify(result);
	expectNoLinkInFrame(result, note);
});

test("SS-10836 tone mapping without post-processing: no program links in a frame", async ({
	page,
}) => {
	await prepare(page);
	const result = await changeSetting(page, () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		perf.viewport.toneMapping =
			perf.viewport.toneMapping === SDV.TONE_MAPPING.AGX
				? SDV.TONE_MAPPING.NEUTRAL
				: SDV.TONE_MAPPING.AGX;
	});
	const note = JSON.stringify(result);
	expectNoLinkInFrame(result, note);
});

test("SS-10836 shadows switched on: no program links in a frame", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(page, "the shadow map is off on SwiftShader");
	await prepare(page, {shadowLight: true});
	const result = await changeSetting(page, () => {
		(window as any).__perf.viewport.shadows = true;
	});
	const note = JSON.stringify(result);
	expectNoLinkInFrame(result, note);
});

test("SS-10836 environmentMapAnalyticDfg (a define of existing materials): no program links in a frame", async ({
	page,
}) => {
	await prepare(page);
	const result = await changeSetting(page, () => {
		const viewport = (window as any).__perf.viewport;
		viewport.environmentMapAnalyticDfg =
			!viewport.environmentMapAnalyticDfg;
	});
	const note = JSON.stringify(result);
	expectNoLinkInFrame(result, note);
});

test("SS-10836 several viewport settings applied at once (a settings preset): no program links in a frame", async ({
	page,
}) => {
	// No light that casts shadows: on the NVIDIA PC a gem program with shadows
	// takes 3 to 12 s to link (see the header). Gems with shadows are left to
	// the wait-limit path on purpose; the jewelry case below does not cover
	// them either (its light section removes all lights).
	// Settings 7.1 (viewer 3.24.0) have no gem options: applying them sets the
	// 3.23 values, so the two options are set through the API before the first
	// show and the settings change them back.
	await prepare(page, {
		gem: true,
		viewport: {gemExitPointSearch: "exact", gemDispersionMode: "exit"},
	});
	// Applying settings sets sphere tracing. A tracing change recaptures the
	// gem normal maps, and each capture shader links in the setter's render
	// call. Once the scene is shown (so the gems exist), switch to sphere and
	// back to plane tracing, where the two options have an effect, outside the
	// measured window: both variants are linked before it.
	await show(page);
	await page.evaluate(() => {
		const viewport = (window as any).__perf.viewport;
		viewport.gemTracing = "sphere";
		viewport.gemTracing = "facets";
	});
	const result = await changeSetting(page, async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		// The viewport settings object of the platform, applied through the
		// API (the general and the scene section, which hold the gem options,
		// the tone mapping and the shadows). The settings of the viewport are
		// changed, not a preset: a preset would also change the grid, the
		// ground plane and the lights, which are other flows. The settings
		// also set the gem tracing to sphere (plane -> sphere is primed above).
		const settings = perf.viewport.getViewportSettings();
		settings.rendering.toneMapping =
			perf.viewport.toneMapping === SDV.TONE_MAPPING.AGX
				? SDV.TONE_MAPPING.NEUTRAL
				: SDV.TONE_MAPPING.AGX;
		await perf.viewport.applyViewportSettings(settings, {
			general: true,
			scene: true,
		});
		// back to plane tracing: the settings changed the exit point search
		// and the dispersion mode back to legacy and path under it
		perf.viewport.gemTracing = "facets";
	});
	const note = JSON.stringify(result);
	expectNoLinkInFrame(result, note);
});

/**
 * The jewelry preset applied as a whole linked two programs inside a
 * frame or a render call (found with the call stacks of `linkProgram`);
 * both are compiled before the draw now:
 * Settings 7.1 hold neither gem tracing and resolution nor accumulation, so the
 * test sets them through the API right after applying the preset. Both
 * capture shader variants (sphere and plane) are linked before the window: the
 * plane one when the scene is shown, the sphere one by switching the tracing:
 * 1. `gemTracing` sphere -> facets and `gemNormalMapResolution` 1024 -> 512: the setter
 *    recaptures the gem normal maps synchronously
 *    (`GeometryLoader.recaptureGemNormalMaps` -> `captureGemCubeNormalMap`
 *    -> `CubeCamera.update`). The capture shader (`GEM_PLANE_DISTANCE`) is
 *    linked in that render call, into a render target, inside the API call.
 *    The program is not part of any compile, and `mesh.material.dispose()`
 *    of the shared capture material dropped it after every capture.
 * 2. Still-frame accumulation is switched on: the lazy
 *    `StillFrameAccumulator` links its `LINEAR_ACCUMULATION` ShaderMaterial
 *    inside `animate` -> `paintFrame` -> `StillFrameAccumulator.endFrame`.
 *    The compile before the draw does not cover it.
 * Neither is a program key change of an existing material, so
 * `programsChanged()` does not reach them.
 */
test("SS-10836 the jewelry preset applied as a whole: no program links in a frame", async ({
	page,
}) => {
	// The scene is shown with plane tracing (facets; the legacy engine values
	// of `perf.create` set 1024), which links the plane capture shader. The
	// switches below link the sphere one, outside the measured window, and end
	// on sphere/1024, which is what applying the preset sets, so the preset
	// changes neither the tracing nor the resolution. HDR stays off, the
	// engine value.
	await prepare(page, {gem: true, shadowLight: true});
	await show(page);
	await page.evaluate(() => {
		const viewport = (window as any).__perf.viewport;
		viewport.gemTracing = "sphere";
		viewport.gemTracing = "facets";
		viewport.gemTracing = "sphere";
	});
	// On a GPU the window runs through the beauty phase without a render()
	// per frame, where the soft shadows and the accumulator draw. SwiftShader
	// has no soft shadow rendering, so only the compile part is covered there.
	const gpu = !(await isSoftwareRenderer(page));
	const result = await changeSetting(
		page,
		async () => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			const settings = SDV.defaultSettings.jewelry();
			// The environment section applies too (the clear color, the map
			// intensity, rotation and filtering, ...), but the map itself stays
			// NONE: the preset's map is a hosted file, and the test needs no
			// network.
			settings.environment.map = SDV.ENVIRONMENT_MAP_EMPTY.NONE;
			await perf.viewport.applyViewportSettings(settings, {
				general: true,
				scene: true,
				light: true,
				environment: true,
			});
			// settings 7.1 hold none of these; the API sets them after applying
			perf.viewport.gemTracing = "facets";
			perf.viewport.gemNormalMapResolution = 512;
			perf.viewport.accumulationFrames = 32;
			perf.viewport.accumulationMode = "hdr";
		},
		{render: !gpu, beauty: gpu},
	);
	const note = JSON.stringify(result);
	expectNoLinkInFrame(result, note);
	// the accumulator really drew inside the window
	if (gpu) expect(result.accumulatorUses, note).toBeGreaterThan(0);
});

test("SS-10836 still-frame accumulation switched on: no program links in a frame", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(
		page,
		"soft shadow rendering, and so the accumulator, is off on SwiftShader",
	);
	await prepare(page, {
		shadowLight: true,
		create: {shadows: true, softShadows: true},
	});
	const result = await changeSetting(
		page,
		() => {
			(window as any).__perf.viewport.accumulationFrames = 8;
		},
		{render: false, beauty: true},
	);
	const note = JSON.stringify(result);
	expectNoLinkInFrame(result, note);
	expect(result.accumulatorUses, note).toBeGreaterThan(0);
});

test("SS-10836 lights switched off, with a contact shadow: no program links in a frame", async ({
	page,
}) => {
	await prepare(page, {
		shadowLight: true,
		create: {shadows: false, contactShadow: true},
	});
	// the normal pass of the ambient occlusion is compiled with the lights
	// of the draw too
	await page.evaluate(() => {
		const SDV = (window as any).SDV;
		(window as any).__perf.viewport.postProcessing.addEffect({
			type: SDV.POST_PROCESSING_EFFECT_TYPE.SSAO,
		});
	});
	const result = await changeSetting(page, () => {
		(window as any).__perf.viewport.lights = false;
	});
	const note = JSON.stringify(result);
	expectNoLinkInFrame(result, note);
});

test("SS-10836 outputEncoding changed without post-processing: no program links in a frame", async ({
	page,
}) => {
	await prepare(page);
	const result = await changeSetting(page, () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		perf.viewport.outputEncoding =
			perf.viewport.outputEncoding === SDV.TEXTURE_ENCODING.LINEAR
				? SDV.TEXTURE_ENCODING.SRGB
				: SDV.TEXTURE_ENCODING.LINEAR;
	});
	const note = JSON.stringify(result);
	expectNoLinkInFrame(result, note);
});

test("SS-10836 outputEncoding changed with still-frame accumulation: the accumulator links no program in a frame", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(
		page,
		"soft shadow rendering, and so the accumulator, is off on SwiftShader",
	);
	// the accumulator output program depends on the canvas color space
	await prepare(page, {
		shadowLight: true,
		create: {shadows: true, softShadows: true},
		viewport: {accumulationFrames: 8},
	});
	await show(page);
	await frames(page, {render: false, beauty: true});
	await take(page);
	const result = await changeSetting(
		page,
		() => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			perf.viewport.outputEncoding =
				perf.viewport.outputEncoding === SDV.TEXTURE_ENCODING.LINEAR
					? SDV.TEXTURE_ENCODING.SRGB
					: SDV.TEXTURE_ENCODING.LINEAR;
		},
		{render: false, beauty: true},
	);
	const note = JSON.stringify(result);
	expectNoLinkInFrame(result, note);
	// the accumulator drew after the change
	expect(result.accumulatorUses, note).toBeGreaterThan(0);
});

test("SS-10836 gemNormalMapResolution: the recapture links no program in a frame", async ({
	page,
}) => {
	await prepare(page, {gem: true});
	const result = await changeSetting(page, () => {
		const viewport = (window as any).__perf.viewport;
		viewport.gemNormalMapResolution =
			viewport.gemNormalMapResolution === 512 ? 1024 : 512;
	});
	const note = JSON.stringify(result);
	// the capture program is kept, so nothing needs to link outside a frame
	expectNoLinkInFrame(result, note, false);
	// the setter recaptured the gem normal maps into a cube render target
	expect(result.cubeRenders.length, note).toBeGreaterThan(0);
});

test("SS-10836 renderer type switched to attributes and back: no program links in a frame", async ({
	page,
}) => {
	// the shadow map is switched with the renderer type, and is off on
	// SwiftShader
	await skipOnSoftwareRenderer(page, "the shadow map is off on SwiftShader");
	await prepare(page, {shadowLight: true, create: {shadows: true}});
	const result = await changeSetting(page, async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		perf.viewport.type = SDV.RENDERER_TYPE.ATTRIBUTES;
		await perf.nextFrame();
		perf.viewport.type = SDV.RENDERER_TYPE.STANDARD;
	});
	const note = JSON.stringify(result);
	expectNoLinkInFrame(result, note);
});

test("SS-10836 a wait that ran into the limit does not turn background waiting off", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(
		page,
		"SwiftShader has no parallel shader compile",
	);
	await prepare(page);
	// the programs of the first compile never report finished, the probe
	// program was linked before and is not affected
	await page.evaluate(() => {
		(window as any).__hold.on = true;
	});
	await page.evaluate(async () => {
		const perf = (window as any).__perf;
		perf.viewport.update();
		perf.viewport.show = true;
		const counters: Counters = (window as any).__counters;
		const begin = performance.now();
		// the 5 s limit ends the wait, three.js links the programs on first use
		while (counters.canvasDraws === 0 && performance.now() - begin < 15000)
			await new Promise((resolve) => requestAnimationFrame(resolve));
	});
	const first = await take(page);
	expect(first.canvasDraws, JSON.stringify(first)).toBeGreaterThan(0);
	// the viewport waited for the limit (and not for the 1 s probe): the held
	// programs were first used in the first frame, 5 s after their link
	expect(first.stallsAfterLimit, JSON.stringify(first)).toBeGreaterThan(0);
	// nothing linked in a frame, and every first use was after the limit
	expect(first.stalls, JSON.stringify(first)).toBe(0);
	expect(first.inRender, JSON.stringify(first)).toEqual([]);
	// the held programs report ready again
	await page.evaluate(() => {
		const hold = (window as any).__hold;
		hold.on = false;
		hold.holding = false;
	});
	await show(page);
	await take(page);

	// A later change still compiles and waits in the background, and its
	// programs are held for a second: the old behavior (the limit of the first
	// wait turns waiting off) draws with them at once.
	await page.evaluate(() => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const hold = (window as any).__hold;
		hold.holding = true;
		hold.on = true;
		perf.viewport.toneMapping =
			perf.viewport.toneMapping === SDV.TONE_MAPPING.AGX
				? SDV.TONE_MAPPING.NEUTRAL
				: SDV.TONE_MAPPING.AGX;
	});
	const during = await page.evaluate(async () => {
		const counters: Counters = (window as any).__counters;
		const begin = performance.now();
		while (performance.now() - begin < 1000)
			await new Promise((resolve) => requestAnimationFrame(resolve));
		return {
			canvasDraws: counters.canvasDraws,
			outside: counters.outside.length,
		};
	});
	// the programs were linked, and no frame was drawn while they were held
	expect(during.outside, JSON.stringify(during)).toBeGreaterThan(0);
	expect(during.canvasDraws, JSON.stringify(during)).toBe(0);
	await page.evaluate(() => {
		const hold = (window as any).__hold;
		hold.on = false;
		hold.holding = false;
	});
	await frames(page);
	const result = await take(page);
	const note = JSON.stringify({first, during, result});
	expectNoLinkInFrame(result, note);
});

test("SS-10836 cold load with the lights off: the first frame links no program", async ({
	page,
}) => {
	const result = await coldLoad(page, {
		shadowLight: true,
		ssao: true,
		create: {shadows: false, contactShadow: true},
		viewport: {lights: false},
	});
	expectNoLinkInFrame(result, JSON.stringify(result));
});

test("SS-10836 cold load with shadows on: the first frame links no program", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(page, "the shadow map is off on SwiftShader");
	const result = await coldLoad(page, {
		shadowLight: true,
		create: {shadows: true},
	});
	expectNoLinkInFrame(result, JSON.stringify(result));
});

test("SS-10836 cold load with still-frame accumulation: the first frame links no program", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(
		page,
		"soft shadow rendering, and so the accumulator, is off on SwiftShader",
	);
	const result = await coldLoad(
		page,
		{
			shadowLight: true,
			create: {shadows: true, softShadows: true},
			viewport: {accumulationFrames: 8},
		},
		{render: false, beauty: true},
	);
	const note = JSON.stringify(result);
	expectNoLinkInFrame(result, note);
	expect(result.accumulatorUses, note).toBeGreaterThan(0);
});

test("SS-10836 cold load with linear output encoding: the first frame links no program", async ({
	page,
}) => {
	const result = await coldLoad(page, {
		viewport: {outputEncoding: "linear"},
	});
	expectNoLinkInFrame(result, JSON.stringify(result));
});
