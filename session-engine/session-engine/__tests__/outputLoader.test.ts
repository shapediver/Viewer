import {ResOutput} from "@shapediver/sdk.geometry-api-sdk-v2";
import {GlobalAccessObjects} from "@shapediver/viewer.shared.global-access-objects";
import {
	AbstractTreeNodeData,
	GeometryData,
	MaterialStandardData,
	SDTFItemData,
	TreeNode,
} from "@shapediver/viewer.shared.node-tree";
import {type ITreeNode} from "@shapediver/viewer.shared.types";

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
		const wrappers = await loader.loadSdtfContents(snapshot);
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
