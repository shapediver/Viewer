import {ResOutput} from "@shapediver/sdk.geometry-api-sdk-v2";
import {GlobalAccessObjects} from "@shapediver/viewer.shared.global-access-objects";
import {
	AbstractTreeNodeData,
	GeometryData,
	MaterialStandardData,
	SDTFItemData,
	TreeNode,
} from "@shapediver/viewer.shared.node-tree";
import {
	EventEngine,
	EVENTTYPE,
	LoadingProgressReporter,
} from "@shapediver/viewer.shared.services";
import {
	type ITaskEvent,
	type ITreeNode,
	LOADING_PHASE,
	TASK_TYPE,
} from "@shapediver/viewer.shared.types";

import {OutputLoader} from "../src/implementation/OutputLoader";

/**
 * SS-10791: the output loader adds the sdTF data to the glTF nodes instead of
 * merging a second tree, on a load and on a late load of sdTF.
 */

class GltfData extends AbstractTreeNodeData {}

const gltfWrapper = () => {
	const wrapper = new TreeNode("transformation");
	const scene = new TreeNode("scene");
	scene.originalName = "ShapeDiverScene";
	scene.addChild(new TreeNode("a"));
	wrapper.addChild(scene);
	return wrapper;
};

const sdtfWrapper = () => {
	const wrapper = new TreeNode("transformation");
	const root = new TreeNode("root");
	const a = new TreeNode("a");
	a.data.push(new SDTFItemData("string", "x", {}));
	root.addChild(a);
	wrapper.addChild(root);
	return wrapper;
};

const setup = (loadSdtf: boolean) => {
	const loaded: string[] = [];
	GlobalAccessObjects.instance.loadContent = async (content) => {
		loaded.push(content.format);
		if (content.format === "sdtf") return sdtfWrapper();
		const wrapper = gltfWrapper();
		wrapper.children[0].children[0].data.push(new GltfData());
		return wrapper;
	};
	const manager = {
		loadSdtf,
		jwtToken: undefined,
		sessionId: "s",
	};
	const loader = new OutputLoader(manager as never);
	return {loader, loaded};
};

const output = (formats: string[]) =>
	({
		id: "o",
		name: "o",
		version: "1",
		content: formats.map((format) => ({format})),
	}) as unknown as ResOutput;

const progress = {
	type: "t",
	id: "i",
	progressRange: {min: 0, max: 1},
} as never;

const hasItem = (node: ITreeNode) =>
	node.data.some((d) => d instanceof SDTFItemData);

describe("OutputLoader sdTF", () => {
	it("attaches the sdTF to the glTF wrapper on a load", async () => {
		const {loader} = setup(true);
		const result = await loader.loadResult(
			{o: output(["glb", "sdtf"])},
			{},
			progress,
		);
		const node = result.outputNodes["o"];
		expect(node.children.length).toBe(1);
		const a = node.children[0].children[0].children[0];
		expect(a.data.some((d) => d instanceof GltfData)).toBe(true);
		expect(hasItem(a)).toBe(true);
		expect(loader.hasSdtf(node)).toBe(true);
	});

	it("keeps the names of the glTF nodes and adds no content_array (strict naming)", async () => {
		const {loader} = setup(true);
		const result = await loader.loadResult(
			{o: output(["glb", "sdtf"])},
			{},
			progress,
		);
		const node = result.outputNodes["o"];
		expect(node.children.map((c) => c.name)).toEqual(["transformation"]);
		const transformation = node.children[0];
		expect(transformation.originalName).toBeUndefined();
		const scene = transformation.children[0];
		expect(scene.name).toBe("scene");
		expect(scene.originalName).toBe("ShapeDiverScene");
		const names: string[] = [];
		const collect = (n: ITreeNode) => {
			names.push(n.name);
			n.children.forEach(collect);
		};
		collect(node);
		expect(names).not.toContain("content_array");
	});

	it("keeps the sdTF wrapper of an output without glTF", async () => {
		const {loader} = setup(true);
		const result = await loader.loadResult(
			{o: output(["sdtf"])},
			{},
			progress,
		);
		const node = result.outputNodes["o"];
		expect(node.children.length).toBe(1);
		expect(hasItem(node.children[0].children[0].children[0])).toBe(true);
		expect(loader.hasSdtf(node)).toBe(true);
	});

	it("keeps the sdTF wrapper when the glTF wrapper has no scene", async () => {
		const {loader} = setup(true);
		GlobalAccessObjects.instance.loadContent = async (content) =>
			content.format === "sdtf"
				? sdtfWrapper()
				: new TreeNode("transformation");
		const result = await loader.loadResult(
			{o: output(["glb", "sdtf"])},
			{},
			progress,
		);
		const node = result.outputNodes["o"];
		expect(node.children.length).toBe(2);
		expect(hasItem(node.children[1].children[0].children[0])).toBe(true);
		expect(loader.hasSdtf(node)).toBe(true);
	});

	it("does not load sdTF when it is off, and attaches it late in place", async () => {
		const {loader, loaded} = setup(false);
		const out = output(["glb", "sdtf"]);
		const result = await loader.loadResult({o: out}, {}, progress);
		const node = result.outputNodes["o"];
		expect(loaded).toEqual(["glb"]);
		expect(loader.hasSdtf(node)).toBe(false);
		const scene = node.children[0].children[0];
		const a = scene.children[0];

		const snapshot = loader.getSnapshot(node)!;
		// SS-10802: the late load counts its download like the first load
		const reporter = LoadingProgressReporter.instance;
		const downloads: [number, number][] = [];
		const token = reporter.addListener((phase, totalDelta, doneDelta) => {
			if (phase === LOADING_PHASE.DOWNLOAD)
				downloads.push([totalDelta ?? 0, doneDelta ?? 0]);
		});
		let wrappers: {index: number; node: ITreeNode}[];
		try {
			wrappers = await loader.loadSdtfContents(snapshot);
			await Promise.resolve();
		} finally {
			reporter.removeListener(token);
		}
		const sum = (i: 0 | 1) => downloads.reduce((s, d) => s + d[i], 0);
		expect(sum(0)).toBe(1);
		expect(sum(1)).toBe(1);
		expect(wrappers.map((w) => w.index)).toEqual([1]);
		loader.attachSdtfWrappers(node, wrappers);
		expect(loaded).toEqual(["glb", "sdtf"]);
		expect(node.children.length).toBe(1);
		expect(node.children[0].children[0]).toBe(scene);
		expect(scene.children[0]).toBe(a);
		expect(hasItem(a)).toBe(true);
		expect(loader.hasSdtf(node)).toBe(true);
	});

	it("adds the sdTF wrapper of a data-only output as a child on a late load", async () => {
		const {loader, loaded} = setup(false);
		const result = await loader.loadResult(
			{o: output(["sdtf"])},
			{},
			progress,
		);
		const node = result.outputNodes["o"];
		expect(loaded).toEqual([]);
		expect(node.children.length).toBe(0);
		expect(loader.hasSdtf(node)).toBe(false);

		const wrappers = await loader.loadSdtfContents(
			loader.getSnapshot(node)!,
		);
		loader.attachSdtfWrappers(node, wrappers);

		expect(node.children).toEqual([wrappers[0].node]);
		expect(hasItem(node.children[0].children[0].children[0])).toBe(true);
		expect(loader.hasSdtf(node)).toBe(true);
		// the content index map has the wrapper at the index of its content
		const map = (
			loader as unknown as {
				_contentChildren: WeakMap<ITreeNode, (ITreeNode | undefined)[]>;
			}
		)._contentChildren.get(node);
		expect(map?.[0]).toBe(wrappers[0].node);
	});
});

describe("OutputLoader material by content index (SS-10791)", () => {
	const material = new MaterialStandardData();
	const geometries: GeometryData[] = [];

	const setupMaterial = (loadSdtf: boolean) => {
		geometries.length = 0;
		GlobalAccessObjects.instance.loadContent = async (content) => {
			if (content.format === "sdtf") return sdtfWrapper();
			const wrapper = new TreeNode("transformation");
			if (content.format === "material") {
				const root = new TreeNode("root");
				root.data.push(material);
				wrapper.addChild(root);
				return wrapper;
			}
			const scene = new TreeNode("scene");
			const a = new TreeNode("a");
			const geometry = new GeometryData({
				boundingBox: {clone: () => ({})},
			} as never);
			geometries.push(geometry);
			a.data.push(geometry);
			scene.addChild(a);
			wrapper.addChild(scene);
			return wrapper;
		};
		return new OutputLoader({
			loadSdtf,
			jwtToken: undefined,
			sessionId: "s",
		} as never);
	};

	const formatsList = [
		["glb", "material"],
		["glb", "sdtf", "material"],
		["sdtf", "glb", "material"],
	];

	for (const loadSdtf of [true, false]) {
		for (const formats of formatsList) {
			it(`puts the material on the glb of [${formats}] (loadSdtf ${loadSdtf})`, async () => {
				const loader = setupMaterial(loadSdtf);
				const result = await loader.loadResult(
					{o: output(formats)},
					{},
					progress,
				);
				await loader.applyMaterials(
					result.outputNodes,
					result.newOutputIds,
					result.materialOf,
					false,
				);
				expect(geometries.length).toBe(1);
				expect(geometries[0].material).toBe(material);
			});
		}
	}
});

/**
 * SS-10802: the TASK progress of the content items stays within the range
 * of the task, also for an output with several content items.
 */
describe("OutputLoader task progress", () => {
	const emitDone = (taskId: string) =>
		EventEngine.instance.emitEvent(EVENTTYPE.TASK.TASK_PROCESS, {
			type: TASK_TYPE.GLTF_CONTENT_LOADING,
			id: taskId,
			progress: 1,
			status: "loaded",
		} as ITaskEvent);

	const newLoader = () =>
		new OutputLoader({
			loadSdtf: true,
			jwtToken: undefined,
			sessionId: "s",
		} as never);

	it("keeps the progress of an output with two content items within the range", async () => {
		const events: number[] = [];
		const token = EventEngine.instance.addListener(
			EVENTTYPE.TASK.TASK_PROCESS,
			(e) => {
				const taskEvent = e as ITaskEvent;
				if (taskEvent.id === "range-task")
					events.push(taskEvent.progress);
			},
		);
		try {
			// like the real loaders, the content reports after it started
			GlobalAccessObjects.instance.loadContent = async (
				content,
				_info,
				_jwt,
				taskId,
			) => {
				await Promise.resolve();
				emitDone(taskId!);
				return content.format === "sdtf"
					? sdtfWrapper()
					: gltfWrapper();
			};
			const range = {min: 0.25, max: 0.9};
			await newLoader().loadResult({o: output(["glb", "sdtf"])}, {}, {
				type: "t",
				id: "range-task",
				progressRange: range,
			} as never);

			expect(events.length).toBeGreaterThan(0);
			// one of two content items is done: half of the range
			expect(events[0]).toBeCloseTo(
				range.min + 0.5 * (range.max - range.min),
			);
			for (const p of events) {
				expect(p).toBeGreaterThanOrEqual(range.min);
				expect(p).toBeLessThanOrEqual(range.max + 1e-9);
			}
			expect(events[events.length - 1]).toBeCloseTo(range.max);
		} finally {
			EventEngine.instance.removeListener(token);
		}
	});

	/**
	 * Loads an output whose content reports the progress values of
	 * `reports` (a function of the content task id) and returns the
	 * progress values of the output task.
	 */
	const loadWithReports = async (
		formats: string[],
		taskName: string,
		reports: (taskId: string) => {id: string; progress: number}[],
	) => {
		const events: number[] = [];
		const token = EventEngine.instance.addListener(
			EVENTTYPE.TASK.TASK_PROCESS,
			(e) => {
				const taskEvent = e as ITaskEvent;
				if (taskEvent.id === taskName) events.push(taskEvent.progress);
			},
		);
		try {
			GlobalAccessObjects.instance.loadContent = async (
				content,
				_info,
				_jwt,
				taskId,
			) => {
				await Promise.resolve();
				for (const report of reports(taskId!))
					EventEngine.instance.emitEvent(
						EVENTTYPE.TASK.TASK_PROCESS,
						{
							type: TASK_TYPE.GLTF_CONTENT_LOADING,
							id: report.id,
							progress: report.progress,
							status: "loading",
						} as ITaskEvent,
					);
				return content.format === "sdtf"
					? sdtfWrapper()
					: gltfWrapper();
			};
			await newLoader().loadResult({o: output(formats)}, {}, {
				type: "t",
				id: taskName,
				progressRange: {min: 0, max: 1},
			} as never);
		} finally {
			EventEngine.instance.removeListener(token);
		}
		return events;
	};

	it("clamps the progress of a single task to 0..1 before it adds it up", async () => {
		// one of two content items reports 5: it counts as 1, not as 5
		const high = await loadWithReports(
			["glb", "sdtf"],
			"clamp-high",
			(id) => (id.endsWith("_0") ? [{id, progress: 5}] : []),
		);
		expect(high.length).toBeGreaterThan(0);
		expect(high[0]).toBeCloseTo(0.5);
		// a negative report counts as 0, not as -3: when the second item
		// reports 1 afterwards, the output is at 0.5, not at -1
		const low = await loadWithReports(["glb", "sdtf"], "clamp-low", (id) =>
			id.endsWith("_0") ? [{id, progress: -3}] : [{id, progress: 1}],
		);
		expect(low.length).toBeGreaterThan(0);
		for (const p of low) expect(p).toBeGreaterThanOrEqual(0);
		expect(low[0]).toBeCloseTo(0);
		expect(low[low.length - 1]).toBeCloseTo(0.5);
	});

	it("divides by the number of tasks when there are more tasks than content items", async () => {
		// a nested task of the content (its id starts with the output id)
		// is one more entry: 1 of 2 entries is done
		const events = await loadWithReports(["glb"], "nested", (id) => [
			{id: id + "_nested", progress: 0},
			{id, progress: 1},
		]);
		expect(events.length).toBeGreaterThan(0);
		expect(events[events.length - 1]).toBeCloseTo(0.5);
	});

	it("never lowers the emitted progress while more entries are added", async () => {
		const events: number[] = [];
		const token = EventEngine.instance.addListener(
			EVENTTYPE.TASK.TASK_PROCESS,
			(e) => {
				const taskEvent = e as ITaskEvent;
				if (taskEvent.id === "monotonic")
					events.push(taskEvent.progress);
			},
		);
		try {
			// the loader reports synchronously, before the loop adds the
			// second entry: the first content is done (1 of 1), the second
			// one starts (1 of 2)
			GlobalAccessObjects.instance.loadContent = async (
				content,
				_info,
				_jwt,
				taskId,
			) => {
				EventEngine.instance.emitEvent(EVENTTYPE.TASK.TASK_START, {
					type: TASK_TYPE.GLTF_CONTENT_LOADING,
					id: taskId!,
					progress: taskId!.endsWith("_0") ? 1 : 0,
					status: "start",
				} as ITaskEvent);
				return content.format === "sdtf"
					? sdtfWrapper()
					: gltfWrapper();
			};
			await newLoader().loadResult({o: output(["glb", "sdtf"])}, {}, {
				type: "t",
				id: "monotonic",
				progressRange: {min: 0, max: 1},
			} as never);
			expect(events.length).toBeGreaterThan(1);
			for (let i = 1; i < events.length; i++)
				expect(events[i]).toBeGreaterThanOrEqual(events[i - 1]);
		} finally {
			EventEngine.instance.removeListener(token);
		}
	});

	it("completes the download count and rethrows when a content item fails", async () => {
		const reporter = LoadingProgressReporter.instance;
		const totals: number[] = [];
		const dones: number[] = [];
		const sessionIds: (string | undefined)[] = [];
		const token = reporter.addListener(
			(phase, totalDelta, doneDelta, sessionId) => {
				if (phase !== LOADING_PHASE.DOWNLOAD) return;
				if (totalDelta) totals.push(totalDelta);
				if (doneDelta) dones.push(doneDelta);
				sessionIds.push(sessionId);
			},
		);
		try {
			GlobalAccessObjects.instance.loadContent = async (content) => {
				await Promise.resolve();
				if (content.format === "sdtf")
					throw new Error("content failed");
				return gltfWrapper();
			};
			await expect(
				newLoader().loadResult({o: output(["glb", "sdtf"])}, {}, {
					type: "t",
					id: "fail-task",
					progressRange: {min: 0, max: 1},
				} as never),
			).rejects.toThrow("content failed");
			// let the handlers of the content that is still pending run
			await new Promise((resolve) => setTimeout(resolve, 0));

			const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
			expect(sum(totals)).toBe(2);
			expect(sum(dones)).toBe(2);
			// every report carries the backend session id of the loader
			expect(sessionIds.length).toBeGreaterThan(0);
			for (const id of sessionIds) expect(id).toBe("s");
		} finally {
			reporter.removeListener(token);
		}
	});
});
