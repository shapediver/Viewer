import {LOADING_PHASE} from "@shapediver/viewer.shared.types";
import {LoadingProgressReporter} from "../src/loading-progress/LoadingProgressReporter";

describe("LoadingProgressReporter", () => {
	const reporter = LoadingProgressReporter.instance;

	it("is a singleton", () => {
		expect(LoadingProgressReporter.instance).toBe(reporter);
	});

	it("passes totals and done counts to listeners", () => {
		const calls: [LOADING_PHASE, number, number, string | undefined][] = [];
		const token = reporter.addListener((phase, total, done, sessionId) =>
			calls.push([phase, total, done, sessionId]),
		);
		reporter.addTotal(LOADING_PHASE.DOWNLOAD, 3);
		reporter.addDone(LOADING_PHASE.DOWNLOAD);
		reporter.addTotal(LOADING_PHASE.GEOMETRY);
		reporter.addTotal(LOADING_PHASE.SCENE, 2, "session1");
		reporter.addDone(LOADING_PHASE.SCENE, 1, "session1");
		expect(calls).toEqual([
			[LOADING_PHASE.DOWNLOAD, 3, 0, undefined],
			[LOADING_PHASE.DOWNLOAD, 0, 1, undefined],
			[LOADING_PHASE.GEOMETRY, 1, 0, undefined],
			[LOADING_PHASE.SCENE, 2, 0, "session1"],
			[LOADING_PHASE.SCENE, 0, 1, "session1"],
		]);
		reporter.removeListener(token);
	});

	it("stops calling a removed listener", () => {
		const listener = jest.fn();
		const token = reporter.addListener(listener);
		expect(reporter.removeListener(token)).toBe(true);
		expect(reporter.removeListener(token)).toBe(false);
		reporter.addTotal(LOADING_PHASE.SCENE, 2);
		expect(listener).not.toHaveBeenCalled();
	});

	it("ignores a count of 0 or less", () => {
		const listener = jest.fn();
		const token = reporter.addListener(listener);
		reporter.addTotal(LOADING_PHASE.SCENE, 0);
		reporter.addTotal(LOADING_PHASE.SCENE, -2);
		reporter.addDone(LOADING_PHASE.SCENE, 0);
		reporter.addDone(LOADING_PHASE.SCENE, -1);
		expect(listener).not.toHaveBeenCalled();
		reporter.removeListener(token);
	});

	it("serves every registered listener with its own token", () => {
		const a = jest.fn();
		const b = jest.fn();
		const tokenA = reporter.addListener(a);
		const tokenB = reporter.addListener(b);
		expect(tokenA).not.toBe(tokenB);
		reporter.addDone(LOADING_PHASE.SESSION, 2);
		expect(a).toHaveBeenCalledWith(LOADING_PHASE.SESSION, 0, 2, undefined);
		expect(b).toHaveBeenCalledWith(LOADING_PHASE.SESSION, 0, 2, undefined);
		reporter.removeListener(tokenA);
		reporter.removeListener(tokenB);
	});

	it("lets a listener remove itself while notifying without skipping others", () => {
		const calls: string[] = [];
		const tokens: string[] = [];
		tokens.push(
			reporter.addListener(() => {
				calls.push("a");
				reporter.removeListener(tokens[0]);
			}),
		);
		tokens.push(reporter.addListener(() => calls.push("b")));
		reporter.addTotal(LOADING_PHASE.SCENE, 1);
		expect(calls).toEqual(["a", "b"]);
		reporter.addTotal(LOADING_PHASE.SCENE, 1);
		expect(calls).toEqual(["a", "b", "b"]);
		reporter.removeListener(tokens[1]);
	});
});
