import {LOADING_PHASE} from "@shapediver/viewer.shared.types";
import {LoadingProgressTracker} from "../src/loading-progress/LoadingProgressTracker";

const ALL_PHASES = [
	LOADING_PHASE.SESSION,
	LOADING_PHASE.DOWNLOAD,
	LOADING_PHASE.GEOMETRY,
	LOADING_PHASE.SCENE,
	LOADING_PHASE.ATTRIBUTES,
	LOADING_PHASE.ENVIRONMENT,
	LOADING_PHASE.CONVERSION,
	LOADING_PHASE.SHADERS,
];

describe("LoadingProgressTracker", () => {
	it("starts active at 0 in the session phase", () => {
		const tracker = new LoadingProgressTracker();
		expect(tracker.active).toBe(true);
		expect(tracker.value).toEqual({
			progress: 0,
			phase: LOADING_PHASE.SESSION,
			done: 0,
			total: 0,
		});
	});

	it("weights the phases (session 5, download 25 of 85, conversion has no work)", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 1, 1);
		tracker.set(LOADING_PHASE.DOWNLOAD, 1, 2);
		expect(tracker.value.progress).toBeCloseTo((5 + 12.5) / 85, 10);
	});

	it("adds up deltas and clamps done to total in the formula", () => {
		const tracker = new LoadingProgressTracker();
		tracker.add(LOADING_PHASE.GEOMETRY, 4, 0);
		tracker.add(LOADING_PHASE.GEOMETRY, 0, 1);
		// session, download and conversion have no work: weights 55
		expect(tracker.value.progress).toBeCloseTo((20 * 0.25) / 55, 10);
		tracker.add(LOADING_PHASE.GEOMETRY, 0, 10);
		expect(tracker.value.progress).toBeCloseTo(20 / 55, 10);
		expect(tracker.value.done).toBe(4);
	});

	it("drops a done count that arrives before its total", () => {
		const tracker = new LoadingProgressTracker();
		tracker.add(LOADING_PHASE.GEOMETRY, 0, 2);
		expect(tracker.value.progress).toBe(0);
		tracker.add(LOADING_PHASE.GEOMETRY, 4, 0);
		expect(tracker.value.progress).toBe(0);
		expect(tracker.value.done).toBe(0);
		expect(tracker.value.total).toBe(4);
	});

	it("clamps value.done to total with set", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.GEOMETRY, 9, 3);
		expect(tracker.value.done).toBe(3);
		expect(tracker.value.total).toBe(3);
	});

	it("skips geometry, scene, attributes and environment without work once the download is complete", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 1, 1);
		tracker.set(LOADING_PHASE.DOWNLOAD, 1, 1);
		// weights 100 - 20 - 10 - 10 - 5 (environment) - 15 (conversion) = 40
		expect(tracker.value.progress).toBeCloseTo((5 + 25) / 40, 10);
	});

	it("skips the environment without work after a re-hide cycle with a new load", () => {
		const tracker = new LoadingProgressTracker();
		tracker.reset();
		tracker.set(LOADING_PHASE.DOWNLOAD, 2, 2);
		tracker.set(LOADING_PHASE.GEOMETRY, 1, 1);
		tracker.set(LOADING_PHASE.SCENE, 1, 1);
		tracker.set(LOADING_PHASE.ATTRIBUTES, 1, 1);
		// weights: download 25, geometry 20, scene 10, attributes 10 and
		// shaders 10 (no work yet): everything but the shaders is done
		expect(tracker.value.progress).toBeCloseTo(65 / 75, 10);
	});

	it("does not skip them while the download is running", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 1, 1);
		tracker.set(LOADING_PHASE.DOWNLOAD, 1, 2);
		expect(tracker.value.progress).toBeCloseTo((5 + 12.5) / 85, 10);
	});

	it("does not skip a phase of the download that has work", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.GEOMETRY, 1, 2);
		tracker.set(LOADING_PHASE.DOWNLOAD, 1, 1);
		// session, scene, attributes, environment and conversion are skipped
		expect(tracker.value.progress).toBeCloseTo((25 + 10) / 55, 10);
	});

	it("skips the environment when conversion gets its first total", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 1, 1);
		tracker.set(LOADING_PHASE.DOWNLOAD, 1, 1);
		tracker.set(LOADING_PHASE.CONVERSION, 1, 1);
		// geometry, scene, attributes and environment are skipped:
		// weights 5 + 25 + 15 + 10 (shaders) = 55 (60 with the environment)
		expect(tracker.value.progress).toBeCloseTo(45 / 55, 10);
	});

	it("skips the environment when shaders get their first total", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 1, 1);
		tracker.set(LOADING_PHASE.DOWNLOAD, 1, 1);
		tracker.set(LOADING_PHASE.SHADERS, 1, 2);
		// environment and conversion are skipped: weights 5 + 25 + 10 = 40
		// (45 with the environment)
		expect(tracker.value.progress).toBeCloseTo(35 / 40, 10);
	});

	it("does not skip the environment if it has a total (conversion gets a total)", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.ENVIRONMENT, 1, 1);
		tracker.set(LOADING_PHASE.SESSION, 1, 1);
		tracker.set(LOADING_PHASE.DOWNLOAD, 1, 1);
		tracker.set(LOADING_PHASE.CONVERSION, 1, 1);
		// weights 5 + 25 + 5 + 15 + 10 (shaders) = 60, all but shaders done
		expect(tracker.value.progress).toBeCloseTo(50 / 60, 10);
	});

	it("does not skip the environment if it has a total (shaders get a total)", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.ENVIRONMENT, 1, 1);
		tracker.set(LOADING_PHASE.SESSION, 1, 1);
		tracker.set(LOADING_PHASE.DOWNLOAD, 1, 1);
		tracker.set(LOADING_PHASE.SHADERS, 1, 2);
		// weights 5 + 25 + 5 + 10 = 45 (conversion is skipped)
		expect(tracker.value.progress).toBeCloseTo(40 / 45, 10);
	});

	it("never lowers the progress when a total grows", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.DOWNLOAD, 1, 1);
		const before = tracker.value.progress;
		expect(before).toBeGreaterThan(0);
		tracker.add(LOADING_PHASE.DOWNLOAD, 3, 0);
		expect(tracker.value.progress).toBe(before);
		tracker.add(LOADING_PHASE.SESSION, 1, 0);
		expect(tracker.value.progress).toBe(before);
	});

	it("stays below 1 until finish, even if every phase is complete", () => {
		const tracker = new LoadingProgressTracker();
		for (const phase of ALL_PHASES) tracker.set(phase, 1, 1);
		expect(tracker.value.progress).toBeLessThan(1);
		expect(tracker.value.progress).toBeGreaterThan(0.9);
	});

	it("finish gives progress 1 and FIRST_FRAME 1/1 and deactivates", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 0, 3);
		tracker.finish();
		expect(tracker.active).toBe(false);
		expect(tracker.value).toEqual({
			progress: 1,
			phase: LOADING_PHASE.FIRST_FRAME,
			done: 1,
			total: 1,
		});
	});

	it("ignores add and set when not active", () => {
		const tracker = new LoadingProgressTracker();
		tracker.finish();
		const value = tracker.value;
		const version = tracker.version;
		tracker.add(LOADING_PHASE.DOWNLOAD, 2, 1);
		tracker.set(LOADING_PHASE.SESSION, 1, 1);
		expect(tracker.value).toBe(value);
		expect(tracker.version).toBe(version);
	});

	it("reset starts a new cycle at 0", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 1, 1);
		tracker.set(LOADING_PHASE.DOWNLOAD, 1, 1);
		tracker.finish();
		tracker.reset();
		expect(tracker.active).toBe(true);
		expect(tracker.value).toEqual({
			progress: 0,
			phase: LOADING_PHASE.SESSION,
			done: 0,
			total: 0,
		});
		// skip rules and counts of the old cycle are gone
		tracker.set(LOADING_PHASE.SESSION, 1, 1);
		expect(tracker.value.progress).toBeCloseTo(5 / 85, 10);
	});

	it("selects the first phase that is still working", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 2, 2);
		tracker.set(LOADING_PHASE.ENVIRONMENT, 1, 5);
		tracker.set(LOADING_PHASE.DOWNLOAD, 3, 4);
		expect(tracker.value.phase).toBe(LOADING_PHASE.DOWNLOAD);
		expect(tracker.value.done).toBe(3);
		expect(tracker.value.total).toBe(4);
		tracker.set(LOADING_PHASE.DOWNLOAD, 4, 4);
		expect(tracker.value.phase).toBe(LOADING_PHASE.ENVIRONMENT);
		expect(tracker.value.done).toBe(1);
		expect(tracker.value.total).toBe(5);
	});

	it("shows a parse phase while the download is still open", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 2, 2);
		tracker.set(LOADING_PHASE.DOWNLOAD, 0, 1);
		expect(tracker.value.phase).toBe(LOADING_PHASE.DOWNLOAD);
		tracker.set(LOADING_PHASE.SCENE, 1, 5);
		tracker.set(LOADING_PHASE.ATTRIBUTES, 0, 2);
		expect(tracker.value.phase).toBe(LOADING_PHASE.SCENE);
		tracker.set(LOADING_PHASE.GEOMETRY, 1, 3);
		expect(tracker.value.phase).toBe(LOADING_PHASE.GEOMETRY);
		tracker.set(LOADING_PHASE.GEOMETRY, 3, 3);
		tracker.set(LOADING_PHASE.SCENE, 5, 5);
		expect(tracker.value.phase).toBe(LOADING_PHASE.ATTRIBUTES);
		tracker.set(LOADING_PHASE.ATTRIBUTES, 2, 2);
		expect(tracker.value.phase).toBe(LOADING_PHASE.DOWNLOAD);
	});

	it("skips the session while it has no work and a later phase has", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.DOWNLOAD, 1, 2);
		// weights 100 - 5 (session) - 15 (conversion) = 80
		expect(tracker.value.progress).toBeCloseTo(12.5 / 80, 10);
		// the session counts again with a total
		const other = new LoadingProgressTracker();
		other.set(LOADING_PHASE.SESSION, 0, 1);
		other.set(LOADING_PHASE.DOWNLOAD, 1, 2);
		expect(other.value.progress).toBeCloseTo(12.5 / 85, 10);
	});

	it("skips the download while it has no work and a later phase has", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.GEOMETRY, 1, 2);
		// weights 100 - 5 (session) - 25 (download) - 15 (conversion) = 55
		expect(tracker.value.progress).toBeCloseTo(10 / 55, 10);
		// the download counts again with a total
		const other = new LoadingProgressTracker();
		other.set(LOADING_PHASE.DOWNLOAD, 0, 1);
		other.set(LOADING_PHASE.GEOMETRY, 1, 2);
		expect(other.value.progress).toBeCloseTo(10 / 80, 10);
	});

	it("does not skip the download when no later phase has work", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 1, 1);
		expect(tracker.value.progress).toBeCloseTo(5 / 85, 10);
	});

	it("does not skip the session when no later phase has work", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 1, 2);
		expect(tracker.value.progress).toBeCloseTo(2.5 / 85, 10);
	});

	it("skips the conversion while its total is 0 and counts it with a total", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 1, 1);
		tracker.set(LOADING_PHASE.DOWNLOAD, 1, 1);
		// weights 100 - 40 (geometry, scene, attributes) - 5 - 15 = 40
		expect(tracker.value.progress).toBeCloseTo(30 / 40, 10);
		tracker.set(LOADING_PHASE.CONVERSION, 2, 2);
		// the environment is skipped, conversion counts: weights 100 - 40 - 5
		expect(tracker.value.progress).toBeCloseTo(45 / 55, 10);
	});

	it("skip(phase) removes a phase without work from the weights", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 1, 1);
		tracker.set(LOADING_PHASE.ENVIRONMENT, 1, 1);
		// conversion is skipped: weights 100 - 15 = 85 (the environment is no
		// evidence of a load, so session and download keep their weights)
		expect(tracker.value.progress).toBeCloseTo(10 / 85, 10);
		tracker.skip(LOADING_PHASE.SHADERS);
		expect(tracker.value.progress).toBeCloseTo(10 / 75, 10);
		// a later total counts the phase again (the progress does not go down)
		tracker.set(LOADING_PHASE.SHADERS, 0, 1);
		expect(tracker.value.progress).toBeCloseTo(10 / 75, 10);
		tracker.set(LOADING_PHASE.SHADERS, 1, 1);
		expect(tracker.value.progress).toBeCloseTo(20 / 85, 10);
	});

	it("does not skip the session and download for work of the environment, conversion or shaders", () => {
		// the share of the finished phase while session and download (total
		// 0) are still in the weights: 5/85, 15/95 and 10/80 (the environment
		// is skipped when shaders or conversion have work, the conversion is
		// skipped without work). It would be larger if the phase dropped them.
		const expected: [LOADING_PHASE, number][] = [
			[LOADING_PHASE.ENVIRONMENT, 5 / 85],
			[LOADING_PHASE.CONVERSION, 15 / 95],
			[LOADING_PHASE.SHADERS, 10 / 80],
		];
		for (const [phase, share] of expected) {
			const tracker = new LoadingProgressTracker();
			tracker.set(phase, 1, 1);
			expect(tracker.value.progress).toBeCloseTo(share, 10);
			tracker.set(LOADING_PHASE.SESSION, 1, 2);
			tracker.set(LOADING_PHASE.DOWNLOAD, 1, 2);
			// session and download stay in the weights: they have a total and
			// are only half done, so the value is below the share they would
			// give if they were dropped
			expect(tracker.value.progress).toBeLessThan(0.7);
			expect(tracker.value.phase).toBe(LOADING_PHASE.SESSION);
		}
	});

	it("does not drop the session and download early when the viewport-local phases have work", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.ENVIRONMENT, 1, 1);
		tracker.set(LOADING_PHASE.SHADERS, 1, 1);
		// session and download have no total yet but are not skipped: all
		// phases but the conversion count (weights 85)
		expect(tracker.value.progress).toBeCloseTo(15 / 85, 10);
	});

	it("skip(phase) does nothing for a phase with work or when finished", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SHADERS, 0, 2);
		const version = tracker.version;
		tracker.skip(LOADING_PHASE.SHADERS);
		expect(tracker.version).toBe(version);
		tracker.finish();
		const finished = tracker.version;
		tracker.skip(LOADING_PHASE.ENVIRONMENT);
		expect(tracker.version).toBe(finished);
	});

	it("counts a skipped phase again when it gets a total", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 1, 1);
		tracker.set(LOADING_PHASE.DOWNLOAD, 1, 1);
		const skipped = tracker.value.progress;
		tracker.set(LOADING_PHASE.GEOMETRY, 0, 4);
		// the progress never goes down
		expect(tracker.value.progress).toBe(skipped);
		tracker.set(LOADING_PHASE.GEOMETRY, 4, 4);
		// weights 40 + 20 = 60
		expect(tracker.value.progress).toBeCloseTo(50 / 60, 10);
	});

	it("selects the last phase that got a total when nothing is working", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 2, 2);
		tracker.set(LOADING_PHASE.SCENE, 3, 3);
		tracker.set(LOADING_PHASE.DOWNLOAD, 1, 1);
		expect(tracker.value.phase).toBe(LOADING_PHASE.DOWNLOAD);
		expect(tracker.value.done).toBe(1);
		expect(tracker.value.total).toBe(1);
	});

	it("replaces the value object only when the state changes", () => {
		const tracker = new LoadingProgressTracker();
		tracker.set(LOADING_PHASE.SESSION, 1, 2);
		const value = tracker.value;
		const version = tracker.version;
		expect(tracker.value).toBe(value);
		tracker.set(LOADING_PHASE.SESSION, 1, 2);
		tracker.add(LOADING_PHASE.SESSION, 0, 0);
		expect(tracker.value).toBe(value);
		expect(tracker.version).toBe(version);
		tracker.set(LOADING_PHASE.SESSION, 2, 2);
		expect(tracker.value).not.toBe(value);
		expect(tracker.version).toBe(version + 1);
		expect(Object.isFrozen(tracker.value)).toBe(true);
	});
});
