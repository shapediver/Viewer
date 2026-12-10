import {
	GeometryData,
	MaterialStandardData,
	Tree,
	TreeNode,
} from "@shapediver/viewer.shared.node-tree";
import {type IPrimitiveData} from "@shapediver/viewer.shared.types";

import {InteractionEffectUtils} from "../src/implementation/utils/InteractionEffectUtils";
import {type IMaterialMergeEffect} from "../src/interfaces/utils/IInteractionEffectUtils";

// the viewer bundle (three.js) is not needed: the utils only touch the tree
jest.mock("@shapediver/viewer", () => ({}));

const geometry = (material: MaterialStandardData | null): GeometryData =>
	new GeometryData(
		{boundingBox: {clone: () => ({})}} as unknown as IPrimitiveData,
		undefined,
		material,
	);

describe("InteractionEffectUtils with a material merge effect", () => {
	it("merges per geometry and removes all entries again", () => {
		const materialA = new MaterialStandardData({
			color: "#00ff00",
			roughness: 0.1,
		});
		const materialB = new MaterialStandardData({
			color: "#0000ff",
			roughness: 0.9,
		});
		const geometryA = geometry(materialA);
		const geometryB = geometry(materialB);

		const parent = new TreeNode("parent");
		parent.data.push(geometryA, geometryB);
		Tree.instance.root.addChild(parent);

		const effect: IMaterialMergeEffect = {
			type: "materialMerge",
			definition: {merge: true, color: "#ff0000"},
			maps: {},
		};
		const utils = new InteractionEffectUtils();
		const token = utils.applyInteractionEffect(parent, effect);

		expect(geometryA.effectMaterials).toHaveLength(1);
		expect(geometryB.effectMaterials).toHaveLength(1);
		const mergedA = geometryA.effectMaterials[0].material;
		const mergedB = geometryB.effectMaterials[0].material;
		expect(mergedA).not.toBe(mergedB);
		expect(mergedA.color).toBe("#ff0000");
		expect(mergedB.color).toBe("#ff0000");
		expect((mergedA as MaterialStandardData).roughness).toBe(0.1);
		expect((mergedB as MaterialStandardData).roughness).toBe(0.9);
		expect(geometryA.material).toBe(materialA);
		expect(geometryB.material).toBe(materialB);

		utils.removeInteractionEffect(parent, token);

		expect(geometryA.effectMaterials).toHaveLength(0);
		expect(geometryB.effectMaterials).toHaveLength(0);
	});

	it("merges again when the material of the geometry is replaced", () => {
		const first = new MaterialStandardData({
			color: "#00ff00",
			roughness: 0.1,
		});
		const second = new MaterialStandardData({
			color: "#0000ff",
			roughness: 0.7,
		});
		const geometryData = geometry(first);
		const node = new TreeNode("replaced");
		node.data.push(geometryData);
		Tree.instance.root.addChild(node);

		const effect: IMaterialMergeEffect = {
			type: "materialMerge",
			definition: {merge: true, color: "#ff0000"},
			maps: {},
		};
		const utils = new InteractionEffectUtils();
		const token = utils.applyInteractionEffect(node, effect);
		const before = geometryData.effectMaterials[0].material;

		geometryData.material = second;

		expect(geometryData.effectMaterials).toHaveLength(1);
		const after = geometryData.effectMaterials[0].material;
		expect(after).not.toBe(before);
		expect(after.color).toBe("#ff0000");
		expect((after as MaterialStandardData).roughness).toBe(0.7);

		utils.removeInteractionEffect(node, token);
		expect(geometryData.effectMaterials).toHaveLength(0);
	});

	it("keeps the material of a replace effect when the geometry material is replaced", () => {
		const geometryData = geometry(new MaterialStandardData({}));
		const node = new TreeNode("replace");
		node.data.push(geometryData);
		Tree.instance.root.addChild(node);

		const effectMaterial = new MaterialStandardData({color: "#ff0000"});
		const utils = new InteractionEffectUtils();
		utils.applyInteractionEffect(node, effectMaterial);

		geometryData.material = new MaterialStandardData({color: "#0000ff"});

		expect(geometryData.effectMaterials).toHaveLength(1);
		expect(geometryData.effectMaterials[0].material).toBe(effectMaterial);
	});

	it("merges onto the default material of the viewport for a geometry without material", () => {
		const defaultMaterial = new MaterialStandardData({
			color: "#cccccc",
			metalness: 0,
			roughness: 0.6,
		});
		const geometryData = geometry(null);
		const node = new TreeNode("no-material");
		node.data.push(geometryData);
		Tree.instance.root.addChild(node);

		const utils = new InteractionEffectUtils();
		utils.viewport = {
			defaultMaterial,
			updateGeometryData: () => {},
		} as never;
		utils.applyInteractionEffect(node, {
			type: "materialMerge",
			definition: {merge: true, color: "#ff0000"},
			maps: {},
		});

		const merged = geometryData.effectMaterials[0]
			.material as MaterialStandardData;
		expect(merged.color).toBe("#ff0000");
		expect(merged.metalness).toBe(0);
		expect(merged.roughness).toBe(0.6);
	});

	it("merges onto the occurrence under the given node only for a shared geometry", () => {
		const first = new MaterialStandardData({
			color: "#00ff00",
			roughness: 0.1,
		});
		const second = new MaterialStandardData({
			color: "#0000ff",
			roughness: 0.7,
		});
		const shared = geometry(first);
		const nodeA = new TreeNode("shared-a");
		const nodeB = new TreeNode("shared-b");
		nodeA.data.push(shared);
		nodeB.data.push(shared);
		Tree.instance.root.addChild(nodeA);
		Tree.instance.root.addChild(nodeB);

		const utils = new InteractionEffectUtils();
		const token = utils.applyInteractionEffect(nodeA, {
			type: "materialMerge",
			definition: {merge: true, color: "#ff0000"},
			maps: {},
		});

		expect(shared.effectMaterials).toHaveLength(1);
		expect(shared.effectMaterials[0].nodeId).toBe(nodeA.id);
		expect(shared.effectMaterialFor(nodeA.id)?.color).toBe("#ff0000");
		expect(shared.effectMaterialFor(nodeB.id)).toBeUndefined();

		shared.material = second;

		const remerged = shared.effectMaterialFor(
			nodeA.id,
		) as MaterialStandardData;
		expect(remerged.color).toBe("#ff0000");
		expect(remerged.roughness).toBe(0.7);
		expect(shared.effectMaterialFor(nodeB.id)).toBeUndefined();

		utils.removeInteractionEffect(nodeA, token);
		expect(shared.effectMaterials).toHaveLength(0);
	});
});
