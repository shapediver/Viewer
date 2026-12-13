import {expect, type Page} from "@playwright/test";
import {syntheticGlb} from "../syntheticGlb";
import {syntheticSdtf} from "../syntheticSdtf";
import {open, test} from "./harness";

/**
 * SS-10802: the loading progress of a viewport (`viewport.loadingProgress`
 * and `EVENTTYPE.VIEWPORT.LOADING_PROGRESS`).
 *
 * The real session engine runs against a fake geometry backend (`page.route`
 * on the model view URL): one output with a glb and an sdTF, the session with
 * `loadSdtf: true` from the start. Every `LOADING_PROGRESS` event of the
 * viewport is recorded with the number of the animation frame it arrived in
 * (a `requestAnimationFrame` loop that starts before the viewport is
 * created), together with the `TASK_PROCESS` events of the session outputs
 * and the frame and value at `VIEWPORT_VISIBLE`. Asserted:
 *
 * - the values never go down, stay within 0..1 and below 1 until the last
 *   event; the last one has progress 1, phase `firstFrame`, done = total = 1
 *   and arrives before `VIEWPORT_VISIBLE`; `viewport.loadingProgress` is 1
 *   inside the `VIEWPORT_VISIBLE` listener,
 * - at most one event per animation frame (the final event may share the
 *   frame of the one before it: `finish()` sends it directly), none after
 *   `VIEWPORT_VISIBLE` while nothing is hidden again,
 * - every phase that has work (session, download, geometry, scene,
 *   attributes) got exactly as much done as total by `VIEWPORT_VISIBLE`. The
 *   counts are read from the reports that the loaders send to
 *   `LoadingProgressReporter`: the test captures the listener map of the
 *   reporter (the `Map.set` of the listener token, before the viewport is
 *   created) and adds a listener of its own to it. A done count never gets
 *   ahead of its total count (the tracker drops a done that came before its
 *   total),
 * - read synchronously in the `SESSION_CREATED` listener, while the viewport
 *   is still hidden, the value is at least 70 / 85 (session, download,
 *   geometry, scene and attributes are complete): with a viewport that counts
 *   all sessions, and with a `VISIBILITY_MODE.SESSIONS` viewport that lists
 *   the session by its engine id (the loaders of the download, geometry, scene
 *   and attributes report the id of the session at the backend, the session
 *   phase the engine id; the fourth test and the unit tests prove that the
 *   lookup of the backend id works),
 * - a second viewport (created before the session) with `VISIBILITY_MODE.SESSIONS`
 *   and a `visibilitySessionIds` that does not list the session counts
 *   nothing of it: read in the `SESSION_CREATED` listener, its phase is not
 *   one of the load pipeline (session, download, geometry, scene, attributes)
 *   and its progress is below 0.2 (the session step is added once the session
 *   is stored in the state engine, so the viewport can filter it),
 * - the `TASK_PROCESS` progress of the output loading (glb and sdTF in one
 *   output) never goes above 1 (it was 2 times the share of the content
 *   items before),
 * - hiding the viewport again starts a new cycle: progress 0, and 1 again
 *   right before the next `VIEWPORT_VISIBLE`.
 *
 * No pixels, no timing.
 */

const BACKEND = "https://fake-progress-backend.viewertests.invalid";
const FILES = "https://fake-progress-files.viewertests.invalid";
const CHUNK = "chunk";

/** Routes the fake backend of a session with one glb and one sdTF output. */
async function fakeBackend(page: Page, items: number) {
	const glb = syntheticGlb({
		meshes: items,
		instancesPerMesh: 1,
		gridSize: 2,
		jitter: true,
		rootName: CHUNK,
	});
	const sdtf = syntheticSdtf({chunkName: CHUNK, items});
	const headers = {"access-control-allow-origin": "*"};
	await page.route(`${FILES}/**`, (route) => {
		const sdtfFile = route.request().url().endsWith(".sdtf");
		return route.fulfill({
			status: 200,
			headers,
			contentType: sdtfFile ? "model/vnd.sdtf" : "model/gltf-binary",
			body: sdtfFile ? sdtf : glb,
		});
	});
	const response = {
		version: "2.0",
		sessionId: "fake-session",
		model: {id: "fake-model", name: "fake", stat: "confirmed"},
		parameters: {},
		outputs: {
			output0: {
				id: "output0",
				name: "output0",
				version: "output0-v0",
				dependency: [],
				hidden: false,
				order: 0,
				content: [
					{
						format: "glb",
						contentType: "model/gltf-binary",
						href: `${FILES}/output0.glb`,
					},
					{
						format: "sdtf",
						contentType: "model/vnd.sdtf",
						href: `${FILES}/output0.sdtf`,
					},
				],
			},
		},
		actions: [{name: "customize"}, {name: "export"}],
		exports: {},
		viewer: {config: {}},
	};
	await page.route(`${BACKEND}/api/v2/ticket/**`, (route) =>
		route.fulfill({json: response}),
	);
	await page.route(`${BACKEND}/api/v2/session/*/output`, (route) =>
		route.fulfill({json: response}),
	);
	await page.route(`${BACKEND}/api/v2/session/*/close`, (route) =>
		route.fulfill({json: {version: "2.0"}}),
	);
}

/**
 * Runs in the page before the viewport is created: the frame counter, the
 * spy on the loading progress reporter and the recorders of the events.
 */
function installRecorder() {
	const SDV = (window as any).SDV;
	const state = {
		frame: 0,
		events: [] as any[],
		tasks: [] as any[],
		visible: [] as any[],
		hidden: [] as any[],
		reports: {} as Record<
			string,
			{
				total: number;
				done: number;
				doneCalls: number;
				doneDeltas: number[];
				viewportAfter: {phase: string; done: number; total: number}[];
				exceeded: boolean;
			}
		>,
		listenerMapSeen: false,
		/** The reading of the getter in the SESSION_CREATED listener. */
		sessionCreated: [] as any[],
		otherEvents: [] as string[],
		/** A second viewport that must not count the session (H1). */
		second: undefined as any,
		/** Waits until the frame counter went up by `count`. */
		waitFrames: async (count: number) => {
			const target = state.frame + count;
			while (state.frame < target)
				await new Promise((resolve) => requestAnimationFrame(resolve));
		},
	};
	(window as any).__ss10802 = state;

	// The frame counter starts before the viewport exists: requestAnimationFrame
	// callbacks of one frame run in the order they were registered, and the
	// AnimationFrameEngine of the viewer registers its loop (and the progress
	// manager its frame callback) after this one. So the counter has already
	// counted the frame when the viewport's callbacks run, and two events of
	// one frame carry the same number.
	const tick = () => {
		state.frame++;
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);

	// The reporter keeps its listeners in a Map under the key
	// `loadingProgressListener_<n>`: catch that Map when the viewport adds its
	// listener and add one of our own that sums the reports per phase.
	const originalSet = Map.prototype.set;
	Map.prototype.set = function (this: Map<any, any>, key: any, value: any) {
		const result = originalSet.call(this, key, value);
		if (
			typeof key === "string" &&
			key.startsWith("loadingProgressListener_")
		) {
			Map.prototype.set = originalSet;
			state.listenerMapSeen = true;
			originalSet.call(
				this,
				"ss10802-spy",
				(phase: string, totalDelta: number, doneDelta: number) => {
					const entry = (state.reports[phase] ??= {
						total: 0,
						done: 0,
						doneCalls: 0,
						doneDeltas: [],
						viewportAfter: [],
						exceeded: false,
					});
					entry.total += totalDelta;
					entry.done += doneDelta;
					if (doneDelta > 0) {
						entry.doneCalls++;
						entry.doneDeltas.push(doneDelta);
						// the viewport's own listener ran before this one (it
						// was added first): its value after this report
						const viewport = (window as any).__perf.viewport;
						const {
							phase: shown,
							done,
							total,
						} = viewport?.loadingProgress ?? {};
						entry.viewportAfter.push({phase: shown, done, total});
					}
					// a done before its total is dropped by the tracker
					if (entry.done > entry.total) entry.exceeded = true;
				},
			);
		}
		return result;
	};

	SDV.addListener(SDV.EVENTTYPE.VIEWPORT.LOADING_PROGRESS, (event: any) => {
		// the second viewport of the negative filter test is recorded apart
		if (event.viewportId !== "perf") {
			state.otherEvents.push(event.viewportId);
			return;
		}
		const viewport = (window as any).__perf.viewport;
		state.events.push({
			frame: state.frame,
			viewportId: event.viewportId,
			...event.loadingProgress,
			// the object of the getter is the object of the event, at the
			// time of every event (compared inside the listener)
			sameObject:
				// events before the viewport is assigned are not compared
				viewport === undefined
					? undefined
					: viewport.loadingProgress === event.loadingProgress,
		});
	});
	// the getter reads the tracker synchronously (only the event is per frame)
	SDV.addListener(SDV.EVENTTYPE.SESSION.SESSION_CREATED, () => {
		const viewport = (window as any).__perf.viewport;
		state.sessionCreated.push({
			...viewport?.loadingProgress,
			visibleBefore: state.visible.length,
			second: state.second
				? {...state.second.loadingProgress}
				: undefined,
		});
	});
	SDV.addListener(SDV.EVENTTYPE.TASK.TASK_PROCESS, (event: any) => {
		state.tasks.push({
			type: event.type,
			id: event.id,
			progress: event.progress,
			status: event.status,
		});
	});
	SDV.addListener(SDV.EVENTTYPE.VIEWPORT.VIEWPORT_VISIBLE, (event: any) => {
		if (event.viewportId !== "perf") return;
		state.visible.push({
			frame: state.frame,
			events: state.events.length,
			getter: {...(window as any).__perf.viewport?.loadingProgress},
			reports: JSON.parse(JSON.stringify(state.reports)),
		});
	});
	SDV.addListener(SDV.EVENTTYPE.VIEWPORT.VIEWPORT_HIDDEN, (event: any) => {
		if (event.viewportId !== "perf") return;
		state.hidden.push({frame: state.frame, events: state.events.length});
	});
}

/** Runs in the page: the viewport, the session, the first show. */
async function firstLoad(
	settings: {
		visibility?: string;
		visibilitySessionIds?: string[];
		secondViewport?: boolean;
	} = {},
) {
	const SDV = (window as any).SDV;
	const perf = (window as any).__perf;
	const state = (window as any).__ss10802;
	await perf.create(settings);
	if (settings.secondViewport) {
		// a viewport that lists only a session that does not exist
		const canvas = document.createElement("canvas");
		canvas.width = 64;
		canvas.height = 64;
		document.body.appendChild(canvas);
		state.second = await SDV.createViewport({
			canvas,
			id: "second",
			visibility: SDV.VISIBILITY_MODE.SESSIONS,
			visibilitySessionIds: ["unlisted"],
		});
		// engine values from before SS-10903 (tests/legacyEngineValues.ts)
		(window as any).__applyLegacyEngineValues(state.second);
	}
	await SDV.createSession({
		id: "fake",
		ticket: "fake-ticket",
		modelViewUrl: "https://fake-progress-backend.viewertests.invalid",
		loadSdtf: true,
	});
	perf.viewport.update();
	// a viewport in mode SESSIONS shows itself when its sessions are ready
	if (!settings.visibility) perf.viewport.show = true;
	for (let i = 0; i < 600 && state.visible.length === 0; i++)
		await new Promise((resolve) => setTimeout(resolve, 50));
	// let frames pass: nothing may be sent after the viewport is visible
	await state.waitFrames(10);
	return {listenerMapSeen: state.listenerMapSeen};
}

/** Runs in the page: hide the viewport and show it again. */
async function reHide() {
	const perf = (window as any).__perf;
	const state = (window as any).__ss10802;
	const first = {events: state.events.length, visible: state.visible.length};
	perf.viewport.show = false;
	for (let i = 0; i < 200 && state.hidden.length === 0; i++)
		await new Promise((resolve) => setTimeout(resolve, 50));
	await state.waitFrames(10);
	const whileHidden = {
		getter: {...perf.viewport.loadingProgress},
		events: state.events.slice(first.events),
	};
	perf.viewport.show = true;
	for (let i = 0; i < 600 && state.visible.length === first.visible; i++)
		await new Promise((resolve) => setTimeout(resolve, 50));
	await state.waitFrames(10);
	return {first, whileHidden};
}

/** At most one event per frame: only the final event may share a frame. */
function expectOneEventPerFrame(events: any[], text: string) {
	const frames: number[] = events.map((e: any) => e.frame);
	const withoutLast = frames.slice(0, -1);
	expect(new Set(withoutLast).size, text).toBe(withoutLast.length);
	if (frames.length > 1)
		expect(frames[frames.length - 1], text).toBeGreaterThanOrEqual(
			frames[frames.length - 2],
		);
}

/**
 * The value read in the SESSION_CREATED listener: the viewport is still
 * hidden (the first show comes later), and session, download, geometry, scene
 * and attributes are complete (weights 5, 25, 20, 10 and 10 = 70). The
 * viewport's own environment map load (5) is done by then, the conversion
 * (15) is skipped (this scene converts in one slice, which SS-10804 does not
 * report) or, after a first load in slices, complete. The shaders (10) are skipped or
 * done when the renderer can't wait for a parallel compile or an early compile
 * found no new programs: then every counted phase is complete and the value is
 * the clamp 0.99 (below 1 until `finish()`). With an early compile still
 * running it is at least 70 / 80. A session that is not counted (the id of the
 * backend session was not matched to the session of the viewport) leaves the
 * value near 5 / 80. With every counted phase complete the value
 * cannot tell that one parse phase is dropped; the test about the parse phases
 * (`viewportAfter` in the main test) does.
 */
function expectSessionCreated(state: any, text: string) {
	expect(state.sessionCreated.length, text).toBe(1);
	const reading = state.sessionCreated[0];
	if (reading.visibleBefore !== 0)
		throw new Error(
			`the viewport was visible before SESSION_CREATED, the test is not valid: ${text}`,
		);
	expect(reading.progress, text).toBeGreaterThanOrEqual(70 / 80);
	expect(reading.progress, text).toBeLessThanOrEqual(0.99);
}

test("SS-10802 the loading progress of a viewport goes from 0 to 1 right before it is visible", async ({
	page,
}) => {
	await fakeBackend(page, 40);
	await open(page);
	await page.evaluate(installRecorder);
	const load = await page.evaluate(firstLoad);
	const state = await page.evaluate(() => (window as any).__ss10802);
	const text = JSON.stringify(state);
	const {events, visible, tasks} = state;

	expect(load.listenerMapSeen, text).toBe(true);
	expect(visible.length, text).toBe(1);
	expect(events.length, text).toBeGreaterThan(1);

	// all events belong to the viewport and carry the object that the getter
	// returned when the event was sent
	for (const event of events) {
		expect(event.viewportId, text).toBe("perf");
		// undefined: sent before the viewport was assigned, not compared
		expect(event.sameObject, text).not.toBe(false);
	}

	// the values: within 0..1, never down, below 1 before the last one
	const values: number[] = events.map((e: any) => e.progress);
	for (let i = 0; i < values.length; i++) {
		expect(values[i], text).toBeGreaterThanOrEqual(0);
		expect(values[i], text).toBeLessThanOrEqual(1);
		if (i > 0)
			expect(values[i], text).toBeGreaterThanOrEqual(values[i - 1]);
		if (i < values.length - 1) expect(values[i], text).toBeLessThan(1);
	}
	for (const event of events) {
		expect(event.done, text).toBeGreaterThanOrEqual(0);
		expect(event.total, text).toBeGreaterThanOrEqual(0);
		expect(event.done, text).toBeLessThanOrEqual(event.total);
	}

	// the last event: 1, first frame, 1 of 1, and before VIEWPORT_VISIBLE
	const last = events[events.length - 1];
	expect(last.progress, text).toBe(1);
	expect(last.phase, text).toBe("firstFrame");
	expect(last.done, text).toBe(1);
	expect(last.total, text).toBe(1);
	expect(visible[0].events, text).toBe(events.length);
	expect(visible[0].getter.progress, text).toBe(1);
	expect(visible[0].getter.phase, text).toBe("firstFrame");

	// at most one event per animation frame; the final event comes from
	// finish() and may share the frame of the one before it
	expectOneEventPerFrame(events, text);
	// nothing after VIEWPORT_VISIBLE (the viewport was not hidden again)
	expect(events.length, text).toBe(visible[0].events);
	expect(state.hidden.length, text).toBe(0);

	// every phase with work got all of it done by VIEWPORT_VISIBLE
	const reports = visible[0].reports;
	for (const phase of [
		"session",
		"download",
		"geometry",
		"scene",
		"attributes",
	]) {
		expect(reports[phase]?.total, `${phase} ${text}`).toBeGreaterThan(0);
		expect(reports[phase]?.done, `${phase} ${text}`).toBe(
			reports[phase].total,
		);
	}
	// a done count never got ahead of its total count, in any phase
	for (const phase of Object.keys(reports))
		expect(reports[phase].exceeded, `${phase} ${text}`).toBe(false);

	// The reports reach the viewport. The synthetic parse is over within a
	// frame or two, so the stream does not necessarily show the phases
	// geometry, scene or attributes (the reports above assert them, and the
	// value at SESSION_CREATED below shows that the session counts). The
	// stream is timing dependent and not asserted further.
	// The viewport counts the parse phases: after the 39th of the 40 sdTF
	// attribute items its value shows the attributes phase with 39 of 40 (a
	// viewport that drops the attributes would show another phase here)
	const attributesAfter = reports.attributes.viewportAfter;
	expect(attributesAfter[38], text).toEqual({
		phase: "attributes",
		done: 39,
		total: 40,
	});
	// the value at SESSION_CREATED (deterministic, see `expectSessionCreated`)
	expectSessionCreated(state, text);

	// SCENE is reported in the batches of the node task event (every
	// ceil(N / 20) nodes and at the last node), so the count steps are real
	const items = 40;
	// the nodes of the synthetic glb: a root, a group per mesh and one
	// instance node per group
	const nodeCount = 1 + items * 2;
	const sceneStep = Math.max(1, Math.ceil(nodeCount / 20));
	const expectedBatches: number[] = [];
	for (let done = 0; done < nodeCount; done += sceneStep)
		expectedBatches.push(Math.min(sceneStep, nodeCount - done));
	// every batch but the last has exactly `sceneStep` nodes; the `finally`
	// of `load()` has nothing left to add
	expect(reports.scene.doneDeltas, text).toEqual(expectedBatches);
	expect(reports.scene.doneCalls, text).toBe(
		Math.ceil(nodeCount / sceneStep),
	);
	expect(reports.scene.total, text).toBe(nodeCount);
	// GEOMETRY: the synthetic glb has no textures and no Draco meshes, so
	// its accessors are reported in one bulk call (3 per mesh); the other
	// paths (textures, Draco requests) are not exercised here
	expect(reports.geometry.doneCalls, text).toBeGreaterThanOrEqual(1);
	expect(reports.geometry.total, text).toBe(items * 3);

	// the glTF node TASK_PROCESS progress: one event every ceil(N / 20)
	// nodes and one at the last node, which has progress 0.6
	const nodeTasks = tasks.filter((t: any) =>
		String(t.status).startsWith("GlTF conversion progress"),
	);
	const step = Math.max(1, Math.ceil(nodeCount / 20));
	const expectedNodeEvents =
		Math.floor(nodeCount / step) + (nodeCount % step === 0 ? 0 : 1);
	expect(nodeTasks.length, text).toBe(expectedNodeEvents);
	expect(nodeTasks[nodeTasks.length - 1].status, text).toBe(
		`GlTF conversion progress: ${nodeCount}/${nodeCount} nodes.`,
	);
	expect(nodeTasks[nodeTasks.length - 1].progress, text).toBeCloseTo(0.6, 10);

	// the output loading task never goes above 1 (glb and sdTF in one output)
	// (the session creation task carries the progress of the output loading)
	const outputs = tasks.filter(
		(t: any) => t.status === "Output content loading progress.",
	);
	expect(outputs.length, text).toBeGreaterThan(0);
	for (const task of outputs)
		expect(task.progress, text).toBeLessThanOrEqual(1);
	for (const task of tasks)
		expect(task.progress, text).toBeLessThanOrEqual(1);
});

test("SS-10802 hiding the viewport again starts a new loading cycle", async ({
	page,
}) => {
	await fakeBackend(page, 40);
	await open(page);
	await page.evaluate(installRecorder);
	await page.evaluate(firstLoad);
	const result = await page.evaluate(reHide);
	const state = await page.evaluate(() => (window as any).__ss10802);
	const text = JSON.stringify({result, state});

	expect(state.hidden.length, text).toBe(1);
	expect(result.whileHidden.getter.progress, text).toBe(0);
	// the events of the new cycle while hidden: at least one, all with 0
	expect(result.whileHidden.events.length, text).toBeGreaterThan(0);
	for (const event of result.whileHidden.events)
		expect(event.progress, text).toBe(0);
	// 1 again right before the next VIEWPORT_VISIBLE
	expect(state.visible.length, text).toBe(2);
	expect(state.visible[1].getter.progress, text).toBe(1);
	const second = state.events.slice(result.first.events);
	const lastEvent = second[second.length - 1];
	expect(lastEvent.progress, text).toBe(1);
	expect(lastEvent.phase, text).toBe("firstFrame");
	expect(state.visible[1].events, text).toBe(state.events.length);
	expectOneEventPerFrame(second, text);
	const values = second.map((e: any) => e.progress);
	for (let i = 1; i < values.length; i++)
		expect(values[i], text).toBeGreaterThanOrEqual(values[i - 1]);
});

test("SS-10802 a viewport in mode SESSIONS counts the session that it lists by its engine id", async ({
	page,
}) => {
	await fakeBackend(page, 40);
	await open(page);
	await page.evaluate(installRecorder);
	// the engine id of the session is "fake" (see firstLoad), the id at the
	// backend is "fake-session": the reports carry both
	await page.evaluate(firstLoad, {
		visibility: "sessions",
		visibilitySessionIds: ["fake"],
	});
	const state = await page.evaluate(() => (window as any).__ss10802);
	const text = JSON.stringify(state);

	expect(state.visible.length, text).toBe(1);
	expectSessionCreated(state, text);
	const reports = state.visible[0].reports;
	for (const phase of Object.keys(reports))
		expect(reports[phase].exceeded, `${phase} ${text}`).toBe(false);
	expectOneEventPerFrame(state.events, text);
});

test("SS-10802 a viewport that does not show the session counts nothing of it", async ({
	page,
}) => {
	await fakeBackend(page, 40);
	await open(page);
	await page.evaluate(installRecorder);
	await page.evaluate(firstLoad, {secondViewport: true});
	const state = await page.evaluate(() => (window as any).__ss10802);
	const text = JSON.stringify(state);

	// the first viewport counts the session as before
	expect(state.visible.length, text).toBe(1);
	expectSessionCreated(state, text);
	// the second one lists another session: at SESSION_CREATED it counted
	// nothing of it (with the total added before the session was stored in
	// the state engine it showed the session step as 0 of 1, phase session)
	const second = state.sessionCreated[0].second;
	expect(second, text).toBeDefined();
	// (the viewport counts its own environment map and shaders, so its value
	// may be above 0; it must not be in a phase of the session, and far
	// below the 70 / 85 that the first viewport has)
	for (const phase of [
		"session",
		"download",
		"geometry",
		"scene",
		"attributes",
	])
		expect(second.phase, text).not.toBe(phase);
	expect(second.progress, text).toBeLessThan(0.2);
});
