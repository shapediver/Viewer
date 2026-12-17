import {expect, test} from "@playwright/test";
import {SDObject} from "../../rendering-engine/rendering-engine-threejs/src/objects/SDObject";

/**
 * `SDObject.applyTransformation` (SS-10947): by default the matrix is
 * composed from position, quaternion and scale, which drops a shear; with
 * `exact` it is kept as given.
 */

// Symmetric scale along a diagonal axis: a matrix with shear.
// A Float32Array like gl-matrix makes: the applied copy compares exactly.
const SHEARED = new Float32Array([
	1.07, 0.05, 0, 0, 0.05, 1.07, 0, 0, 0, 0, 1, 0, 0.1, 0.2, 0, 1,
]) as never;

function dot(e: number[], a: number, b: number) {
	return (
		e[a * 4] * e[b * 4] +
		e[a * 4 + 1] * e[b * 4 + 1] +
		e[a * 4 + 2] * e[b * 4 + 2]
	);
}

test("by default the shear is removed", () => {
	const object = new SDObject("a", "1");
	object.applyTransformation(SHEARED);
	const e = object.matrix.elements;
	expect(dot(e, 0, 1)).toBeCloseTo(0, 6);
	expect(e[12]).toBeCloseTo(0.1, 6);
	expect(e[13]).toBeCloseTo(0.2, 6);
});

test("exact keeps the matrix as given", () => {
	const object = new SDObject("a", "1");
	object.applyTransformation(SHEARED, true);
	const e = object.matrix.elements;
	for (let i = 0; i < 16; i++)
		expect(e[i]).toBeCloseTo((SHEARED as number[])[i], 6);
});

test("the same matrix with the other flag is applied again", () => {
	const object = new SDObject("a", "1");
	object.applyTransformation(SHEARED);
	expect(dot(object.matrix.elements, 0, 1)).toBeCloseTo(0, 6);
	object.applyTransformation(SHEARED, true);
	expect(object.matrix.elements[4]).toBeCloseTo(0.05, 6);
	object.applyTransformation(SHEARED);
	expect(dot(object.matrix.elements, 0, 1)).toBeCloseTo(0, 6);
});

test("the same matrix with the same flag is not applied again", () => {
	const object = new SDObject("a", "1");
	object.applyTransformation(SHEARED, true);
	object.matrixWorldNeedsUpdate = false;
	object.applyTransformation(SHEARED, true);
	expect(object.matrixWorldNeedsUpdate).toBe(false);
});
