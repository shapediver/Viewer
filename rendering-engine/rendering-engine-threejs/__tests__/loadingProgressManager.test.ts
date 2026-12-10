import {LoadingProgressReporter} from "@shapediver/viewer.shared.services";
import {LOADING_PHASE, VISIBILITY_MODE} from "@shapediver/viewer.shared.types";
import {
	LoadingProgressManager,
	sessionCountsForViewport,
	shaderProgressCounts,
	shaderProgressReport,
} from "../src/managers/LoadingProgressManager";

// Some local installs resolve an ESM-only `uuid` that ts-jest cannot load.
// Virtual: CI's install does not resolve `uuid` from this package.
jest.mock(
	"uuid",
	() => ({
		parse: () => new Uint8Array(16),
		stringify: () => "00000000-0000-0000-0000-000000000000",
		v4: () => "00000000-0000-0000-0000-000000000000",
	}),
	{virtual: true},
);

/**
 * SS-10802: the manager sends the loading progress at most once per frame.
 */

describe("LoadingProgressManager", () => {
	let frames: Map<number, () => void>;
	let nextFrame: number;
	let events: {viewportId: string; loadingProgress: any}[];
	let manager: LoadingProgressManager;
	const reporter = LoadingProgressReporter.instance;

	const runFrames = () => {
		const callbacks = [...frames.values()];
		frames.clear();
		for (const callback of callbacks) callback();
	};

	beforeEach(() => {
		frames = new Map();
		nextFrame = 1;
		events = [];
		(globalThis as any).requestAnimationFrame = (cb: () => void) => {
			frames.set(nextFrame, cb);
			return nextFrame++;
		};
		(globalThis as any).cancelAnimationFrame = (handle: number) => {
			frames.delete(handle);
		};
		manager = new LoadingProgressManager("viewport", {
			emitEvent: (_type, event) => {
				events.push(event);
			},
		});
	});

	afterEach(() => {
		manager.close();
		delete (globalThis as any).requestAnimationFrame;
		delete (globalThis as any).cancelAnimationFrame;
	});

	it("sends one event per frame for many changes", () => {
		for (let i = 0; i < 10; i++) {
			reporter.addTotal(LOADING_PHASE.DOWNLOAD, 1);
			reporter.addDone(LOADING_PHASE.DOWNLOAD, 1);
		}
		expect(events).toHaveLength(0);
		expect(frames.size).toBe(1);
		runFrames();
		expect(events).toHaveLength(1);
		expect(events[0].viewportId).toBe("viewport");
		expect(events[0].loadingProgress).toBe(manager.value);
	});

	it("sends nothing without a change", () => {
		reporter.addTotal(LOADING_PHASE.DOWNLOAD, 1);
		runFrames();
		expect(events).toHaveLength(1);
		manager.addWork(LOADING_PHASE.DOWNLOAD, 0, 0);
		expect(frames.size).toBe(0);
		runFrames();
		expect(events).toHaveLength(1);
	});

	it("sends progress 1 synchronously on finish and cancels the frame", () => {
		reporter.addTotal(LOADING_PHASE.DOWNLOAD, 2);
		reporter.addDone(LOADING_PHASE.DOWNLOAD, 1);
		expect(frames.size).toBe(1);
		manager.finish();
		expect(frames.size).toBe(0);
		expect(events).toHaveLength(1);
		expect(events[0].loadingProgress.progress).toBe(1);
		expect(events[0].loadingProgress.phase).toBe(LOADING_PHASE.FIRST_FRAME);
		expect(manager.value.progress).toBe(1);
		runFrames();
		expect(events).toHaveLength(1);
	});

	it("starts a new cycle", () => {
		manager.finish();
		expect(events).toHaveLength(1);
		reporter.addTotal(LOADING_PHASE.DOWNLOAD, 1);
		expect(frames.size).toBe(0);
		manager.start();
		reporter.addTotal(LOADING_PHASE.DOWNLOAD, 2);
		reporter.addDone(LOADING_PHASE.DOWNLOAD, 1);
		runFrames();
		expect(events).toHaveLength(2);
		expect(events[1].loadingProgress.progress).toBeLessThan(1);
		// the report between finish() and start() was dropped
		expect(events[1].loadingProgress.total).toBe(2);
		expect(events[1].loadingProgress.done).toBe(1);
	});

	describe("session predicate", () => {
		let counts: (sessionId?: string) => boolean;
		let filtered: LoadingProgressManager;

		beforeEach(() => {
			counts = (sessionId) => sessionId !== "b";
			filtered = new LoadingProgressManager(
				"filtered",
				{emitEvent: () => undefined},
				(sessionId) => counts(sessionId),
			);
		});

		afterEach(() => {
			filtered.close();
		});

		it("counts only the sessions the predicate accepts", () => {
			reporter.addTotal(LOADING_PHASE.DOWNLOAD, 2, "b");
			expect(filtered.value.total).toBe(0);
			reporter.addTotal(LOADING_PHASE.DOWNLOAD, 3, "a");
			expect(filtered.value.total).toBe(3);
			reporter.addDone(LOADING_PHASE.DOWNLOAD, 1, "b");
			expect(filtered.value.done).toBe(0);
			reporter.addDone(LOADING_PHASE.DOWNLOAD, 1, "a");
			expect(filtered.value.done).toBe(1);
			reporter.addTotal(LOADING_PHASE.DOWNLOAD, 1);
			expect(filtered.value.total).toBe(4);
			// a viewport without a predicate counts every session
			expect(manager.value.total).toBe(6);
		});

		it("calls the predicate at report time", () => {
			reporter.addTotal(LOADING_PHASE.DOWNLOAD, 1, "b");
			expect(filtered.value.total).toBe(0);
			counts = () => true;
			reporter.addTotal(LOADING_PHASE.DOWNLOAD, 1, "b");
			expect(filtered.value.total).toBe(1);
		});
	});

	describe("sessionCountsForViewport", () => {
		const sessions = {
			engineA: {
				id: "engineA",
				sessionId: "backendA",
				excludeViewports: [] as string[],
			},
			engineB: {
				id: "engineB",
				sessionId: "backendB",
				excludeViewports: ["viewport"],
			},
		};
		const counts = (
			sessionId: string | undefined,
			visibility: VISIBILITY_MODE,
			visibilitySessionIds?: string[],
		) =>
			sessionCountsForViewport(
				sessionId,
				sessions,
				"viewport",
				visibility,
				visibilitySessionIds,
			);

		it("counts reports without a session id and unknown sessions", () => {
			expect(counts(undefined, VISIBILITY_MODE.SESSION)).toBe(true);
			expect(counts("unknown", VISIBILITY_MODE.SESSION)).toBe(true);
			expect(counts("unknown", VISIBILITY_MODE.SESSIONS, [])).toBe(true);
		});

		it("does not count a session that excludes the viewport", () => {
			expect(counts("engineB", VISIBILITY_MODE.SESSION)).toBe(false);
			expect(counts("backendB", VISIBILITY_MODE.SESSION)).toBe(false);
			expect(counts("engineA", VISIBILITY_MODE.SESSION)).toBe(true);
			expect(counts("backendA", VISIBILITY_MODE.INSTANT)).toBe(true);
		});

		it("counts only the listed sessions in mode SESSIONS, by engine id and by backend id", () => {
			expect(
				counts("engineA", VISIBILITY_MODE.SESSIONS, ["engineA"]),
			).toBe(true);
			expect(
				counts("backendA", VISIBILITY_MODE.SESSIONS, ["engineA"]),
			).toBe(true);
			expect(
				counts("engineB", VISIBILITY_MODE.SESSIONS, ["engineA"]),
			).toBe(false);
			expect(
				counts("backendB", VISIBILITY_MODE.SESSIONS, ["engineA"]),
			).toBe(false);
			expect(counts("backendA", VISIBILITY_MODE.SESSIONS, [])).toBe(
				false,
			);
			expect(counts("backendA", VISIBILITY_MODE.SESSIONS)).toBe(false);
		});
	});

	it("removes its reporter listener on close", () => {
		const spy = jest.spyOn(reporter, "removeListener");
		const addSpy = jest.spyOn(reporter, "addListener");
		const other = new LoadingProgressManager("other", {
			emitEvent: () => undefined,
		});
		const token = addSpy.mock.results[0].value;
		other.close();
		expect(spy).toHaveBeenCalledWith(token);
		expect(spy.mock.results[0].value).toBe(true);
		spy.mockRestore();
		addSpy.mockRestore();
	});

	it("uses setTimeout when requestAnimationFrame is not available", () => {
		jest.useFakeTimers();
		try {
			delete (globalThis as any).requestAnimationFrame;
			delete (globalThis as any).cancelAnimationFrame;
			reporter.addTotal(LOADING_PHASE.DOWNLOAD, 1);
			expect(events).toHaveLength(0);
			jest.advanceTimersByTime(16);
			expect(events).toHaveLength(1);

			// finish() cancels a pending timer
			reporter.addDone(LOADING_PHASE.DOWNLOAD, 1);
			manager.finish();
			expect(events).toHaveLength(2);
			jest.advanceTimersByTime(100);
			expect(events).toHaveLength(2);
		} finally {
			jest.useRealTimers();
		}
	});

	it("sends one event per frame with changes in between", () => {
		reporter.addTotal(LOADING_PHASE.DOWNLOAD, 2);
		runFrames();
		expect(events).toHaveLength(1);
		reporter.addDone(LOADING_PHASE.DOWNLOAD, 1);
		runFrames();
		expect(events).toHaveLength(2);
		expect(events[1].loadingProgress.progress).toBeGreaterThan(
			events[0].loadingProgress.progress,
		);
	});

	it("skips a phase and sends the change", () => {
		reporter.addTotal(LOADING_PHASE.DOWNLOAD, 2);
		reporter.addDone(LOADING_PHASE.DOWNLOAD, 1);
		runFrames();
		const before = manager.value.progress;
		manager.skip(LOADING_PHASE.SHADERS);
		runFrames();
		expect(events).toHaveLength(2);
		expect(manager.value.progress).toBeGreaterThan(before);
	});

	it("sends nothing after close, also for reporter calls", () => {
		reporter.addTotal(LOADING_PHASE.DOWNLOAD, 1);
		manager.close();
		runFrames();
		reporter.addTotal(LOADING_PHASE.DOWNLOAD, 1);
		reporter.addDone(LOADING_PHASE.DOWNLOAD, 1);
		manager.set(LOADING_PHASE.SHADERS, 1, 2);
		manager.skip(LOADING_PHASE.ENVIRONMENT);
		manager.finish();
		expect(events).toHaveLength(0);
		expect(frames.size).toBe(0);
		expect(manager.value.progress).toBe(0);
	});
});

describe("shaderProgressCounts", () => {
	it("adds the estimated programs of pending slices to the total", () => {
		const ready = new Set(["a"]);
		const counts = shaderProgressCounts(["a", "b"], 3, (program) =>
			ready.has(program),
		);
		expect(counts).toEqual({done: 1, total: 5});
	});

	it("never counts more done programs than the total", () => {
		expect(shaderProgressCounts(["a", "b"], 0, () => true)).toEqual({
			done: 2,
			total: 2,
		});
		expect(shaderProgressCounts([], 4, () => true)).toEqual({
			done: 0,
			total: 4,
		});
	});
});

describe("shaderProgressReport", () => {
	it("reports the counts of the first call", () => {
		expect(shaderProgressReport({done: 1, total: 5}, null)).toEqual({
			done: 1,
			total: 5,
		});
	});

	it("has nothing to report without programs or a report before", () => {
		expect(shaderProgressReport({done: 0, total: 0}, null)).toBeNull();
	});

	it("never lets the done count drop within a cycle", () => {
		expect(
			shaderProgressReport({done: 1, total: 6}, {done: 3, total: 5}),
		).toEqual({done: 3, total: 6});
	});

	it("keeps the total at or above the done count", () => {
		expect(
			shaderProgressReport({done: 4, total: 2}, {done: 1, total: 3}),
		).toEqual({done: 4, total: 4});
	});

	it("reports complete when the total falls to 0 after a report", () => {
		expect(
			shaderProgressReport({done: 0, total: 0}, {done: 2, total: 5}),
		).toEqual({done: 5, total: 5});
		expect(
			shaderProgressReport({done: 0, total: 0}, {done: 0, total: 0}),
		).toEqual({done: 1, total: 1});
	});

	it("skips a report that changes nothing", () => {
		expect(
			shaderProgressReport({done: 2, total: 5}, {done: 2, total: 5}),
		).toBeNull();
		expect(
			shaderProgressReport({done: 1, total: 5}, {done: 2, total: 5}),
		).toBeNull();
		expect(
			shaderProgressReport({done: 0, total: 0}, {done: 5, total: 5}),
		).toBeNull();
	});
});
