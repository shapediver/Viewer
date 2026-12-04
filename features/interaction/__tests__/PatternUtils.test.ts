// the viewer bundle (three.js) is not needed: only the data classes are checked
jest.mock("@shapediver/viewer", () => ({
	ChunkData: class {
		constructor(public name: string) {}
	},
	SessionApiData: class {},
	SessionData: class {},
	SessionOutputData: class {
		constructor(public responseOutput: {id: string; name: string}) {}
	},
}));
jest.mock("../src/implementation/InteractionData", () => ({
	InteractionData: class {},
}));

import {ChunkData, type ITreeNode, SessionOutputData} from "@shapediver/viewer";

import {
	checkNodeNameMatch,
	gatherNodesForPattern,
	getNodeName,
	matchNodesWithPatterns,
} from "../src/implementation/utils/PatternUtils";

type FakeNode = {
	id: string;
	name: string;
	originalName?: string;
	data: unknown[];
	children: FakeNode[];
	parent?: FakeNode;
	getPath: () => string;
};

let nextId = 0;
const node = (
	originalName: string | undefined,
	children: FakeNode[] = [],
	data: unknown[] = [],
): FakeNode => {
	const n: FakeNode = {
		id: "n" + nextId++,
		name: originalName ?? "unnamed",
		originalName,
		data,
		children,
		getPath: () => (n.parent ? n.parent.getPath() + "." : "") + n.name,
	};
	children.forEach((c) => (c.parent = n));
	return n;
};

/**
 * root > session > output "Out" (id "outId") > group "PANELS" (unnamed wrapper inside)
 * > "PANEL_0", "PANEL_1", "PANEL(2)", "OTHER"
 */
const buildTree = () => {
	const panels = ["PANEL_0", "PANEL_1", "PANEL(2)", "OTHER"].map((n) =>
		node(n),
	);
	const wrapper = node(undefined, panels);
	const group = node("PANELS", [wrapper]);
	const output = node(
		undefined,
		[group],
		[
			new (SessionOutputData as unknown as new (o: unknown) => unknown)({
				id: "outId",
				name: "Out",
			}),
		],
	);
	const session = node("session", [output]);
	node("root", [session]);
	return {output, group, panels};
};

const gather = (output: FakeNode, patterns: string[][]) => {
	const result: {[nodeId: string]: {node: ITreeNode; name: string}} = {};
	for (const pattern of patterns)
		for (const child of output.children)
			gatherNodesForPattern(
				child as unknown as ITreeNode,
				pattern,
				"Out",
				result,
			);
	return Object.values(result)
		.map((r) => r.name)
		.sort();
};

describe("gatherNodesForPattern", () => {
	it("matches literal names exactly", () => {
		const {output} = buildTree();
		expect(gather(output, [["PANELS", "PANEL_1"]])).toEqual([
			"Out.PANELS.PANEL_1",
		]);
		expect(gather(output, [["PANELS", "PANEL_"]])).toEqual([]);
		expect(gather(output, [["PANELS", "ANEL_1"]])).toEqual([]);
	});

	it("matches wildcards", () => {
		const {output} = buildTree();
		expect(gather(output, [["PANELS", "PANEL_.*"]])).toEqual([
			"Out.PANELS.PANEL_0",
			"Out.PANELS.PANEL_1",
		]);
		expect(gather(output, [["P.*", ".*"]])).toHaveLength(4);
	});

	it("treats brackets literally and a dot as any character", () => {
		const {output} = buildTree();
		expect(gather(output, [["PANELS", "PANEL(2)"]])).toEqual([
			"Out.PANELS.PANEL(2)",
		]);
		expect(gather(output, [["PANELS", "PANEL(.)"]])).toEqual([
			"Out.PANELS.PANEL(2)",
		]);
		expect(gather(output, [["PANELS", "PANEL_(.)"]])).toEqual([]);
	});

	it("gives the same result when the patterns are matched again", () => {
		const {output} = buildTree();
		const patterns = [
			["PANELS", "PANEL_0"],
			["PANELS", "PANEL_.*"],
			["PANELS", "OTHER"],
		];
		const first = gather(output, patterns);
		expect(first).toEqual([
			"Out.PANELS.OTHER",
			"Out.PANELS.PANEL_0",
			"Out.PANELS.PANEL_1",
		]);
		expect(gather(output, patterns)).toEqual(first);
	});
});

describe("matchNodesWithPatterns", () => {
	it("returns the output name and the full node name", () => {
		const {panels} = buildTree();
		const patterns = {
			outId: [
				["PANELS", "PANEL_.*"],
				["PANELS", "OTHER"],
			],
		};
		const nodes = panels as unknown as ITreeNode[];
		expect(matchNodesWithPatterns(patterns, nodes)).toEqual([
			"Out.PANELS.PANEL_0",
			"Out.PANELS.PANEL_1",
			"Out.PANELS.OTHER",
		]);
		// again, from the cached matchers
		expect(matchNodesWithPatterns(patterns, nodes)).toEqual([
			"Out.PANELS.PANEL_0",
			"Out.PANELS.PANEL_1",
			"Out.PANELS.OTHER",
		]);
		expect(
			matchNodesWithPatterns({outId: [["PANELS", "PANEL_"]]}, nodes),
		).toEqual([]);
	});
});

describe("getNodeName", () => {
	const Chunk = ChunkData as unknown as new (name: string) => unknown;
	const Output = SessionOutputData as unknown as new (o: unknown) => unknown;

	it("prefers the output name, then the chunk name, then the original name", () => {
		const both = node(
			"original",
			[],
			[new Chunk("chunk"), new Output({id: "o", name: "output"})],
		);
		const chunk = node("original", [], [new Chunk("chunk")]);
		const plain = node("original");
		expect(getNodeName(both as unknown as ITreeNode, true)).toBe("output");
		expect(getNodeName(chunk as unknown as ITreeNode, true)).toBe("chunk");
		expect(getNodeName(plain as unknown as ITreeNode, true)).toBe(
			"original",
		);
	});

	it("uses the first chunk and skips empty output names", () => {
		const n = node(
			"original",
			[],
			[
				new Output({id: "o", name: ""}),
				new Chunk("first"),
				new Chunk("second"),
			],
		);
		expect(getNodeName(n as unknown as ITreeNode, true)).toBe("first");
	});

	it("ignores data without strict naming", () => {
		const n = node(undefined, [], [new Chunk("chunk")]);
		expect(getNodeName(n as unknown as ITreeNode, false)).toBe("unnamed");
	});
});

// SS-10791: sdTF data is attached to the glTF nodes, so the chunk and item
// nodes sit below the scene node, not below `content_array`. The name
// filters must give the same result for both shapes.
describe("checkNodeNameMatch for the glTF tree and the old content_array tree", () => {
	const Output = SessionOutputData as unknown as new (o: unknown) => unknown;
	const outputData = () => new Output({id: "outId", name: "Out"});

	/** output > transformation > ShapeDiverScene > chunk > item */
	const gltfTree = () => {
		const item = node("item");
		const chunk = node("chunk", [item]);
		const scene = node("ShapeDiverScene", [chunk]);
		const transformation = node(undefined, [scene]);
		const output = node(undefined, [transformation], [outputData()]);
		node("session", [output]);
		return {chunk, item};
	};
	/** output > content_array > chunk > item (as the old merge built it) */
	const oldTree = () => {
		const item = node("item");
		const chunk = node("chunk", [item]);
		const contentArray = node("content_array", [chunk]);
		const output = node(undefined, [contentArray], [outputData()]);
		node("session", [output]);
		return {chunk, item};
	};

	const check = (n: FakeNode, name: string, strict: boolean) =>
		checkNodeNameMatch(n as unknown as ITreeNode, name, strict);

	for (const strict of [true, false]) {
		it(`gives the same match in both trees (strict: ${strict})`, () => {
			const trees = [gltfTree(), oldTree()];
			const results = trees.map(({chunk, item}) => [
				check(chunk, "chunk", strict),
				check(item, "chunk.item", strict),
				check(item, "item", strict),
				check(chunk, "chunk.item", strict),
			]);
			expect(results[0]).toEqual(results[1]);
			// the names of the chunk and the item match
			expect(results[0].slice(0, 2)).toEqual([true, true]);
		});
	}
});
