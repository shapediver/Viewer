import {ResOutput} from "@shapediver/sdk.geometry-api-sdk-v2";
import {GlobalAccessObjects} from "@shapediver/viewer.shared.global-access-objects";
import {
	AbstractTreeNodeData,
	SDTFItemData,
	TreeNode,
} from "@shapediver/viewer.shared.node-tree";
import {type ITreeNode} from "@shapediver/viewer.shared.types";

import {type OutputLoader} from "../src/implementation/OutputLoader";
import {OutputManager} from "../src/implementation/managers/OutputManager";

/**
 * SS-10791: the late load of sdTF in the OutputManager attaches the sdTF of
 * the node's own snapshot, in place, and only to the node that is still there.
 */

class GltfData extends AbstractTreeNodeData {}

type Content = {format: string; href: string};

const gltfWrapper = () => {
	const wrapper = new TreeNode("transformation");
	const scene = new TreeNode("scene");
	const a = new TreeNode("a");
	a.data.push(new GltfData());
	scene.addChild(a);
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

const hasItem = (node: ITreeNode) => {
	let found = false;
	const walk = (n: ITreeNode) => {
		if (n.data.some((d) => d instanceof SDTFItemData)) found = true;
		n.children.forEach(walk);
	};
	walk(node);
	return found;
};

const output = (id: string, version: string, sdtfHref: string) =>
	({
		id,
		name: id,
		version,
		content: [
			{format: "glb", href: id + "-glb"},
			{format: "sdtf", href: sdtfHref},
		],
	}) as unknown as ResOutput;

const progress = {
	type: "t",
	id: "i",
	progressRange: {min: 0, max: 1},
} as never;

interface Call {
	content: Content;
	version: string;
}

const setup = () => {
	const calls: Call[] = [];
	// a sdTF load waits for its gate when one is set for its href
	const gates: {[href: string]: Promise<void> | undefined} = {};
	const failing = new Set<string>();
	GlobalAccessObjects.instance.loadContent = async (content, info) => {
		const c = content as unknown as Content;
		calls.push({
			content: c,
			version: info!.version!,
		});
		if (c.format === "sdtf") {
			const gate = gates[c.href];
			if (gate) await gate;
			if (failing.has(c.href)) throw new Error("download failed");
			return sdtfWrapper();
		}
		return gltfWrapper();
	};
	const core = {
		loadSdtf: false,
		closed: false,
		jwtToken: undefined,
		sessionId: "s",
		// for loadOutputs: no session node in the scene tree
		utilsManager: {
			checkAvailability: () => undefined,
			handleError: (e: unknown) => {
				throw e;
			},
		},
		responseDto: {model: {name: "model"}},
		node: undefined,
		excludeViewports: [],
		automaticSceneUpdate: false,
	};
	const manager = new OutputManager(core as never);
	const internals = manager as unknown as {
		_outputLoader: OutputLoader;
		_placedOutputNodes: {[id: string]: ITreeNode};
		attachMissingSdtf: (result: unknown) => Promise<void>;
	};
	const loader = internals._outputLoader;

	/** Loads the outputs without sdTF (loadSdtf is false) and places them. */
	const place = async (outs: ResOutput[]) => {
		const record: {[id: string]: ResOutput} = {};
		for (const o of outs) {
			record[o.id] = o;
			(manager.outputs as Record<string, unknown>)[o.id] = o;
		}
		const result = await loader.loadResult(record, {}, progress);
		internals._placedOutputNodes = {...result.outputNodes};
		return result;
	};
	const sdtfCalls = () => calls.filter((c) => c.content.format === "sdtf");
	return {
		manager,
		core,
		loader,
		internals,
		place,
		gates,
		failing,
		calls,
		sdtfCalls,
	};
};

const deferred = () => {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return {promise, resolve};
};

describe("OutputManager late load of sdTF (SS-10791)", () => {
	it("attaches the snapshot of the node, not the newer live output", async () => {
		const t = setup();
		const out = output("o", "1", "sdtf-v1");
		const result = await t.place([out]);
		const node = result.outputNodes["o"];
		expect(t.sdtfCalls().length).toBe(0);

		// the live output changed in place after the node was loaded
		out.version = "2";
		out.content = [
			{format: "glb", href: "o-glb"},
			{format: "sdtf", href: "sdtf-v2"},
		] as never;

		await t.manager.attachSdtf();

		expect(t.sdtfCalls().map((c) => c.content.href)).toEqual(["sdtf-v1"]);
		expect(t.sdtfCalls()[0].version).toBe("1");
		expect(hasItem(node)).toBe(true);
		expect(t.loader.hasSdtf(node)).toBe(true);
	});

	it("takes the new href of the live output for the same version (re-init)", async () => {
		const t = setup();
		const out = output("o", "1", "sdtf-dead");
		const result = await t.place([out]);
		const node = result.outputNodes["o"];

		// handleError refreshed the response: same version, new session hrefs
		out.content = [
			{format: "glb", href: "o-glb"},
			{format: "sdtf", href: "sdtf-live"},
		] as never;

		await t.manager.attachSdtf();

		expect(t.sdtfCalls().map((c) => c.content.href)).toEqual(["sdtf-live"]);
		expect(hasItem(node)).toBe(true);
	});

	it("attaches nothing when the placed node was swapped while loading", async () => {
		const t = setup();
		const result = await t.place([output("o", "1", "sdtf-v1")]);
		const node = result.outputNodes["o"];
		// a node the next result placed for the same output
		const other = new TreeNode("o");
		other.addChild(gltfWrapper());
		const gate = deferred();
		t.gates["sdtf-v1"] = gate.promise;

		const promise = t.manager.attachSdtf();
		// the load starts after a tick (it first waits for running loads)
		await new Promise((r) => setTimeout(r, 0));
		t.internals._placedOutputNodes["o"] = other;
		gate.resolve();
		await promise;

		expect(t.sdtfCalls().length).toBe(1);
		expect(hasItem(node)).toBe(false);
		expect(hasItem(other)).toBe(false);
		expect(t.loader.hasSdtf(node)).toBe(false);
		expect(t.loader.hasSdtf(other)).toBe(false);
	});

	describe("attachMissingSdtf", () => {
		it("attaches to a result node loaded without sdTF when loadSdtf is true", async () => {
			const t = setup();
			const result = await t.place([output("o", "1", "sdtf-v1")]);
			const node = result.outputNodes["o"];
			t.core.loadSdtf = true;

			await t.internals.attachMissingSdtf(result);

			expect(t.sdtfCalls().length).toBe(1);
			expect(hasItem(node)).toBe(true);
			expect(t.loader.hasSdtf(node)).toBe(true);
		});

		it("does nothing when loadSdtf is false", async () => {
			const t = setup();
			const result = await t.place([output("o", "1", "sdtf-v1")]);

			await t.internals.attachMissingSdtf(result);

			expect(t.sdtfCalls().length).toBe(0);
			expect(hasItem(result.outputNodes["o"])).toBe(false);
		});

		it("does nothing when nothing is missing: no load, no await of one", async () => {
			const t = setup();
			t.core.loadSdtf = true;
			// loaded with sdTF: nothing is missing
			const result = await t.place([output("o", "1", "sdtf-v1")]);
			expect(t.sdtfCalls().length).toBe(1);
			expect(t.loader.hasSdtf(result.outputNodes["o"])).toBe(true);
			// a later load would hang on this gate if it was awaited
			t.gates["sdtf-v1"] = new Promise<void>(() => undefined);

			await t.internals.attachMissingSdtf(result);

			expect(t.sdtfCalls().length).toBe(1);
		});
	});

	it("attachSdtf waits for a running loadOutputs, then attaches what is missing", async () => {
		const t = setup();
		const out = output("o", "1", "sdtf-v1");
		t.manager.outputs["o"] = out as never;
		// the first loadOutputs is held: nothing is placed yet
		const gate = deferred();
		const realLoadResult = t.loader.loadResult.bind(t.loader);
		t.loader.loadResult = async (...args) => {
			await gate.promise;
			return realLoadResult(...args);
		};

		const load = t.manager.loadOutputs(() => false, progress);
		let attached = false;
		const attach = t.manager.attachSdtf().then(() => {
			attached = true;
		});
		await new Promise((r) => setTimeout(r, 10));
		expect(attached).toBe(false);
		expect(t.sdtfCalls().length).toBe(0);

		// loadSdtf turned true meanwhile: the load catches the sdTF up itself
		t.core.loadSdtf = true;
		gate.resolve();
		await load;
		await attach;

		expect(attached).toBe(true);
		const node = t.internals._placedOutputNodes["o"];
		expect(node).toBeDefined();
		expect(hasItem(node)).toBe(true);
		expect(t.loader.hasSdtf(node)).toBe(true);
		expect(t.sdtfCalls().length).toBe(1);
	});

	it("two concurrent calls share one load", async () => {
		const t = setup();
		const result = await t.place([
			output("o1", "1", "sdtf-1"),
			output("o2", "1", "sdtf-2"),
		]);
		const gate = deferred();
		t.gates["sdtf-1"] = gate.promise;
		t.gates["sdtf-2"] = gate.promise;

		const first = t.manager.attachSdtf();
		const second = t.manager.attachSdtf();
		gate.resolve();
		await Promise.all([first, second]);

		expect(second).toBe(first);
		expect(t.sdtfCalls().map((c) => c.content.href)).toEqual([
			"sdtf-1",
			"sdtf-2",
		]);
		expect(hasItem(result.outputNodes["o1"])).toBe(true);
		expect(hasItem(result.outputNodes["o2"])).toBe(true);

		// the load is over: a later call starts nothing (everything attached)
		await t.manager.attachSdtf();
		expect(t.sdtfCalls().length).toBe(2);
	});

	it("the late load and the catch-up of a result share one download of a node", async () => {
		const t = setup();
		const result = await t.place([output("o", "1", "sdtf-v1")]);
		const node = result.outputNodes["o"];
		t.core.loadSdtf = true;
		const gate = deferred();
		t.gates["sdtf-v1"] = gate.promise;

		const late = t.manager.attachSdtf();
		const catchUp = t.internals.attachMissingSdtf(result);
		gate.resolve();
		await Promise.all([late, catchUp]);

		expect(t.sdtfCalls().length).toBe(1);
		expect(hasItem(node)).toBe(true);
		expect(t.loader.hasSdtf(node)).toBe(true);
		// the node got its data once
		const items = (n: ITreeNode): number =>
			n.data.filter((d) => d instanceof SDTFItemData).length +
			n.children.reduce((sum, c) => sum + items(c), 0);
		expect(items(node)).toBe(1);
	});

	it("one failing sdTF does not stop the other output, is not marked and is thrown", async () => {
		const t = setup();
		const result = await t.place([
			output("o1", "1", "sdtf-1"),
			output("o2", "1", "sdtf-2"),
		]);
		t.failing.add("sdtf-1");

		await expect(t.manager.attachSdtf()).rejects.toThrow("download failed");

		expect(hasItem(result.outputNodes["o1"])).toBe(false);
		expect(t.loader.hasSdtf(result.outputNodes["o1"])).toBe(false);
		expect(hasItem(result.outputNodes["o2"])).toBe(true);
		expect(t.loader.hasSdtf(result.outputNodes["o2"])).toBe(true);
	});
});
