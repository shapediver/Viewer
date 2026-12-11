import {expect, type Page} from "@playwright/test";
import {open, skipOnSoftwareRenderer, test} from "./harness";

/**
 * SS-10870: the viewer keeps the hashes of the programs this browser linked
 * before in localStorage (`shapediver.viewer.linkedPrograms`). A compile batch
 * whose programs are all on the list is linked in the compile step, before the
 * frame: the browser has them in its program cache, so that is fast, and the
 * background link (KHR_parallel_shader_compile) would ignore that cache. One
 * unknown program keeps the whole batch waiting in the background (SS-10836),
 * so a first visit never links synchronously.
 *
 * The signal for a synchronous link is the first read of the link status or
 * the info log of a program (`getProgramParameter(LINK_STATUS)`,
 * `getProgramInfoLog`) outside `renderer.render`: three.js does that in
 * `getUniforms()` (`onFirstUse`). The plain `linkProgram` calls of the compile
 * and the COMPLETION_STATUS_KHR polls of the background wait do not count.
 * Reads inside a frame are counted as `stalls` when the driver had not
 * finished the program, as in SS-10836.
 *
 * Each case shows the scene, changes `gemExitPointSearch` (new gem programs,
 * no shadows: gem programs with shadows take 3 to 12 s) and draws frames until
 * 5 animation frames in a row linked no program and a canvas frame followed.
 * GPU only: SwiftShader has no KHR_parallel_shader_compile and the feature is
 * off there.
 *
 * 1. First visit (empty storage): no program is linked in the compile step,
 *    frames are held until the programs report ready, no link in a frame, and
 *    the list holds more hashes afterwards.
 * 2. Return visit (same browser context: localStorage and the program cache
 *    persist): every program the change built was linked in the compile step
 *    (a forced link for each `linkProgram` outside a frame), no frame was held
 *    for more than `MAX_HELD_FRAMES`, and no link in a frame. This needs the
 *    browser to have the programs in its program cache: on the NVIDIA PC it
 *    has (a link above 150 ms would turn the list off and make the case fail).
 * 3. localStorage blocked (the getter throws), after a visit that filled the
 *    list: the same result as the first visit, and nothing throws.
 */

test.describe.configure({timeout: 180_000});

const STORAGE_KEY = "shapediver.viewer.linkedPrograms";

/**
 * Frames a return visit may hold for programs that were linked in the compile
 * step. The compile step runs in the frame of the change and the programs are
 * ready at once, so no frame is held; the one frame allowed covers the frame in
 * which the change is applied (the setter runs between two frames).
 */
const MAX_HELD_FRAMES = 1;

interface Result {
	/** Programs linked in `renderer.render`, by name. */
	inRender: string[];
	/** Programs linked outside a frame (`linkProgram` calls). */
	outside: number;
	/** Programs whose link status or info log was first read outside a frame. */
	forcedOutside: number;
	/** First reads in a frame of a program the driver had not finished. */
	stalls: number;
	canvasDraws: number;
	/** Animation frames from the change to the first canvas draw. */
	heldFrames: number;
	/** Programs linked outside / forced outside at the first canvas draw. */
	atFirstDraw: {outside: number; forcedOutside: number};
	/** Whether the last forced link was before the first canvas draw. */
	forcedBeforeDraw: boolean;
	/** Hashes on the list before and after the change. */
	listBefore: number;
	listAfter: number;
	errors: string[];
}

/** Opens the page, creates the viewport and counts links and first reads. */
async function prepare(page: Page) {
	await open(page);
	await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});
		const gl = perf.gl;
		const renderer = perf.renderer;
		const state = {
			inRender: [] as string[],
			outside: 0,
			forcedOutside: 0,
			stalls: 0,
			canvasDraws: 0,
			lastForcedSeq: 0,
			firstDrawSeq: 0,
			seq: 0,
			lastLink: 0,
			atFirstDraw: {outside: 0, forcedOutside: 0},
		};
		(window as any).__state = state;
		let rendering = 0;

		const programNames = new WeakMap<WebGLProgram, string>();
		const shaderNames = new WeakMap<WebGLShader, string>();
		const shaderSource = gl.shaderSource.bind(gl);
		gl.shaderSource = (shader: WebGLShader, source: string) => {
			const name = /#define SHADER_TYPE (\S+)/.exec(source)?.[1];
			if (name) shaderNames.set(shader, name);
			return shaderSource(shader, source);
		};
		const attachShader = gl.attachShader.bind(gl);
		gl.attachShader = (program: WebGLProgram, shader: WebGLShader) => {
			const name = shaderNames.get(shader);
			if (name) programNames.set(program, name);
			return attachShader(program, shader);
		};
		const linkProgram = gl.linkProgram.bind(gl);
		gl.linkProgram = (program: WebGLProgram) => {
			if (rendering > 0)
				state.inRender.push(programNames.get(program) ?? "?");
			else {
				state.outside++;
				state.lastLink = ++state.seq;
			}
			return linkProgram(program);
		};
		const parallel = gl.getExtension("KHR_parallel_shader_compile");
		const getProgramParameter = gl.getProgramParameter.bind(gl);
		const queried = new WeakSet<WebGLProgram>();
		const firstQuery = (program: WebGLProgram) => {
			if (queried.has(program)) return;
			queried.add(program);
			if (rendering === 0) {
				state.forcedOutside++;
				state.lastForcedSeq = ++state.seq;
			} else if (
				parallel &&
				!getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)
			)
				state.stalls++;
		};
		gl.getProgramParameter = (program: WebGLProgram, pname: number) => {
			if (!parallel || pname !== parallel.COMPLETION_STATUS_KHR)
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
			try {
				return render(...args);
			} finally {
				rendering--;
				if (renderer.getRenderTarget() === null) {
					state.canvasDraws++;
					if (state.firstDrawSeq === 0) {
						state.firstDrawSeq = ++state.seq;
						state.atFirstDraw = {
							outside: state.outside,
							forcedOutside: state.forcedOutside,
						};
					}
				}
			}
		};

		// plane tracing, where the exit point search has an effect
		perf.viewport.gemTracing = "facets";
		perf.addBoxes(
			3,
			new SDV.MaterialGemData({refractionIndex: 2.42, dispersion: 0.044}),
		);
	});
}

/** Shows the scene and waits for a settled frame. */
async function show(page: Page) {
	await page.evaluate(async () => {
		const perf = (window as any).__perf;
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.nextFrame();
		await perf.nextFrame();
	});
}

/** The number of hashes on the list in this page's storage. */
async function listSize(page: Page): Promise<number> {
	return page.evaluate((key) => {
		try {
			const text = localStorage.getItem(key);
			if (!text) return 0;
			// an array of {key, hashes, off?}, one entry per GPU and browser
			const entries = JSON.parse(text);
			if (!Array.isArray(entries)) return 0;
			return entries.reduce(
				(sum: number, e: {hashes?: unknown[]}) =>
					sum + (Array.isArray(e?.hashes) ? e.hashes.length : 0),
				0,
			);
		} catch {
			return -1;
		}
	}, STORAGE_KEY);
}

/**
 * Opens the page, shows the scene, changes `gemExitPointSearch` and draws
 * frames until the window settled (see the header).
 */
async function visit(page: Page): Promise<Result> {
	const errors: string[] = [];
	const onError = (error: Error) => errors.push(error.message);
	page.on("pageerror", onError);
	await prepare(page);
	await show(page);
	const listBefore = await listSize(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const state = (window as any).__state;
		const frame = () =>
			new Promise<void>((resolve) =>
				requestAnimationFrame(() => resolve()),
			);
		state.inRender.length = 0;
		state.outside = 0;
		state.forcedOutside = 0;
		state.stalls = 0;
		state.canvasDraws = 0;
		state.firstDrawSeq = 0;
		state.lastForcedSeq = 0;
		state.lastLink = 0;
		state.atFirstDraw = {outside: 0, forcedOutside: 0};
		perf.viewport.gemExitPointSearch = "exact";
		let heldFrames = 0;
		let quiet = 0;
		let links = state.outside;
		let settled = false;
		for (let i = 0; i < 600; i++) {
			perf.viewport.render();
			await frame();
			if (state.canvasDraws === 0) heldFrames++;
			quiet = state.outside === links ? quiet + 1 : 0;
			links = state.outside;
			if (quiet >= 5 && state.canvasDraws > 0) {
				settled = true;
				break;
			}
		}
		return {
			settled,
			inRender: [...state.inRender],
			outside: state.outside,
			forcedOutside: state.forcedOutside,
			stalls: state.stalls,
			canvasDraws: state.canvasDraws,
			heldFrames,
			atFirstDraw: {...state.atFirstDraw},
			forcedBeforeDraw: state.lastForcedSeq < state.firstDrawSeq,
		};
	});
	page.off("pageerror", onError);
	expect(result.settled, "the window did not settle").toBe(true);
	const listAfter = await listSize(page);
	return {...result, listBefore, listAfter, errors};
}

/** What a visit without a synchronous link must look like. */
function expectBackgroundWait(result: Result, note: string) {
	expect(result.canvasDraws, note).toBeGreaterThan(0);
	// the change built programs
	expect(result.outside, note).toBeGreaterThan(0);
	// no program was linked in the compile step
	expect(result.forcedOutside, note).toBe(0);
	// the frames were held until the programs reported ready
	expect(result.heldFrames, note).toBeGreaterThan(0);
	// nothing linked in a frame, no first read blocked
	expect(result.inRender, note).toEqual([]);
	expect(result.stalls, note).toBe(0);
	expect(result.errors, note).toEqual([]);
}

test("SS-10870 first visit: no program is linked in the compile step, the list is filled", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(page, "no parallel shader compile");
	await page.goto("/index.html");
	expect(await listSize(page)).toBe(0);
	const result = await visit(page);
	const note = JSON.stringify(result);
	expectBackgroundWait(result, note);
	// the programs that reported ready are on the list now
	expect(result.listAfter, note).toBeGreaterThan(result.listBefore);
});

test("SS-10870 return visit: the known programs are linked in the compile step", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(page, "no parallel shader compile");
	// the first visit builds the programs and fills the list
	await page.goto("/index.html");
	const first = await visit(page);
	expect(first.listAfter, JSON.stringify(first)).toBeGreaterThan(0);

	// the same context: localStorage and the program cache are still there
	const result = await visit(page);
	const note = JSON.stringify({first, result});
	expect(result.canvasDraws, note).toBeGreaterThan(0);
	expect(result.outside, note).toBeGreaterThan(0);
	expect(result.inRender, note).toEqual([]);
	expect(result.stalls, note).toBe(0);
	expect(result.errors, note).toEqual([]);
	// the list was read: the programs were linked in the compile step, and
	// that was before the first canvas draw
	expect(result.forcedOutside, note).toBeGreaterThan(0);
	expect(result.atFirstDraw.forcedOutside, note).toBe(
		result.atFirstDraw.outside,
	);
	// every program was linked in the compile step (the browser had them in
	// its cache, so no link was slow enough to turn the list off): no frame
	// waited for a background link
	expect(result.forcedOutside, note).toBe(result.outside);
	expect(result.forcedBeforeDraw, note).toBe(true);
	expect(result.heldFrames, note).toBeLessThanOrEqual(MAX_HELD_FRAMES);
});

test("SS-10870 localStorage blocked: the same result as the first visit, nothing throws", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(page, "no parallel shader compile");
	// a visit that fills the list, so a working storage would link at once
	await page.goto("/index.html");
	const first = await visit(page);
	expect(first.listAfter, JSON.stringify(first)).toBeGreaterThan(0);

	await page.addInitScript(() => {
		Object.defineProperty(window, "localStorage", {
			get() {
				throw new DOMException("denied", "SecurityError");
			},
		});
	});
	const errors: string[] = [];
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});
	// `visit` opens the page again, the init script runs there too
	const result = await visit(page);
	const blocked = await page.evaluate(() => {
		try {
			return (window as any).localStorage === undefined;
		} catch {
			return true;
		}
	});
	expect(blocked, "the init script did not block localStorage").toBe(true);
	const note = JSON.stringify({result, errors});
	expectBackgroundWait(result, note);
	expect(errors.filter((text) => /denied|localStorage/i.test(text))).toEqual(
		[],
	);
});
