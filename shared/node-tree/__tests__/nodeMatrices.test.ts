import {Box} from "@shapediver/viewer.shared.math";
import {mat4, vec3} from "gl-matrix";
import {TreeNode} from "../src";

/**
 * SS-10647: `nodeMatrix`, `worldMatrix`, `Box.applyMatrix` and `Box.reset`
 * were rewritten with fewer calls. They have to give what the straight
 * formulas give.
 */

const translation = (x: number, y: number, z: number) =>
	mat4.fromTranslation(mat4.create(), vec3.fromValues(x, y, z));
const rotation = (angle: number) =>
	mat4.fromRotation(mat4.create(), angle, vec3.fromValues(0.3, 0.5, 0.8));

/** The product the old code computed: identity times each matrix in order. */
const product = (matrices: mat4[]) => {
	const result = mat4.create();
	for (const matrix of matrices) mat4.multiply(result, result, matrix);
	return result;
};

describe("node matrices - SS-10647", () => {
	test("nodeMatrix is the product of the transformations, without sdtf", () => {
		const a = translation(1, 2, 3);
		const b = rotation(0.7);
		const sdtf = translation(9, 9, 9);
		const node = new TreeNode("n");
		expect(Array.from(node.nodeMatrix)).toEqual(Array.from(mat4.create()));
		node.addTransformation({id: "sdtf", matrix: sdtf});
		expect(Array.from(node.nodeMatrix)).toEqual(Array.from(mat4.create()));
		node.addTransformation({id: "a", matrix: a});
		expect(Array.from(node.nodeMatrix)).toEqual(Array.from(a));
		node.addTransformation({id: "b", matrix: b});
		expect(Array.from(node.nodeMatrix)).toEqual(
			Array.from(product([a, b])),
		);
	});

	test("nodeMatrix is a copy: changing it leaves the transformation alone", () => {
		const a = translation(1, 2, 3);
		const node = new TreeNode("n");
		node.addTransformation({id: "a", matrix: a});
		node.nodeMatrix[12] = 100;
		expect(a[12]).toBe(1);
		expect(node.nodeMatrix[12]).toBe(1);
	});

	test("worldMatrix multiplies the ancestors' node matrices from the top", () => {
		const a = translation(1, 0, 0);
		const b = rotation(0.4);
		const c = translation(0, 2, 0);
		const d = rotation(1.1);
		const root = new TreeNode("root");
		const middle = new TreeNode("middle", root);
		const leaf = new TreeNode("leaf", middle);
		root.addTransformation({id: "a", matrix: a});
		middle.addTransformation({id: "b", matrix: b});
		leaf.addTransformation({id: "c", matrix: c});
		leaf.addTransformation({id: "d", matrix: d});

		const own = product([c, d]);
		const expected = mat4.multiply(
			mat4.create(),
			root.nodeMatrix,
			mat4.multiply(mat4.create(), middle.nodeMatrix, own),
		);
		expect(Array.from(leaf.worldMatrix)).toEqual(Array.from(expected));
		expect(Array.from(new TreeNode("alone").worldMatrix)).toEqual(
			Array.from(mat4.create()),
		);
	});

	test("updateVersion gives every ancestor a new version once", () => {
		const root = new TreeNode("root");
		const middle = new TreeNode("middle", root);
		const leaf = new TreeNode("leaf", middle);
		const before = [root.version, middle.version, leaf.version];
		leaf.updateVersion(true, false);
		expect(root.version).not.toBe(before[0]);
		expect(middle.version).not.toBe(before[1]);
		expect(leaf.version).not.toBe(before[2]);
	});
});

describe("box - SS-10647", () => {
	/** The corners through the matrix, one vector each, as the old code did. */
	const applyReference = (box: Box, matrix: mat4) => {
		const min = box.min;
		const max = box.max;
		const lo = vec3.fromValues(Infinity, Infinity, Infinity);
		const hi = vec3.fromValues(-Infinity, -Infinity, -Infinity);
		for (const x of [min[0], max[0]])
			for (const y of [min[1], max[1]])
				for (const z of [min[2], max[2]]) {
					const point = vec3.transformMat4(
						vec3.create(),
						vec3.fromValues(x, y, z),
						matrix,
					);
					for (let i = 0; i < 3; i++) {
						lo[i] = Math.min(lo[i], point[i]);
						hi[i] = Math.max(hi[i], point[i]);
					}
				}
		return {min: Array.from(lo), max: Array.from(hi)};
	};

	test("applyMatrix gives the box of the transformed corners", () => {
		const matrices = [
			translation(5, -2, 1),
			rotation(0.9),
			mat4.multiply(mat4.create(), rotation(2.2), translation(3, 1, -4)),
			mat4.perspective(mat4.create(), 1, 1.5, 0.1, 100),
		];
		for (const matrix of matrices) {
			const box = new Box(
				vec3.fromValues(-1, -2, -0.5),
				vec3.fromValues(3, 1, 2.5),
			);
			const expected = applyReference(box, matrix);
			expect(box.applyMatrix(matrix)).toBe(box);
			expect(Array.from(box.min)).toEqual(expected.min);
			expect(Array.from(box.max)).toEqual(expected.max);
		}
	});

	test("reset empties the box and its sphere", () => {
		const box = new Box(vec3.fromValues(1, 2, 3), vec3.fromValues(4, 5, 6));
		expect(box.boundingSphere.radius).toBeGreaterThan(0);
		const sphere = box.boundingSphere;
		box.reset();
		expect(box.isEmpty()).toBe(true);
		// the sphere object is kept and zeroed, as vec3.zero did
		expect(sphere.radius).toBe(0);
		expect(Array.from(sphere.center)).toEqual([0, 0, 0]);
		box.union(new Box(vec3.fromValues(0, 0, 0), vec3.fromValues(1, 1, 1)));
		expect(Array.from(box.min)).toEqual([0, 0, 0]);
		expect(Array.from(box.max)).toEqual([1, 1, 1]);
	});

	test("union, containsPoint, clampPoint, intersect and clone agree with the bounds", () => {
		const box = new Box(vec3.fromValues(0, 0, 0), vec3.fromValues(2, 2, 2));
		box.union(new Box(vec3.fromValues(-1, 1, 1), vec3.fromValues(1, 3, 4)));
		expect(Array.from(box.min)).toEqual([-1, 0, 0]);
		expect(Array.from(box.max)).toEqual([2, 3, 4]);
		expect(box.containsPoint(vec3.fromValues(0, 1, 1))).toBe(true);
		expect(box.containsPoint(vec3.fromValues(3, 1, 1))).toBe(false);
		expect(Array.from(box.clampPoint(vec3.fromValues(5, -5, 2)))).toEqual([
			2, 0, 2,
		]);
		expect(
			box.intersect(vec3.fromValues(-5, 1, 1), vec3.fromValues(1, 0, 0)),
		).toBe(4);
		const clone = box.clone();
		expect(Array.from(clone.min)).toEqual(Array.from(box.min));
		expect(clone.min).not.toBe(box.min);
	});
});
