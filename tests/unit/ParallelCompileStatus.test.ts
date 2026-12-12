import {expect, test} from "@playwright/test";
import * as THREE from "three";
import {ViewerPMREMGenerator} from "../../rendering-engine/rendering-engine-threejs/src/loaders/ViewerPMREMGenerator";
import {
	PARALLEL_COMPILE_MAX_GAP,
	PARALLEL_COMPILE_PROBE_AGE,
	PARALLEL_COMPILE_WAIT_LIMIT,
	ParallelCompileWait,
	canWaitForParallelCompile,
	dropParallelCompileProbe,
	startParallelCompileProbe,
} from "../../rendering-engine/rendering-engine-threejs/src/managers/ParallelCompileStatus";
import {RenderingManager} from "../../rendering-engine/rendering-engine-threejs/src/managers/RenderingManager";

const COMPLETION_STATUS_KHR = 0x91b1;
/** One animation frame. */
const FRAME = 16;

/** `performance.now()` under the control of the test. */
let now = 0;
const realNow = performance.now.bind(performance);
test.beforeEach(() => {
	now = 1000;
	performance.now = () => now;
});
test.afterEach(() => {
	performance.now = realNow;
});

/** Moves the clock by `ms` in frames and calls `check` after each frame. */
function runFrames(ms: number, check: () => void) {
	for (let t = 0; t < ms; t += FRAME) {
		now += FRAME;
		check();
	}
}

/**
 * A renderer with the extension (or without) whose context reports the probe
 * program as ready when `probeReady` says so.
 */
function fakeRenderer(options: {extension?: boolean; probeReady?: boolean}) {
	const calls: string[] = [];
	const control = {lost: false, probeReady: options.probeReady ?? true};
	const gl = {
		VERTEX_SHADER: 1,
		FRAGMENT_SHADER: 2,
		createProgram: () => ({program: true}),
		createShader: () => ({shader: true}),
		shaderSource: () => calls.push("shaderSource"),
		compileShader: () => calls.push("compileShader"),
		attachShader: () => calls.push("attachShader"),
		linkProgram: () => calls.push("linkProgram"),
		flush: () => calls.push("flush"),
		deleteShader: () => calls.push("deleteShader"),
		deleteProgram: () => calls.push("deleteProgram"),
		getProgramParameter: (_program: unknown, pname: number) => {
			calls.push("getProgramParameter");
			expect(pname).toBe(COMPLETION_STATUS_KHR);
			// a lost context reports nothing as ready
			return control.lost ? null : control.probeReady;
		},
		isContextLost: () => control.lost,
	};
	const extension = options.extension ?? true;
	const renderer = {
		extensions: {
			has: (name: string) =>
				extension && name === "KHR_parallel_shader_compile",
			get: () => ({COMPLETION_STATUS_KHR}),
		},
		getContext: () => gl,
	} as unknown as THREE.WebGLRenderer;
	const warnings: string[] = [];
	const count = (name: string) => calls.filter((c) => c === name).length;
	return {renderer, calls, count, control, warnings};
}

/** A renderer whose probe was linked, with the warnings collected. */
function probedRenderer(probeReady: boolean) {
	const fake = fakeRenderer({probeReady});
	startParallelCompileProbe(fake.renderer, (message) =>
		fake.warnings.push(message),
	);
	return fake;
}

test.describe("status", () => {
	test("without the extension nothing is linked and nothing waits", () => {
		const {renderer, calls} = fakeRenderer({extension: false});
		startParallelCompileProbe(renderer);
		expect(calls).toEqual([]);
		expect(canWaitForParallelCompile(renderer)).toBe(false);
		expect(new ParallelCompileWait(renderer).expired()).toBe(true);
	});

	test("the probe is linked and sent to the driver at once", () => {
		const {calls} = probedRenderer(true);
		expect(calls.indexOf("flush")).toBeGreaterThan(
			calls.indexOf("linkProgram"),
		);
	});

	test("a probe that is ready keeps the waits and is not read again", () => {
		const {renderer, count, warnings} = probedRenderer(true);
		expect(canWaitForParallelCompile(renderer)).toBe(true);
		expect(count("deleteProgram")).toBe(1);
		runFrames(2 * PARALLEL_COMPILE_PROBE_AGE, () =>
			expect(canWaitForParallelCompile(renderer)).toBe(true),
		);
		expect(count("getProgramParameter")).toBe(1);
		expect(warnings).toEqual([]);
	});

	test("a probe that is ready late keeps the waits", () => {
		const {renderer, control, warnings} = probedRenderer(false);
		runFrames(PARALLEL_COMPILE_PROBE_AGE / 2, () =>
			canWaitForParallelCompile(renderer),
		);
		control.probeReady = true;
		runFrames(2 * PARALLEL_COMPILE_PROBE_AGE, () =>
			expect(canWaitForParallelCompile(renderer)).toBe(true),
		);
		expect(warnings).toEqual([]);
	});

	test("a probe that stays not ready stops every later wait and warns once to the registered logger", () => {
		const {renderer, warnings} = probedRenderer(false);
		let waits = 0;
		runFrames(2 * PARALLEL_COMPILE_PROBE_AGE, () => {
			if (canWaitForParallelCompile(renderer)) waits++;
		});
		// the probe had its time, counted from check to check
		expect(waits * FRAME).toBeGreaterThanOrEqual(
			PARALLEL_COMPILE_PROBE_AGE - PARALLEL_COMPILE_MAX_GAP,
		);
		expect(waits * FRAME).toBeLessThanOrEqual(PARALLEL_COMPILE_PROBE_AGE);
		expect(canWaitForParallelCompile(renderer)).toBe(false);
		expect(new ParallelCompileWait(renderer).expired()).toBe(true);
		expect(warnings).toHaveLength(1);
	});

	test("a jump of the clock counts as one short gap for the probe", () => {
		const {renderer, warnings} = probedRenderer(false);
		// a fake clock that jumps an hour, as page.clock.pauseAt does
		now += 3_600_000;
		expect(canWaitForParallelCompile(renderer)).toBe(true);
		now += 3_600_000;
		expect(canWaitForParallelCompile(renderer)).toBe(true);
		expect(warnings).toEqual([]);
	});

	test("a probe of a lost context is not read and does not count", () => {
		const {renderer, control, count, warnings} = probedRenderer(false);
		control.lost = true;
		runFrames(2 * PARALLEL_COMPILE_PROBE_AGE, () =>
			expect(canWaitForParallelCompile(renderer)).toBe(true),
		);
		expect(count("getProgramParameter")).toBe(0);
		expect(warnings).toEqual([]);
	});

	test("a dropped probe is not read", () => {
		const {renderer, count, warnings} = probedRenderer(false);
		dropParallelCompileProbe(renderer);
		runFrames(2 * PARALLEL_COMPILE_PROBE_AGE, () =>
			expect(canWaitForParallelCompile(renderer)).toBe(true),
		);
		expect(count("getProgramParameter")).toBe(0);
		expect(warnings).toEqual([]);
	});

	test("a wait expires after the limit, without a warning", () => {
		const {renderer, warnings} = probedRenderer(true);
		const wait = new ParallelCompileWait(renderer);
		let checks = 0;
		runFrames(PARALLEL_COMPILE_WAIT_LIMIT - FRAME, () => {
			expect(wait.expired()).toBe(false);
			checks++;
		});
		now += FRAME;
		expect(wait.expired()).toBe(true);
		// the wait ran for the limit, counted from check to check
		expect(checks * FRAME).toBeGreaterThan(
			PARALLEL_COMPILE_WAIT_LIMIT - 2 * FRAME,
		);
		// the expired wait stays expired
		expect(wait.expired()).toBe(true);
		expect(warnings).toEqual([]);
	});

	test("an expired wait does not turn background waiting off", () => {
		const {renderer, warnings} = probedRenderer(true);
		const wait = new ParallelCompileWait(renderer);
		runFrames(PARALLEL_COMPILE_WAIT_LIMIT, () => wait.expired());
		expect(wait.expired()).toBe(true);
		expect(canWaitForParallelCompile(renderer)).toBe(true);
		// a new wait starts fresh and runs for the whole limit again
		const next = new ParallelCompileWait(renderer);
		expect(next.expired()).toBe(false);
		runFrames(PARALLEL_COMPILE_WAIT_LIMIT - 2 * FRAME, () =>
			expect(next.expired()).toBe(false),
		);
		runFrames(2 * FRAME, () => next.expired());
		expect(next.expired()).toBe(true);
		expect(canWaitForParallelCompile(renderer)).toBe(true);
		expect(warnings).toEqual([]);
	});

	test("a jump of the clock counts as one short gap for a wait", () => {
		const {renderer, warnings} = probedRenderer(true);
		const wait = new ParallelCompileWait(renderer);
		now += 3_600_000;
		expect(wait.expired()).toBe(false);
		runFrames(
			PARALLEL_COMPILE_WAIT_LIMIT - PARALLEL_COMPILE_MAX_GAP - FRAME,
			() => expect(wait.expired()).toBe(false),
		);
		expect(warnings).toEqual([]);
	});
});

test.describe("viewport", () => {
	/** The fields of RenderingManager that the compile wait reads and writes. */
	function fakeManager(renderer: THREE.WebGLRenderer) {
		const live: {isReady(): boolean}[] = [];
		const proto = RenderingManager.prototype as any;
		const manager = {
			_renderingEngine: {
				renderer,
				environmentGeometryManager: {contactShadow: null},
				// the shader counts of the loading progress (SS-10802)
				loadingProgressManager: {addWork: () => {}, skip: () => {}},
			},
			_compileBatches: [] as {
				programs: Set<unknown>;
				wait: ParallelCompileWait;
			}[],
			_compileSkippedFrame: false,
			_activeRendering: false,
			_beautyFadeLastStep: 3,
			_compiledFor: null,
			// the programs of the loading cycle and the compile slices of a
			// hidden viewport (SS-10805); the fake viewport is shown
			_cyclePrograms: new Set<unknown>(),
			_cycleLinked: new Set<unknown>(),
			_compileSlices: [] as unknown[],
			_hidden: false,
			live,
			livePrograms: () => [...live],
			sceneDraw: () => "canvas",
			// a compile creates one program that never reports ready
			compileForDraw: () => live.push({isReady: () => false}),
			compileShadowDepth: () => {},
			// no smooth line batches (SS-10875)
			compileScreenLineDepth: () => {},
			// the lights stay as they are: the fake has none
			withLightsOff: (draw: () => void) => draw(),
			// no post-processing chain to compile (SS-10519)
			renderPostProcessing: () => false,
			waitForNewPrograms: proto.waitForNewPrograms,
			countProgramsDone: proto.countProgramsDone,
		};
		return {
			manager,
			startCompile: () =>
				proto.startCompile.call(
					manager,
					new THREE.Scene(),
					new THREE.PerspectiveCamera(),
					null,
				),
			shadersCompiled: (): boolean => proto.shadersCompiled.call(manager),
			forgetPendingCompile: () =>
				proto.forgetPendingCompile.call(manager),
		};
	}

	test("the viewport stops waiting after the limit, and later updates wait again", () => {
		const {renderer, warnings} = probedRenderer(true);
		const {manager, startCompile, shadersCompiled} = fakeManager(renderer);

		startCompile();
		expect(manager._compileBatches).toHaveLength(1);
		runFrames(PARALLEL_COMPILE_WAIT_LIMIT - FRAME, () =>
			expect(shadersCompiled()).toBe(false),
		);
		now += FRAME;
		expect(shadersCompiled()).toBe(true);
		expect(manager._compileBatches).toHaveLength(0);
		// the skipped frames are drawn now
		expect(manager._activeRendering).toBe(true);
		expect(manager._beautyFadeLastStep).toBe(-1);
		expect(warnings).toEqual([]);

		// the next update compiles and waits in the background again (SS-10836)
		startCompile();
		expect(manager._compileBatches).toHaveLength(1);
		expect(shadersCompiled()).toBe(false);
		runFrames(PARALLEL_COMPILE_WAIT_LIMIT - 2 * FRAME, () =>
			expect(shadersCompiled()).toBe(false),
		);
		runFrames(2 * FRAME, () => shadersCompiled());
		expect(shadersCompiled()).toBe(true);
		expect(warnings).toEqual([]);
	});

	test("a wait that runs out elsewhere does not end the wait of the viewport", () => {
		const {renderer} = probedRenderer(true);
		const {manager, startCompile, shadersCompiled} = fakeManager(renderer);
		// another wait (the prefilter) starts first and runs out while the
		// wait of the viewport is still young
		const other = new ParallelCompileWait(renderer);
		runFrames(PARALLEL_COMPILE_WAIT_LIMIT / 2, () => other.expired());
		startCompile();
		let guard = 0;
		while (!other.expired() && guard++ < 1000) {
			now += FRAME;
			expect(shadersCompiled()).toBe(false);
		}
		expect(other.expired()).toBe(true);
		// the wait of the viewport has run for about half the limit only
		expect(shadersCompiled()).toBe(false);
		expect(manager._compileBatches).toHaveLength(1);
		expect(canWaitForParallelCompile(renderer)).toBe(true);
	});

	test("a probe that stays not ready ends a running wait long before the limit", () => {
		const {renderer, warnings} = probedRenderer(false);
		const {manager, startCompile, shadersCompiled} = fakeManager(renderer);
		startCompile();
		let waited = 0;
		runFrames(PARALLEL_COMPILE_WAIT_LIMIT, () => {
			if (!shadersCompiled()) waited += FRAME;
		});
		expect(waited).toBeLessThanOrEqual(PARALLEL_COMPILE_PROBE_AGE);
		expect(manager._compileBatches).toHaveLength(0);
		expect(warnings).toHaveLength(1);
	});

	test("a compile during a wait gets its own limit (SS-10836)", () => {
		const {renderer} = probedRenderer(true);
		const {manager, startCompile, shadersCompiled} = fakeManager(renderer);
		startCompile();
		// join the running wait half a second before its limit
		runFrames(PARALLEL_COMPILE_WAIT_LIMIT - 500, () => shadersCompiled());
		const before = manager.live.length;
		startCompile();
		// the program of the second compile reports ready at once, so only
		// the program of the first compile stays pending
		for (const program of manager.live.slice(before))
			program.isReady = () => true;
		expect(manager._compileBatches).toHaveLength(2);
		expect(manager._compileBatches[1].wait).not.toBe(
			manager._compileBatches[0].wait,
		);
		let waited = 0;
		runFrames(2 * PARALLEL_COMPILE_WAIT_LIMIT, () => {
			if (!shadersCompiled()) waited += FRAME;
		});
		// the frame is released when the limit of the FIRST compile expires
		// (about 0.5 s later), not one limit after the second compile (one
		// clock restarted for all pending programs would wait the full limit)
		expect(waited).toBeLessThanOrEqual(500 + 2 * FRAME);
		expect(waited).toBeLessThan(PARALLEL_COMPILE_WAIT_LIMIT / 2);
		expect(manager._compileBatches).toHaveLength(0);
	});

	test("programs that report ready end the wait at once", () => {
		const {renderer} = probedRenderer(true);
		const {manager, startCompile, shadersCompiled} = fakeManager(renderer);
		startCompile();
		for (const program of manager.livePrograms())
			program.isReady = () => true;
		expect(shadersCompiled()).toBe(true);
		expect(manager._compileBatches).toHaveLength(0);
	});

	test("a lost context forgets the pending programs, the wait and the probe", () => {
		const {renderer, count} = probedRenderer(false);
		const {manager, startCompile, forgetPendingCompile} =
			fakeManager(renderer);
		startCompile();
		const reads = count("getProgramParameter");
		forgetPendingCompile();
		expect(manager._compileBatches).toHaveLength(0);
		runFrames(2 * PARALLEL_COMPILE_PROBE_AGE, () =>
			expect(canWaitForParallelCompile(renderer)).toBe(true),
		);
		expect(count("getProgramParameter")).toBe(reads);
	});
});

test.describe("environment map prefilter", () => {
	function fakeGenerator(renderer: THREE.WebGLRenderer) {
		(renderer as any).properties = {
			get: () => ({currentProgram: {isReady: () => false}}),
		};
		const generator = new ViewerPMREMGenerator(renderer);
		const material = new THREE.MeshBasicMaterial();
		const wait = (): Promise<void> =>
			(generator as any).waitForPrograms([material]);
		return {generator, wait};
	}

	/** Moves the clock in 100 ms steps, letting the 5 ms polls run between. */
	async function advance(ms: number, done: () => boolean) {
		for (let t = 0; t < ms && !done(); t += 100) {
			now += 100;
			await new Promise((resolve) => setTimeout(resolve, 8));
		}
	}

	test("the prefilter wait ends after the limit, and the next one waits again", async () => {
		const {renderer, warnings} = probedRenderer(true);
		const {generator, wait} = fakeGenerator(renderer);
		let done = false;
		const waiting = wait().then(() => (done = true));
		await advance(PARALLEL_COMPILE_WAIT_LIMIT / 2, () => done);
		expect(done).toBe(false);
		await advance(2 * PARALLEL_COMPILE_WAIT_LIMIT, () => done);
		await waiting;
		expect(done).toBe(true);
		expect(warnings).toEqual([]);

		// waits again: it does not resolve while the clock stands
		let second = false;
		const next = wait().then(() => (second = true));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(second).toBe(false);
		await advance(2 * PARALLEL_COMPILE_WAIT_LIMIT, () => second);
		await next;
		expect(second).toBe(true);
		expect(warnings).toEqual([]);
		generator.dispose();
	});

	test("a probe that stays not ready ends the prefilter wait long before the limit", async () => {
		const {renderer, warnings} = probedRenderer(false);
		const {generator, wait} = fakeGenerator(renderer);
		let done = false;
		const waiting = wait().then(() => (done = true));
		await advance(2 * PARALLEL_COMPILE_PROBE_AGE, () => done);
		expect(done).toBe(true);
		await waiting;
		expect(warnings).toHaveLength(1);
		generator.dispose();
	});
});
