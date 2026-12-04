import {
	AbstractTreeNodeData,
	currentSerial,
	markTreeRead,
	SDTFAttributesData,
	SDTFItemData,
	SDTFOverviewData,
	TreeNode,
} from "@shapediver/viewer.shared.node-tree";
import {type ITreeNode} from "@shapediver/viewer.shared.types";

import {attachSdtf} from "../src/implementation/attachSdtf";

/**
 * SS-10791: sdTF data is attached onto the existing glTF nodes instead of
 * merging both trees into a new `content_array` node.
 */

/** A glTF-side data item: draws, so it has a change kind. */
class GltfData extends AbstractTreeNodeData {}

/** Today's `OutputLoader.mergeContentNodes`, kept as the reference. */
const referenceMerge = (contents: ITreeNode[]): ITreeNode => {
	const children: ITreeNode[] = [];
	for (const content of contents) children.push(...content.children);

	const mergeNodes = (node1: ITreeNode, node2: ITreeNode) => {
		for (let i = 0; i < node1.data.length; i++)
			node2.data.push(node1.data[i]);

		for (let i = 0; i < node1.children.length; i++) {
			let childNode;
			for (let j = 0; j < node2.children.length; j++) {
				if (node1.children[i].name === node2.children[j].name) {
					childNode = node2.children[j];
					break;
				}
			}
			if (!childNode) {
				childNode = new TreeNode(node1.children[i].name);
				childNode.originalName =
					node1.children[i].originalName || node1.children[i].name;
				node2.addChild(childNode);
			}

			mergeNodes(node1.children[i], childNode);
		}
	};

	const newChild = new TreeNode("content_array");
	for (let i = 0; i < children.length; i++) mergeNodes(children[i], newChild);
	return newChild;
};

const item = (value: string) =>
	new SDTFItemData("string", value, {}, undefined, undefined);

/** transformation -> scene -> chunks -> "[0,0]" -> items "0".."n-1" */
const buildGltf = (chunks: string[], items: number, instances = 1) => {
	const wrapper = new TreeNode("transformation");
	for (let k = 0; k < instances; k++) {
		const scene = new TreeNode("ShapeDiverScene");
		scene.data.push(new GltfData());
		for (const chunk of chunks) {
			const chunkNode = new TreeNode(chunk);
			scene.addChild(chunkNode);
			const group = new TreeNode("[0,0]");
			group.data.push(new GltfData());
			chunkNode.addChild(group);
			for (let i = 0; i < items; i++) {
				const node = new TreeNode("" + i);
				node.originalName = "orig" + i;
				if (i % 2 === 0) node.data.push(new GltfData());
				group.addChild(node);
			}
		}
		wrapper.addChild(scene);
	}
	return wrapper;
};

/** transformation -> "sdtf" -> chunks -> "[0,0]" -> items "0".."n-1" */
const buildSdtf = (chunks: string[], items: number) => {
	const wrapper = new TreeNode("transformation");
	const root = new TreeNode("sdtf");
	root.data.push(new SDTFOverviewData({}));
	for (const chunk of chunks) {
		const chunkNode = new TreeNode(chunk);
		chunkNode.data.push(new SDTFAttributesData());
		root.addChild(chunkNode);
		const group = new TreeNode("[0,0]");
		chunkNode.addChild(group);
		for (let i = 0; i < items; i++) {
			const node = new TreeNode("" + i);
			node.data.push(item("v" + i));
			group.addChild(node);
		}
	}
	wrapper.addChild(root);
	return wrapper;
};

/** Everything below `node`, by name path: child names, data identity. */
const snapshot = (
	node: ITreeNode,
	path = "",
	out: Map<string, unknown> = new Map(),
) => {
	out.set(path, {
		names: node.children.map((c) => c.name),
		data: [...node.data],
	});
	// duplicate names share a path: only the first is walked
	const seen = new Set<string>();
	for (const child of node.children) {
		if (seen.has(child.name)) continue;
		seen.add(child.name);
		snapshot(child, path + "/" + child.name, out);
	}
	return out;
};

const find = (node: ITreeNode, ...names: string[]): TreeNode => {
	let current = node;
	for (const name of names) {
		const next = current.children.find((c) => c.name === name);
		if (!next) throw new Error("no node " + name);
		current = next;
	}
	return current as TreeNode;
};

describe("attachSdtf (SS-10791)", () => {
	test("puts the overview and unmatched chunks on the first wrapper with a scene", () => {
		const empty = new TreeNode("transformation");
		const gltf = buildGltf(["uuid-a"], 2);
		const sdtf = buildSdtf(["uuid-a", "uuid-new"], 2);
		attachSdtf([empty, gltf, buildGltf(["uuid-a"], 2)], sdtf);
		const scene = gltf.children[0];
		expect(scene.data.some((d) => d instanceof SDTFOverviewData)).toBe(
			true,
		);
		expect(scene.children.map((c) => c.name)).toContain("uuid-new");
	});

	test("places the data like the old merge", () => {
		const chunks = ["uuid-a", "uuid-b"];
		// the sdTF has an extra item and an extra chunk
		const gltf = buildGltf(chunks, 5);
		const sdtf = buildSdtf([...chunks, "uuid-c"], 7);

		const reference = referenceMerge([gltf, sdtf]);
		const referenceSnapshot = snapshot(reference);

		attachSdtf([gltf], sdtf);

		const scene = gltf.children[0];
		expect(snapshot(scene)).toEqual(referenceSnapshot);
		// and it is not only the empty tree
		expect(find(scene, "uuid-a", "[0,0]", "3").data.length).toBe(1);
		expect(find(scene, "uuid-c", "[0,0]", "6").data.length).toBe(1);
	});

	test("duplicate sibling names: the first glTF node gets the data", () => {
		const gltf = buildGltf(["uuid-a"], 3);
		const group = find(gltf.children[0], "uuid-a", "[0,0]");
		const second = new TreeNode("1");
		group.addChild(second);
		const first = find(group, "1");
		const sdtf = buildSdtf(["uuid-a"], 3);
		const expected = [...find(sdtf, "sdtf", "uuid-a", "[0,0]", "1").data];

		attachSdtf([gltf], sdtf);

		expect(first).not.toBe(second);
		expect(first.data.slice(-1)).toEqual(expected);
		expect(second.data).toEqual([]);
		expect(group.children.length).toBe(4);
	});

	test("duplicate names in the sdTF and in both match the reference", () => {
		const build = () => {
			const gltf = buildGltf(["uuid-a"], 3);
			find(gltf.children[0], "uuid-a", "[0,0]").addChild(
				new TreeNode("1"),
			);
			const sdtf = buildSdtf(["uuid-a"], 3);
			const sdtfGroup = find(sdtf, "sdtf", "uuid-a", "[0,0]");
			const extra = new TreeNode("1");
			extra.data.push(item("dup"));
			sdtfGroup.addChild(extra);
			return {gltf, sdtf};
		};

		// only sdTF duplicates: the reference collapses nothing on the glTF side
		const a = build();
		const group = find(a.gltf.children[0], "uuid-a", "[0,0]");
		const secondGltf = group.children[group.children.length - 1];
		const sdtfOnly = buildGltf(["uuid-a"], 3);
		const sdtfOnlyRef = referenceMerge([sdtfOnly, a.sdtf]);
		attachSdtf([sdtfOnly], a.sdtf);
		expect(snapshot(sdtfOnly.children[0])).toEqual(snapshot(sdtfOnlyRef));

		// duplicates in both: both sdTF duplicates land on the first glTF "1"
		attachSdtf([a.gltf], a.sdtf);
		const first = find(group, "1");
		expect(first.data.length).toBe(2);
		expect(secondGltf).not.toBe(first);
		expect(secondGltf.data).toEqual([]);
	});

	test("sdTF nodes without a glTF counterpart become new named nodes", () => {
		const gltf = buildGltf(["uuid-a"], 1);
		const sdtf = buildSdtf(["uuid-a", "uuid-new"], 2);
		find(sdtf, "sdtf", "uuid-new").originalName = "Original";

		attachSdtf([gltf], sdtf);

		const scene = gltf.children[0];
		const created = find(scene, "uuid-new");
		expect(created).toBeInstanceOf(TreeNode);
		expect(created.originalName).toBe("Original");
		expect(created.parent).toBe(scene);
		expect(find(created, "[0,0]", "1").data.length).toBe(1);
		// no original name: falls back to the name
		expect(find(created, "[0,0]").originalName).toBe("[0,0]");
		expect(find(scene, "uuid-a", "[0,0]", "1").originalName).toBe("1");
		expect(find(scene, "uuid-a", "[0,0]", "0").originalName).toBe("orig0");
		// the new nodes are not the sdTF nodes
		expect(created).not.toBe(find(sdtf, "sdtf", "uuid-new"));
	});

	test("glTF nodes keep identity, id, original name, transformations and data order", () => {
		const gltf = buildGltf(["uuid-a"], 4);
		const unnamed = find(gltf.children[0], "uuid-a", "[0,0]", "3");
		unnamed.originalName = undefined;
		const before: [
			ITreeNode,
			string,
			string | undefined,
			unknown,
			unknown[],
		][] = [];
		const collect = (n: ITreeNode) => {
			before.push([
				n,
				n.id,
				n.originalName,
				n.transformations,
				[...n.data],
			]);
			n.children.forEach(collect);
		};
		collect(gltf.children[0]);
		const sdtf = buildSdtf(["uuid-a"], 4);

		attachSdtf([gltf], sdtf);

		for (const [node, id, originalName, transformations, data] of before) {
			expect(node.id).toBe(id);
			expect(node.originalName).toBe(originalName);
			expect(node.transformations).toBe(transformations);
			expect(node.data.slice(0, data.length)).toEqual(data);
			for (let i = 0; i < data.length; i++)
				expect(node.data[i]).toBe(data[i]);
		}
		expect(unnamed.originalName).toBeUndefined();
		// the original children are still the first children
		const group = find(gltf.children[0], "uuid-a", "[0,0]");
		expect(group.children.slice(0, 4)).toEqual(
			before.filter(([n]) => n.parent === group).map(([n]) => n),
		);
	});

	test("every instance gets the data", () => {
		const gltf = buildGltf(["uuid-a"], 2, 2);
		const sdtf = buildSdtf(["uuid-a"], 2);
		const itemData = find(sdtf, "sdtf", "uuid-a", "[0,0]", "1").data[0];
		const overview = find(sdtf, "sdtf").data[0];

		attachSdtf([gltf], sdtf);

		expect(gltf.children.length).toBe(2);
		// the overview sits on the first scene only
		expect(gltf.children[0].data).toContain(overview);
		expect(gltf.children[1].data).not.toContain(overview);
		for (const scene of gltf.children) {
			expect(find(scene, "uuid-a", "[0,0]", "1").data).toContain(
				itemData,
			);
		}
		// one data item sits on two nodes: both are known to it
		const nodeA = find(gltf.children[0], "uuid-a", "[0,0]", "1");
		const nodeB = find(gltf.children[1], "uuid-a", "[0,0]", "1");
		expect(itemData.parentsUpdateVersions[nodeA.id]).toBeDefined();
		expect(itemData.parentsUpdateVersions[nodeB.id]).toBeDefined();
	});

	test("transformations of the glTF nodes are kept (content, not only reference)", () => {
		const gltf = buildGltf(["uuid-a"], 3);
		const scene = gltf.children[0] as TreeNode;
		const matrix = (n: number) => {
			const m = new Float32Array(16);
			m[0] = n;
			m[5] = n;
			m[10] = n;
			m[15] = 1;
			m[12] = n * 10;
			return m;
		};
		scene.addTransformation({id: "scene-t", matrix: matrix(2)});
		const node = find(scene, "uuid-a", "[0,0]", "1");
		node.addTransformation({id: "node-t1", matrix: matrix(3)});
		node.addTransformation({id: "node-t2", matrix: matrix(4)});
		expect(scene.transformations.length).toBe(1);
		expect(node.transformations.length).toBe(2);

		attachSdtf([gltf], buildSdtf(["uuid-a", "uuid-new"], 3));

		expect(scene.transformations.map((t) => t.id)).toEqual(["scene-t"]);
		expect(Array.from(scene.transformations[0].matrix)).toEqual(
			Array.from(matrix(2)),
		);
		expect(node.transformations.map((t) => t.id)).toEqual([
			"node-t1",
			"node-t2",
		]);
		expect(Array.from(node.transformations[1].matrix)).toEqual(
			Array.from(matrix(4)),
		);
		// the new node has no transformations
		expect(find(scene, "uuid-new").transformations).toEqual([]);
	});

	test("the data items drop the sdTF node ids and know the glTF node ids", () => {
		const gltf = buildGltf(["uuid-a"], 2);
		const sdtf = buildSdtf(["uuid-a", "uuid-new"], 2);
		const sdtfNodes = [
			find(sdtf, "sdtf"),
			find(sdtf, "sdtf", "uuid-a"),
			find(sdtf, "sdtf", "uuid-a", "[0,0]", "1"),
			find(sdtf, "sdtf", "uuid-new", "[0,0]", "1"),
		];
		// before: the items know their sdTF node
		for (const n of sdtfNodes)
			expect(n.data[0].parentsUpdateVersions[n.id]).toBeDefined();

		attachSdtf([gltf], sdtf);

		const scene = gltf.children[0];
		const targets: [TreeNode, TreeNode][] = [
			[sdtfNodes[0], scene as TreeNode],
			[sdtfNodes[1], find(scene, "uuid-a")],
			[sdtfNodes[2], find(scene, "uuid-a", "[0,0]", "1")],
			[sdtfNodes[3], find(scene, "uuid-new", "[0,0]", "1")],
		];
		for (const [sdtfNode, gltfNode] of targets) {
			const data = sdtfNode.data[0];
			expect(Object.keys(data.parentsUpdateVersions)).not.toContain(
				sdtfNode.id,
			);
			expect(gltfNode.data).toContain(data);
			expect(data.parentsUpdateVersions[gltfNode.id]).toBeDefined();
		}
	});

	describe("several glTF wrappers", () => {
		const names = (n: ITreeNode) => n.children.map((c) => c.name);

		test("a chunk matching only glb A goes to A only, no phantom node in B", () => {
			const a = buildGltf(["uuid-a"], 2);
			const b = buildGltf(["uuid-b"], 2);
			const bBefore = snapshot(b.children[0]);
			const sdtf = buildSdtf(["uuid-a"], 2);

			attachSdtf([a, b], sdtf);

			expect(
				find(a.children[0], "uuid-a", "[0,0]", "0").data.length,
			).toBe(2);
			expect(names(b.children[0])).toEqual(["uuid-b"]);
			// B is as before, except its scene has no overview and nothing else
			expect(snapshot(b.children[0])).toEqual(bBefore);
			expect(names(a.children[0])).toEqual(["uuid-a"]);
		});

		test("a chunk matching nowhere creates a node under the first wrapper's scenes only", () => {
			const a = buildGltf(["uuid-a"], 1, 2);
			const b = buildGltf(["uuid-b"], 1, 2);
			const sdtf = buildSdtf(["uuid-new"], 2);

			attachSdtf([a, b], sdtf);

			for (const scene of a.children)
				expect(find(scene, "uuid-new", "[0,0]", "1").data.length).toBe(
					1,
				);
			for (const scene of b.children)
				expect(names(scene)).toEqual(["uuid-b"]);
		});

		test("a chunk matching in both goes to both", () => {
			const a = buildGltf(["uuid-a"], 2);
			const b = buildGltf(["uuid-a"], 2);

			attachSdtf([a, b], buildSdtf(["uuid-a"], 2));

			for (const w of [a, b])
				expect(
					find(w.children[0], "uuid-a", "[0,0]", "0").data.length,
				).toBe(2);
		});

		test("the overview goes only onto the first scene of the first wrapper", () => {
			const a = buildGltf(["uuid-a"], 1, 2);
			const b = buildGltf(["uuid-a"], 1, 2);
			const sdtf = buildSdtf(["uuid-a"], 1);
			const overview = find(sdtf, "sdtf").data[0];

			attachSdtf([a, b], sdtf);

			expect(a.children[0].data).toContain(overview);
			expect(a.children[1].data).not.toContain(overview);
			for (const scene of b.children)
				expect(scene.data).not.toContain(overview);
		});
	});

	describe("cost", () => {
		const countReads = (run: () => void) => {
			let reads = 0;
			const spies = ["children", "name"].map((prop) => {
				const descriptor = Object.getOwnPropertyDescriptor(
					TreeNode.prototype,
					prop,
				)!;
				return jest
					.spyOn(TreeNode.prototype, prop as "children", "get")
					.mockImplementation(function (this: TreeNode) {
						reads++;
						return descriptor.get!.call(this);
					});
			});
			try {
				run();
			} finally {
				spies.forEach((s) => s.mockRestore());
			}
			return reads;
		};

		const measure = (items: number) => {
			const chunks = ["uuid-a"];
			const gltf = buildGltf(chunks, items);
			const sdtf = buildSdtf(chunks, items);
			const attach = countReads(() => attachSdtf([gltf], sdtf));
			const gltf2 = buildGltf(chunks, items);
			const sdtf2 = buildSdtf(chunks, items);
			const reference = countReads(() => referenceMerge([gltf2, sdtf2]));
			return {attach, reference};
		};

		test("reads grow linearly with the number of siblings", () => {
			const small = measure(100);
			const large = measure(400);
			const ratio = large.attach / small.attach;
			// the reference is quadratic (about 16 for 4x the siblings)
			console.log(
				"attachSdtf reads",
				small.attach,
				large.attach,
				"ratio",
				ratio,
				"| reference reads",
				small.reference,
				large.reference,
				"ratio",
				large.reference / small.reference,
			);
			expect(ratio).toBeLessThan(6);
		});
	});

	test("sdTF data notes no change kind", () => {
		const gltf = buildGltf(["uuid-a"], 4);
		const scene = gltf.children[0] as TreeNode;
		const sdtf = buildSdtf(["uuid-a", "uuid-new"], 6);
		// a viewport read the tree
		markTreeRead();
		const before = currentSerial();
		const existing = find(scene, "uuid-a", "[0,0]", "1");
		const group = find(scene, "uuid-a", "[0,0]");

		attachSdtf([gltf], sdtf);

		const kinds = ["geometry", "material", "transformation"] as const;
		const check = (node: TreeNode) => {
			for (const kind of kinds)
				expect(node.changeSerials[kind]).toBeLessThanOrEqual(before);
		};
		check(scene);
		check(existing);
		check(group);
		// the chunk node that receives the SDTFAttributesData notes no change kind
		const chunk = find(scene, "uuid-a");
		expect(chunk.data.some((d) => d instanceof SDTFAttributesData)).toBe(
			true,
		);
		check(chunk);
		// the nodes that got new children note a structure change
		expect(group.changeSerials.structure).toBeGreaterThan(before);
		expect(scene.changeSerials.structure).toBeGreaterThan(before);
		// a glTF node that only got sdTF data notes nothing
		expect(existing.changeSerials.structure).toBeLessThanOrEqual(before);
	});
});
