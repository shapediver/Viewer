import {expect, type Page} from "@playwright/test";
import {open, test} from "./harness";

/**
 * SS-10805: while the viewport is hidden, the scene programs are compiled in
 * slices, one slice per animation frame, so the page can repaint between
 * them (before, one synchronous step compiled all of them).
 *
 * The scene has 20 materials that need different programs and give 20
 * distinct estimated keys (type, clearcoat, sheen, alpha cutoff,
 * transparency and side change both the program and the estimate; flat
 * shading would not: the loader flattens these boxes anyway),
 * so 5 slices of 4 keys, and more than 4 programs. The tests count, by
 * animation frame:
 *
 * 1. `renderer.compile` calls: they are spread over at least 3 frames, and
 *    no frame before `VIEWPORT_VISIBLE` has more than one. One slice
 *    compiles its objects for the draw (`compileForDraw`, one call) and for
 *    the shadow depth (`compileShadowDepth`, none with shadows off). Without
 *    post-processing there are no further calls; with it, the frame after
 *    the last slice compiles the post-processing, with its own calls.
 *    The programs created per frame are counted as well: a slice frame (one
 *    compile call) creates at most 2 x 4 programs (a transparent double-sided
 *    material compiles two), and the busiest frame is far below the total, so
 *    a compile of everything in one frame fails.
 * 2. At `VIEWPORT_VISIBLE` every program of the renderer is ready
 *    (`isReady()`). That is a weak check: the frame before `VIEWPORT_VISIBLE`
 *    already draws, and without KHR_parallel_shader_compile `isReady()` is
 *    always true. The real proof is 3 (`stalls` with the extension,
 *    `firstUseInRender` without it).
 * 3. No program is linked (`gl.linkProgram`) or first used (`onFirstUse` of
 *    three.js: the first link status or info log query, which finishes the
 *    lazy link) inside `renderer.render`. With the extension, the first use
 *    of a program that the driver has not finished yet (COMPLETION_STATUS_KHR
 *    false) is counted as a stall. Without the extension (SwiftShader, CI)
 *    the first use must not be in a draw at all: each slice links its
 *    programs at once, and so do the contact shadow and the post-processing
 *    compile. With the extension a draw may run `onFirstUse` of a ready
 *    program, so only the stall counter applies there.
 * 4. After `VIEWPORT_VISIBLE` no program is created and no further
 *    `renderer.compile` runs.
 * 5. Objects removed before their slice is compiled are not compiled: no
 *    `renderer.compile` call gets an object that is no longer in the scene.
 * 6. The `LOADING_PROGRESS` events of the phase `shaders` (programs ready /
 *    total), before `VIEWPORT_VISIBLE`: there are some; the done count never
 *    drops between events (the ratio may, the total can rise with a second
 *    batch); without KHR the last event is complete (`done === total`; with
 *    KHR that depends on the driver's timing); in the base case
 *    the total equals the programs the hidden compiles created, so counting
 *    them twice fails; without KHR_parallel_shader_compile (each slice links
 *    its programs at once) the done count takes at least three values, one of
 *    them strictly between 0 and the final total, so "0 until the end, then a
 *    jump" fails. With the extension the driver decides when programs report
 *    ready, and the finish of the cycle can cancel the last event, so only
 *    that there are events and that done never drops is asserted.
 *    What the tracker guarantees by itself (done capped to the total,
 *    progress only goes up) is not asserted: it could never fail here.
 */

/** Keys of the different estimated programs the scene has (see above). */
const KEYS = 20;
/** Keys per slice: `COMPILE_PROGRAMS_PER_FRAME` in the rendering manager. */
const KEYS_PER_SLICE = 4;

interface Options {
	/** Adds SSAO before the scene. */
	ao?: boolean;
	/** Adds more objects and removes some after the first slice frame. */
	secondBatch?: boolean;
}

interface Result {
	visibleFrame: number;
	parallel: boolean;
	newPrograms: number;
	notReadyAtVisible: number;
	framesWithCompile: number;
	/** Frames before the show with more than one compile call. */
	framesOverOne: number;
	/** Whether the last of them is the last frame with a compile call. */
	overOneIsLast: boolean;
	compilesAfterVisible: number;
	programsCreatedAfterVisible: number;
	linkedInRender: number;
	firstUseInRender: number;
	stalls: number;
	canvasDraws: number;
	/** Most programs created in one frame with one compile call. */
	maxProgramsInSliceFrame: number;
	/** Objects passed to `renderer.compile` that were not in the scene. */
	compiledDetached: number;
	shaderEvents: number;
	shaderDoneValues: number;
	/** The done count of the shaders events before the show, in order. */
	shaderDoneSequence: number[];
	shaderLastDone: number;
	shaderLastTotal: number;
	/** Whether a done count is strictly between 0 and the last total. */
	shaderPartial: boolean;
	shaderDoneDropped: boolean;
}

test.describe.configure({timeout: 300_000});

/** Builds the scene of the cases, shows it and counts. */
async function run(page: Page, options: Options): Promise<Result> {
	await open(page);
	return page.evaluate(async (options) => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});
		const renderer = perf.renderer;
		const gl = perf.gl;
		if (options.ao) {
			perf.viewport.postProcessing.addEffect({
				type: SDV.POST_PROCESSING_EFFECT_TYPE.SSAO,
			});
			for (let i = 0; i < 2; i++)
				await new Promise((resolve) => requestAnimationFrame(resolve));
		}

		let frame = 0;
		let running = true;
		// programs created per frame (the ticks run once per frame)
		const created = new Map<number, number>();
		let lastPrograms = (renderer.info.programs ?? []).length;
		const tick = () => {
			const count = (renderer.info.programs ?? []).length;
			created.set(frame, Math.max(0, count - lastPrograms));
			lastPrograms = count;
			frame++;
			if (running) requestAnimationFrame(tick);
		};

		// compile calls per frame; the objects they get must be in the scene
		const compiles = new Map<number, number>();
		let compiledDetached = 0;
		const compile = renderer.compile.bind(renderer);
		renderer.compile = (...args: any[]) => {
			compiles.set(frame, (compiles.get(frame) ?? 0) + 1);
			const root = args[0];
			if (!root?.isScene)
				for (const child of root?.children ?? []) {
					let parent = child;
					while (parent && !parent.isScene) parent = parent.parent;
					if (!parent) compiledDetached++;
				}
			return compile(...args);
		};
		let rendering = 0;
		let canvasDraws = 0;
		const render = renderer.render.bind(renderer);
		renderer.render = (...args: unknown[]) => {
			rendering++;
			try {
				return render(...args);
			} finally {
				rendering--;
				if (renderer.getRenderTarget() === null) canvasDraws++;
			}
		};

		// the programs linked inside a render (the constructor of a three.js
		// WebGLProgram links)
		let linkedInRender = 0;
		const linkProgram = gl.linkProgram.bind(gl);
		gl.linkProgram = (program: WebGLProgram) => {
			if (rendering > 0) linkedInRender++;
			return linkProgram(program);
		};
		// The first use of a program (`onFirstUse`) reads its info log and
		// link status, which finishes the lazy link. Asking for
		// COMPLETION_STATUS_KHR first does not block.
		const parallel = gl.getExtension("KHR_parallel_shader_compile");
		const getProgramParameter = gl.getProgramParameter.bind(gl);
		const queried = new WeakSet<WebGLProgram>();
		let firstUseInRender = 0;
		let stalls = 0;
		const firstQuery = (program: WebGLProgram) => {
			if (queried.has(program)) return;
			queried.add(program);
			if (rendering === 0) return;
			firstUseInRender++;
			if (
				parallel &&
				!getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)
			)
				stalls++;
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

		const programs = () => renderer.info.programs ?? [];
		const programsBefore = programs().length;

		// 20 materials with different programs and estimated keys, one box
		// each. One box per material stays its own mesh: two would become one
		// static batch, whose object has a key of its own and sits in another
		// slice than the meshes. The default side is double, so a front one
		// differs from it.
		const DOUBLE = SDV.MATERIAL_SIDE.DOUBLE;
		const FRONT = SDV.MATERIAL_SIDE.FRONT;
		const MASK = {alphaMode: SDV.MATERIAL_ALPHA.MASK, alphaCutoff: 0.5};
		const kinds: any[] = [
			new SDV.MaterialStandardData({color: "#ff0000", side: FRONT}),
			new SDV.MaterialStandardData({color: "#00ff00", side: DOUBLE}),
			new SDV.MaterialStandardData({color: "#0000ff", transparent: true}),
			new SDV.MaterialStandardData({color: "#ffff00", clearcoat: 1}),
			new SDV.MaterialStandardData({color: "#ff00ff", sheen: 1}),
			new SDV.MaterialStandardData({color: "#888888", ...MASK}),
			new SDV.MaterialPhongData({color: "#44aa88"}),
			new SDV.MaterialLambertData({color: "#8844aa"}),
			new SDV.MaterialUnlitData({color: "#cccccc"}),
			new SDV.MaterialUnlitData({color: "#cccccc", transparent: true}),
			new SDV.MaterialPhongData({color: "#44aa88", side: FRONT}),
			new SDV.MaterialLambertData({color: "#8844aa", transparent: true}),
			new SDV.MaterialStandardData({
				color: "#ff8800",
				clearcoat: 1,
				side: FRONT,
			}),
			new SDV.MaterialStandardData({
				color: "#0088ff",
				clearcoat: 1,
				transparent: true,
			}),
			new SDV.MaterialStandardData({
				color: "#ff44aa",
				sheen: 1,
				side: FRONT,
			}),
			new SDV.MaterialStandardData({
				color: "#aa8844",
				side: FRONT,
				...MASK,
			}),
			// the last four are only used by the nodes the second batch removes
			new SDV.MaterialPhongData({color: "#ffaa44", transparent: true}),
			new SDV.MaterialLambertData({color: "#44aaff", side: FRONT}),
			new SDV.MaterialUnlitData({color: "#aaff44", side: FRONT}),
			new SDV.MaterialStandardData({
				color: "#44ffaa",
				sheen: 1,
				transparent: true,
			}),
		];
		const nodes: any[] = [];
		const addBox = (material: any, x: number, y: number, name: string) => {
			const geometry = perf.boxGeometry(
				[x * 1.2, y * 1.2, 0],
				[x * 1.2 + 0.8, y * 1.2 + 0.8, 0.8],
			);
			geometry.material = material;
			const node = new SDV.TreeNode(name);
			node.addData(geometry);
			SDV.sceneTree.root.addChild(node);
			return node;
		};
		kinds.forEach((material, index) => {
			nodes.push(addBox(material, index, 0, `box${index}`));
		});
		SDV.sceneTree.root.updateVersion();

		let visibleFrame = -1;
		let notReadyAtVisible = -1;
		let programsAtVisible = -1;
		let compilesAtVisible = -1;
		let atVisible = new Set<any>();
		const total = () => [...compiles.values()].reduce((a, b) => a + b, 0);
		SDV.addListener(SDV.EVENTTYPE.VIEWPORT.VIEWPORT_VISIBLE, () => {
			visibleFrame = frame;
			compilesAtVisible = total();
			const live = programs();
			programsAtVisible = live.length;
			notReadyAtVisible = live.filter(
				(program: any) => !program.isReady(),
			).length;
			atVisible = new Set(live);
		});

		// the loading progress before the viewport shows
		let shown = false;
		const shaderDone = new Set<number>();
		const shaderSequence: number[] = [];
		let shaderEvents = 0;
		let shaderDoneDropped = false;
		let shaderLastDone = -1;
		let shaderLastTotal = -1;
		SDV.addListener(SDV.EVENTTYPE.VIEWPORT.VIEWPORT_VISIBLE, () => {
			shown = true;
		});
		SDV.addListener(
			SDV.EVENTTYPE.VIEWPORT.LOADING_PROGRESS,
			(event: any) => {
				const progress = event.loadingProgress;
				if (shown || progress.phase !== SDV.LOADING_PHASE.SHADERS)
					return;
				shaderEvents++;
				if (progress.done < shaderLastDone) shaderDoneDropped = true;
				shaderLastDone = progress.done;
				shaderLastTotal = progress.total;
				shaderDone.add(progress.done);
				shaderSequence.push(progress.done);
			},
		);

		requestAnimationFrame(tick);
		perf.viewport.show = true;
		perf.viewport.update();

		if (options.secondBatch) {
			// after the first slice frame: more objects with new programs, and
			// some of the first batch removed
			for (let i = 0; i < 100 && compiles.size === 0; i++)
				await new Promise((resolve) => requestAnimationFrame(resolve));
			const more: any[] = [
				new SDV.MaterialPhongData({
					color: "#112233",
					transparent: true,
					side: FRONT,
				}),
				new SDV.MaterialLambertData({
					color: "#223344",
					transparent: true,
					side: FRONT,
				}),
				new SDV.MaterialUnlitData({
					color: "#334455",
					transparent: true,
					side: FRONT,
				}),
				new SDV.MaterialStandardData({
					color: "#445566",
					transparent: true,
					side: FRONT,
				}),
				new SDV.MaterialStandardData({
					color: "#556677",
					clearcoat: 1,
					transparent: true,
					side: FRONT,
				}),
				new SDV.MaterialStandardData({
					color: "#667788",
					sheen: 1,
					transparent: true,
					side: FRONT,
				}),
			];
			more.forEach((material, index) =>
				addBox(material, index, 3, `more${index}`),
			);
			// The nodes of the last four kinds (16 to 19) fill slice 5 alone:
			// slice 1 ran, so the removal reaches the objects before the slice
			// that holds them, and that slice finds nothing to compile.
			for (const node of nodes.splice(-4, 4))
				SDV.sceneTree.root.removeChild(node);
			SDV.sceneTree.root.updateVersion();
			perf.viewport.update();
		}

		for (let i = 0; i < 600 && visibleFrame < 0; i++)
			await new Promise((resolve) => requestAnimationFrame(resolve));
		// the first visible canvas frame, then a few more
		perf.viewport.render();
		await perf.nextFrame();
		for (let i = 0; i < 5; i++) {
			perf.viewport.render();
			await perf.nextFrame();
		}
		running = false;

		const hiddenFrames = [...compiles.entries()].filter(
			([index]) => index <= visibleFrame,
		);
		const over = hiddenFrames.filter(([, n]) => n > 1).map(([i]) => i);
		const live = programs();
		// slice frames: one compile call
		const sliceFrames = hiddenFrames
			.filter(([, n]) => n === 1)
			.map(([index]) => created.get(index) ?? 0);
		return {
			visibleFrame,
			parallel: !!parallel,
			newPrograms: programsAtVisible - programsBefore,
			notReadyAtVisible,
			framesWithCompile: hiddenFrames.length,
			framesOverOne: over.length,
			overOneIsLast:
				over.length === 0 ||
				over[over.length - 1] ===
					Math.max(...hiddenFrames.map(([i]) => i)),
			compilesAfterVisible: total() - compilesAtVisible,
			programsCreatedAfterVisible: live.filter(
				(program: any) => !atVisible.has(program),
			).length,
			linkedInRender,
			firstUseInRender,
			stalls,
			canvasDraws,
			maxProgramsInSliceFrame: Math.max(0, ...sliceFrames),
			compiledDetached,
			shaderEvents,
			shaderDoneValues: shaderDone.size,
			shaderDoneSequence: shaderSequence,
			shaderLastDone,
			shaderLastTotal,
			shaderPartial: shaderSequence.some(
				(done) => done > 0 && done < shaderLastTotal,
			),
			shaderDoneDropped,
		};
	}, options);
}

/** What holds in every case once the viewport is shown. */
function expectReadyAtVisible(result: Result, note: string) {
	expect(result.visibleFrame, note).toBeGreaterThan(0);
	// the scene needs more than the 4 programs of one slice
	expect(result.newPrograms, note).toBeGreaterThan(4);
	// 2. everything is ready when the viewport shows (with the extension)
	expect(result.notReadyAtVisible, note).toBe(0);
	// 4. nothing new after the viewport shows
	expect(result.compilesAfterVisible, note).toBe(0);
	expect(result.programsCreatedAfterVisible, note).toBe(0);
	// 3. no link, no blocked first use, and (without the extension) no first
	// use at all inside a draw
	expect(result.canvasDraws, note).toBeGreaterThan(0);
	expect(result.linkedInRender, note).toBe(0);
	expect(result.stalls, note).toBe(0);
	if (!result.parallel) expect(result.firstUseInRender, note).toBe(0);
	// no slice frame creates more than 2 x 4 programs, and the busiest one
	// is far below the total (all in one frame would fail)
	expect(result.maxProgramsInSliceFrame, note).toBeLessThanOrEqual(8);
	expect(result.maxProgramsInSliceFrame * 2, note).toBeLessThan(
		result.newPrograms,
	);
	// 5. nothing outside of the scene is compiled
	expect(result.compiledDetached, note).toBe(0);
	// 6. the shaders progress moves during the slices and ends complete
	expect(result.shaderEvents, note).toBeGreaterThan(0);
	// Without KHR the last event is complete. With KHR the programs report
	// ready at a time the driver decides, and the finish of the cycle drops
	// a pending event (events are one per frame), so how far the last event
	// got depends on timing: not asserted there.
	if (!result.parallel)
		expect(result.shaderLastDone, note).toBe(result.shaderLastTotal);
	expect(result.shaderDoneDropped, note).toBe(false);
	if (!result.parallel) {
		expect(result.shaderDoneValues, note).toBeGreaterThanOrEqual(3);
		expect(result.shaderPartial, note).toBe(true);
	}
}

test("SS-10805 the shader compile of a hidden scene is spread over frames and done before the viewport shows", async ({
	page,
}) => {
	const result = await run(page, {});
	const note = JSON.stringify(result);
	expectReadyAtVisible(result, note);
	// 1. spread over frames, a bounded number of compile calls per frame:
	// one compile call per slice with shadows off and no post-processing,
	// and one slice per frame
	expect(result.framesWithCompile, note).toBe(
		Math.ceil(KEYS / KEYS_PER_SLICE),
	);
	expect(result.framesOverOne, note).toBe(0);
	// 6. the total is the programs the hidden compiles created
	// (the total of the last event is the one of the last report: only the
	// done count of that report can be missing)
	expect(result.shaderLastTotal, note).toBe(result.newPrograms);
});

test("SS-10805 with ambient occlusion the slices stay spread and the post-processing is compiled before the show", async ({
	page,
}) => {
	const result = await run(page, {ao: true});
	const note = JSON.stringify(result);
	expectReadyAtVisible(result, note);
	// One frame per slice, and the frame after the last slice compiles the
	// post-processing with several calls (the one frame above one call).
	expect(result.framesWithCompile, note).toBe(
		Math.ceil(KEYS / KEYS_PER_SLICE) + 1,
	);
	expect(result.framesOverOne, note).toBe(1);
	expect(result.overOneIsLast, note).toBe(true);
});

test("SS-10805 objects added and removed between the slices are compiled before the show as well", async ({
	page,
}) => {
	const result = await run(page, {secondBatch: true});
	const note = JSON.stringify(result);
	expectReadyAtVisible(result, note);
	// Slice 5 holds only the 4 removed kinds, which have left the scene when
	// it runs: it makes no compile call (the filter of `compileNextSlice`).
	// So the first batch has 4 compile frames. Its last slice is full, so the
	// 6 added keys need ceil(6 / 4) = 2 slices more. Without the filter,
	// slice 5 would compile the 4 removed meshes: 7 frames and
	// `compiledDetached` 4.
	expect(result.framesWithCompile, note).toBe(
		Math.ceil(KEYS / KEYS_PER_SLICE) - 1 + Math.ceil(6 / KEYS_PER_SLICE),
	);
	expect(result.compiledDetached, note).toBe(0);
	expect(result.framesOverOne, note).toBe(0);
});
