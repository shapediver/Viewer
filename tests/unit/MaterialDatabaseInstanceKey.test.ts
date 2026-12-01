import {expect, test} from "@playwright/test";
import {
	GeometryData,
	MaterialStandardData,
	TreeNode,
} from "@shapediver/viewer.shared.node-tree";
import {MaterialDatabaseEngine} from "../../data-engine/material-database-engine/src/MaterialDatabaseEngine";

/** A node with one geometry child whose material has the given name. */
const createNode = (
	name: string,
	originalName: string | undefined,
	materialName: string,
) => {
	const node = new TreeNode(name);
	node.originalName = originalName;
	const child = new TreeNode("geometry");
	const material = new MaterialStandardData();
	material.name = materialName;
	// the engine only reads the material, so the primitive is a stub
	const primitive = {boundingBox: {clone: () => ({})}};
	const data = new GeometryData(primitive as any, undefined, material);
	child.addData(data);
	node.addChild(child);
	return {node, data};
};

test.describe("materialDatabase key with the instance name (SS-10739)", () => {
	test.beforeAll(async () => {
		await MaterialDatabaseEngine.instance.loadContent({
			data: {
				SS10739_left_Gold: {type: "standard", color: "#fec07a"},
				SS10739_Silver: {type: "standard", color: "#c0c0c0"},
				undefined_SS10739_Gold: {type: "standard", color: "#ff0000"},
			},
		} as any);
	});

	test("a node with an original name uses the key <original name>_<material name>", async () => {
		const {node, data} = createNode("SS10739_left", "SS10739_left", "Gold");
		await MaterialDatabaseEngine.instance.assignMaterialFromDatabase(node);
		expect(data.material?.name).toBe("SS10739_left_Gold");
	});

	test("the material name wins over the key with the original name", async () => {
		const {node, data} = createNode(
			"SS10739_left",
			"SS10739_left",
			"SS10739_Silver",
		);
		await MaterialDatabaseEngine.instance.assignMaterialFromDatabase(node);
		expect(data.material?.name).toBe("SS10739_Silver");
	});

	test("a node without an original name does not try the key undefined_<material name>", async () => {
		const {node, data} = createNode("output", undefined, "SS10739_Gold");
		const material = data.material;
		await MaterialDatabaseEngine.instance.assignMaterialFromDatabase(node);
		expect(data.material).toBe(material);
		expect(data.material?.name).toBe("SS10739_Gold");
	});
});
