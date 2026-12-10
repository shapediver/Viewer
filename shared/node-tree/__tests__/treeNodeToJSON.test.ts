import {PRIMITIVE_MODE} from "@shapediver/viewer.shared.types";
import {
	AttributeData,
	GeometryData,
	PrimitiveData,
	Tree,
	TreeNode,
} from "../src";

/**
 * SS-10863: nodes, their data and the tree serialize as `{}`, as they did
 * while their fields were `#private`. Otherwise `JSON.stringify` of a node
 * (for example by the Redux DevTools of a store that holds one) walks the
 * whole scene through `_parent`, `_children` and the geometry arrays.
 */

const geometry = () =>
	new GeometryData(
		new PrimitiveData({
			POSITION: new AttributeData(
				new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
				3,
				12,
				0,
				3,
				false,
				9,
			),
		}),
		PRIMITIVE_MODE.TRIANGLES,
	);

describe("toJSON of the scene tree - SS-10863", () => {
	test("a node with a parent, children and geometry serializes as {}", () => {
		const root = new TreeNode("root");
		const node = new TreeNode("node");
		const child = new TreeNode("child");
		child.addData(geometry());
		node.addChild(child);
		root.addChild(node);

		expect(JSON.stringify(node)).toBe("{}");
		expect(JSON.stringify({instances: {a: node, b: child}})).toBe(
			JSON.stringify({instances: {a: {}, b: {}}}),
		);
	});

	test("data items serialize as {}", () => {
		const data = geometry();
		expect(JSON.stringify(data)).toBe("{}");
		expect(JSON.stringify(data.primitive)).toBe("{}");
		expect(JSON.stringify(data.primitive.attributes.POSITION)).toBe("{}");
	});

	test("the tree serializes as {}", () => {
		const tree = Tree.instance;
		const node = new TreeNode("node");
		tree.addNode(node);
		expect(JSON.stringify(tree)).toBe("{}");
		tree.removeNode(node);
	});
});
