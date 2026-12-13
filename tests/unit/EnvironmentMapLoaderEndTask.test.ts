import {expect, test} from "@playwright/test";
import {EnvironmentMapLoader} from "../../rendering-engine/rendering-engine-threejs/src/loaders/EnvironmentMapLoader";

/** A loader that records the task events instead of emitting them. */
function setup() {
	const loader = new EnvironmentMapLoader({id: "viewport"} as any);
	const events: {type: string; id: string}[] = [];
	(loader as any)._eventEngine = {
		emitEvent: (type: string, e: {id: string}) =>
			events.push({type, id: e.id}),
	};
	const internals = loader as any;
	// counts how often the viewport's environmentMapLoaded is resolved
	const resolved = {count: 0, values: [] as boolean[]};
	internals._stateEngine = {
		viewportEngines: {
			viewport: {
				environmentMapLoaded: {
					resolve: (value: boolean) => {
						resolved.count++;
						resolved.values.push(value);
					},
				},
			},
		},
	};
	return {
		loader,
		events,
		resolved,
		notify: (id: string, failed = false, mapAssigned = true) =>
			internals.notify(id, failed, mapAssigned),
		pending: (): number => internals._externalTaskIds.size,
	};
}

test("a normal end emits one TASK_END and unregisters the id", () => {
	const {loader, events, pending, resolved} = setup();
	const id = loader.createTaskId();
	expect(pending()).toBe(1);

	loader.endTask(id);
	expect(events.map((e) => e.type)).toHaveLength(1);
	expect(events[0].id).toBe(id);
	expect(events[0].type).toMatch(/end/i);
	expect(pending()).toBe(0);
	// ending an external task must not signal the viewport map as loaded
	expect(resolved.count).toBe(0);
});

test("only a load of the viewport map resolves environmentMapLoaded", () => {
	const {loader, events, notify, resolved} = setup();
	loader.endTask(loader.createTaskId());
	expect(resolved.count).toBe(0);

	// control: the stub is reached by the regular end of a load
	notify("viewport-map");
	expect(events).toHaveLength(2);
	expect(resolved.values).toEqual([true]);
});

/** Lets `load` run without three.js: each call waits for its own rejection. */
function stubLoads(loader: EnvironmentMapLoader) {
	const internals = loader as any;
	internals._renderingEngine = {
		id: "viewport",
		loadingProgressManager: {addWork: () => {}},
	};
	const rejects: ((e: Error) => void)[] = [];
	internals.loadEnvMap = (name: string) => ({name, type: "hdr"});
	internals.assignEnvironmentMap = () =>
		new Promise<void>((_, reject) => rejects.push(reject));
	return rejects;
}

test("a failed load of the viewport map still settles environmentMapLoaded", async () => {
	const {loader, resolved} = setup();
	const rejects = stubLoads(loader);
	const load = loader.load("map");
	rejects[0](new Error("download failed"));
	await expect(load).rejects.toThrow();
	expect(resolved.values).toEqual([false]);
});

test("a failed load that a newer load replaced does not settle environmentMapLoaded", async () => {
	const {loader, resolved} = setup();
	const rejects = stubLoads(loader);
	const older = loader.load("older");
	const newer = loader.load("newer");
	rejects[0](new Error("download failed"));
	await expect(older).rejects.toThrow();
	expect(resolved.count).toBe(0);
	rejects[1](new Error("download failed"));
	await expect(newer).rejects.toThrow();
	expect(resolved.values).toEqual([false]);
});

test("ending a task after its cancel emits nothing", () => {
	for (const failed of [false, true]) {
		const {loader, events, notify, pending} = setup();
		const id = loader.createTaskId();
		// the failure path of loadEnvMap cancels the task
		notify(id, true);
		expect(events).toHaveLength(1);
		expect(events[0].type).toMatch(/cancel/i);

		loader.endTask(id, failed);
		expect(events).toHaveLength(1);
		expect(pending()).toBe(0);
	}
});

test("a failed end cancels a task that was not cancelled yet, once", () => {
	const {loader, events, pending} = setup();
	const id = loader.createTaskId();
	loader.endTask(id, true);
	expect(events).toHaveLength(1);
	expect(events[0].type).toMatch(/cancel/i);
	expect(pending()).toBe(0);
});

test("failed loads of other tasks are not remembered", () => {
	const {events, notify, pending} = setup();
	for (let i = 0; i < 10; i++) notify(`load-${i}`, true);
	expect(events).toHaveLength(10);
	expect(pending()).toBe(0);
});
