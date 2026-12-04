import {TreeNode} from "@shapediver/viewer.shared.node-tree";
import {mat4, vec3} from "gl-matrix";
import {WorldMatrixMemo} from "../src/managers/sceneTree/WorldMatrixMemo";

// Some local installs resolve an ESM-only `uuid` that ts-jest cannot load.
// Virtual: CI's install does not resolve `uuid` from this package.
jest.mock(
	"uuid",
	() => ({
		parse: () => new Uint8Array(16),
		stringify: () => "00000000-0000-0000-0000-000000000000",
		v4: () => "00000000-0000-0000-0000-000000000000",
	}),
	{virtual: true},
);

/**
 * SS-10782: the memo of the scene pass gives the world matrix that
 * `TreeNode.worldMatrix` gives, with one multiply per node.
 */

const translation = (x: number, y: number, z: number) =>
	mat4.fromTranslation(mat4.create(), vec3.fromValues(x, y, z));
const rotation = (angle: number) =>
	mat4.fromRotation(mat4.create(), angle, vec3.fromValues(0.3, 0.5, 0.8));
const scale = (s: number) =>
	mat4.fromScaling(mat4.create(), vec3.fromValues(s, s * 2, s * 3));

const expectClose = (
	actual: ArrayLike<number>,
	expected: ArrayLike<number>,
) => {
	expect(actual.length).toBe(16);
	for (let i = 0; i < 16; i++) expect(actual[i]).toBeCloseTo(expected[i], 5);
};

/** root, a, b, c in a chain and a second child d of a. */
function tree() {
	const root = new TreeNode("root");
	const a = new TreeNode("a");
	const b = new TreeNode("b");
	const c = new TreeNode("c");
	const d = new TreeNode("d");
	root.addTransformation({id: "r", matrix: translation(1, 2, 3)});
	a.addTransformation({id: "t", matrix: translation(4, 0, 0)});
	a.addTransformation({id: "rot", matrix: rotation(0.6)});
	a.addTransformation({id: "s", matrix: scale(1.5)});
	// b has no transformation at all
	c.addTransformation({id: "t", matrix: translation(0, 5, 0)});
	c.addTransformation({id: "rot", matrix: rotation(-1.1)});
	d.addTransformation({id: "t", matrix: translation(0, 0, 7)});
	root.addChild(a);
	a.addChild(b);
	b.addChild(c);
	a.addChild(d);
	return {root, a, b, c, d};
}

describe("WorldMatrixMemo", () => {
	test("gives the world matrix of every node", () => {
		const nodes = tree();
		const memo = new WorldMatrixMemo();
		for (const node of Object.values(nodes))
			expectClose(memo.world(node), node.worldMatrix);
	});

	test("does not depend on the order the nodes are asked in", () => {
		const nodes = tree();
		const memo = new WorldMatrixMemo();
		// a leaf first: its parents are made on the way
		expectClose(memo.world(nodes.c), nodes.c.worldMatrix);
		expectClose(memo.world(nodes.root), nodes.root.worldMatrix);
		expectClose(memo.world(nodes.d), nodes.d.worldMatrix);
	});

	test("takes a nodeMatrix that the caller has read", () => {
		const nodes = tree();
		const memo = new WorldMatrixMemo();
		expectClose(
			memo.chain(nodes.root, nodes.root.nodeMatrix),
			nodes.root.nodeMatrix,
		);
		expectClose(memo.world(nodes.a), nodes.a.worldMatrix);
	});

	test("a node with an sdtf transformation contributes it to its own matrix only", () => {
		const nodes = tree();
		nodes.b.addTransformation({id: "sdtf", matrix: translation(9, 8, 7)});
		nodes.a.addTransformation({id: "sdtf", matrix: translation(-3, 2, 1)});
		const memo = new WorldMatrixMemo();
		for (const node of Object.values(nodes))
			expectClose(memo.world(node), node.worldMatrix);
		// the sdtf of b is in b's matrix and not in c's
		expect(memo.world(nodes.b)[12]).not.toBeCloseTo(
			memo.chain(nodes.b)[12],
			3,
		);
		const withoutSdtf = new TreeNode("c2");
		withoutSdtf.addTransformation({
			id: "t",
			matrix: translation(0, 5, 0),
		});
		nodes.b.addChild(withoutSdtf);
		expectClose(memo.world(withoutSdtf), withoutSdtf.worldMatrix);
	});

	test("a node with only an sdtf transformation", () => {
		const nodes = tree();
		const lone = new TreeNode("lone");
		lone.addTransformation({id: "sdtf", matrix: translation(2, 2, 2)});
		nodes.d.addChild(lone);
		const memo = new WorldMatrixMemo();
		expectClose(memo.world(lone), lone.worldMatrix);
		expectClose(memo.world(nodes.d), nodes.d.worldMatrix);
	});

	test("a node without transformations shares the matrix of its parent", () => {
		const nodes = tree();
		const memo = new WorldMatrixMemo();
		expect(memo.chain(nodes.b)).toBe(memo.chain(nodes.a));
	});

	test("a second ask gives the same matrix", () => {
		const nodes = tree();
		const memo = new WorldMatrixMemo();
		expect(memo.world(nodes.c)).toBe(memo.world(nodes.c));
	});

	test("clear forgets the matrices", () => {
		const nodes = tree();
		const memo = new WorldMatrixMemo();
		const before = Array.from(memo.world(nodes.c));
		nodes.a.addTransformation({id: "more", matrix: translation(10, 0, 0)});
		// still the old one: the memo is valid for one pass
		expect(Array.from(memo.world(nodes.c))).toEqual(before);
		memo.clear();
		expectClose(memo.world(nodes.c), nodes.c.worldMatrix);
	});
});
