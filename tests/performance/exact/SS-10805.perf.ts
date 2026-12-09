import {expect, type Page} from "@playwright/test";
import {open, test} from "./harness";

/**
 * SS-10805: while the viewport is hidden, the scene programs are compiled in
 * slices, one slice per animation frame, so the page can repaint between
 * them (before, one synchronous step compiled all of them).
 *
 * The scene has 15 materials that need different programs (more than 12
 * distinct estimated keys, so at least 3 slices of 4, and more than 4
 * programs). The tests count, by animation frame:
 *
 * 1. `renderer.compile` calls: they are spread over at least 3 frames, and
 *    no frame before `VIEWPORT_VISIBLE` has more than one. One slice
 *    compiles its objects for the draw (`compileForDraw`, one call) and for
 *    the shadow depth (`compileShadowDepth`, none with shadows off). Without
 *    post-processing there are no further calls; with it, the frame after
 *    the last slice compiles the post-processing, with its own calls.
 * 2. At `VIEWPORT_VISIBLE` every program of the renderer is ready
 *    (`isReady()`). That is only a real check with KHR_parallel_shader_compile:
 *    without it `isReady()` is always true, and the proof is 3.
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
 */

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
		const tick = () => {
			frame++;
			if (running) requestAnimationFrame(tick);
		};

		// compile calls per frame
		const compiles = new Map<number, number>();
		const compile = renderer.compile.bind(renderer);
		renderer.compile = (...args: unknown[]) => {
			compiles.set(frame, (compiles.get(frame) ?? 0) + 1);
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

		// 15 materials with different programs, two boxes each
		const kinds: any[] = [
			new SDV.MaterialStandardData({color: "#ff0000"}),
			new SDV.MaterialStandardData({
				color: "#00ff00",
				side: SDV.MATERIAL_SIDE.DOUBLE,
			}),
			new SDV.MaterialStandardData({color: "#0000ff", transparent: true}),
			new SDV.MaterialStandardData({color: "#ffff00", clearcoat: 1}),
			new SDV.MaterialStandardData({
				color: "#ff00ff",
				sheenColor: "#ffffff",
				sheenRoughness: 0.5,
			}),
			new SDV.MaterialStandardData({color: "#888888", iridescence: 1}),
			new SDV.MaterialStandardData({color: "#aa8844", anisotropy: 0.5}),
			new SDV.MaterialPhongData({color: "#44aa88"}),
			new SDV.MaterialLambertData({color: "#8844aa"}),
			new SDV.MaterialUnlitData({color: "#cccccc"}),
			new SDV.MaterialUnlitData({color: "#cccccc", transparent: true}),
			new SDV.MaterialPhongData({
				color: "#44aa88",
				side: SDV.MATERIAL_SIDE.DOUBLE,
			}),
			new SDV.MaterialLambertData({color: "#8844aa", transparent: true}),
			new SDV.MaterialStandardData({
				color: "#ff8800",
				clearcoat: 1,
				side: SDV.MATERIAL_SIDE.DOUBLE,
			}),
			new SDV.MaterialStandardData({
				color: "#0088ff",
				clearcoat: 1,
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
			for (let i = 0; i < 2; i++)
				nodes.push(addBox(material, index, i, `box${index}_${i}`));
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
					side: SDV.MATERIAL_SIDE.DOUBLE,
				}),
				new SDV.MaterialLambertData({
					color: "#223344",
					side: SDV.MATERIAL_SIDE.DOUBLE,
				}),
				new SDV.MaterialUnlitData({
					color: "#334455",
					side: SDV.MATERIAL_SIDE.DOUBLE,
				}),
				new SDV.MaterialStandardData({
					color: "#445566",
					iridescence: 1,
					transparent: true,
				}),
				new SDV.MaterialStandardData({
					color: "#556677",
					sheenColor: "#ffffff",
					sheenRoughness: 0.5,
					side: SDV.MATERIAL_SIDE.DOUBLE,
				}),
				new SDV.MaterialStandardData({
					color: "#667788",
					anisotropy: 0.5,
					side: SDV.MATERIAL_SIDE.DOUBLE,
				}),
			];
			more.forEach((material, index) =>
				addBox(material, index, 3, `more${index}`),
			);
			for (const node of nodes.splice(0, 4))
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
}

test("SS-10805 the shader compile of a hidden scene is spread over frames and done before the viewport shows", async ({
	page,
}) => {
	const result = await run(page, {});
	const note = JSON.stringify(result);
	expectReadyAtVisible(result, note);
	// 1. spread over frames, a bounded number of compile calls per frame:
	// at least 3 slices (more than 12 estimated keys, at most 4 per slice),
	// one compile call per slice with shadows off and no post-processing
	expect(result.framesWithCompile, note).toBeGreaterThanOrEqual(3);
	expect(result.framesOverOne, note).toBe(0);
});

test("SS-10805 with ambient occlusion the slices stay spread and the post-processing is compiled before the show", async ({
	page,
}) => {
	const result = await run(page, {ao: true});
	const note = JSON.stringify(result);
	expectReadyAtVisible(result, note);
	expect(result.framesWithCompile, note).toBeGreaterThanOrEqual(3);
	// The slice frames have at most one compile call. The frame after the
	// last slice compiles the post-processing with several calls, so it
	// may be the one frame above that.
	expect(result.framesOverOne, note).toBeLessThanOrEqual(1);
	expect(result.overOneIsLast, note).toBe(true);
});

test("SS-10805 objects added and removed between the slices are compiled before the show as well", async ({
	page,
}) => {
	const result = await run(page, {secondBatch: true});
	const note = JSON.stringify(result);
	expectReadyAtVisible(result, note);
	expect(result.framesWithCompile, note).toBeGreaterThanOrEqual(3);
	expect(result.framesOverOne, note).toBe(0);
});
