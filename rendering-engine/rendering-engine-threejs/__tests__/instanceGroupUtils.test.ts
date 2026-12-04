import {Converter} from "@shapediver/viewer.shared.services";
import {type Color} from "@shapediver/viewer.shared.types";
import * as THREE from "three";
import {
	colorKey,
	composeInstanceMatrix,
	InstanceColorCache,
	sameMatrix,
	transformBox,
} from "../src/managers/instanceGroup/InstanceGroupUtils";
import {SDColor} from "../src/objects/SDColor";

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
 * SS-10782: the helpers of the instance conversion give what the code they
 * replace gave.
 */

/** `RenderingEngine.createThreeJsColor`, without the engine. */
function createThreeJsColor(color: Color, adjustment: boolean): SDColor {
	const sdColor = new SDColor(
		Converter.instance.toThreeJsColorInput(color),
		color,
	);
	sdColor.colorCorrection(adjustment);
	return sdColor;
}

describe("InstanceColorCache", () => {
	const colors: Color[] = [
		[255, 128, 0, 255],
		[0.2, 0.4, 0.6],
		new Float32Array([0.1, 0.2, 0.3, 1]) as unknown as number[],
		"#336699",
		"red",
		"rgba(10, 20, 30, 0.5)",
		0xff8800,
	];

	for (const adjustment of [true, false])
		test(`gives what createThreeJsColor gives (adjustment ${adjustment})`, () => {
			const cache = new InstanceColorCache((color) =>
				createThreeJsColor(color, adjustment),
			);
			for (const color of colors) {
				const expected = createThreeJsColor(color, adjustment);
				// a miss, then a hit
				for (let i = 0; i < 2; i++)
					expect(cache.get(color, adjustment)).toEqual([
						expected.r,
						expected.g,
						expected.b,
					]);
			}
		});

	test("converts a colour once", () => {
		const convert = jest.fn((color: Color) =>
			createThreeJsColor(color, true),
		);
		const cache = new InstanceColorCache(convert);
		for (let i = 0; i < 10; i++) cache.get([255, 0, 0, 255], true);
		cache.get([255, 0, 0, 255].slice(), true);
		expect(convert).toHaveBeenCalledTimes(1);
	});

	test("the adjustment setting is part of the key", () => {
		let adjustment = true;
		const cache = new InstanceColorCache((color) =>
			createThreeJsColor(color, adjustment),
		);
		const adjusted = cache.get("#336699", true);
		adjustment = false;
		const plain = cache.get("#336699", false);
		expect(plain).toEqual(
			(() => {
				const c = createThreeJsColor("#336699", false);
				return [c.r, c.g, c.b];
			})(),
		);
		expect(plain).not.toEqual(adjusted);
	});

	test("different values do not collide", () => {
		const keys = new Set<string | undefined>();
		for (const color of colors) keys.add(colorKey(color));
		// the same digits as a string, a number and an array
		keys.add(colorKey("255"));
		keys.add(colorKey(255));
		keys.add(colorKey([255]));
		keys.add(colorKey([25, 5]));
		expect(keys.size).toBe(colors.length + 4);
		const cache = new InstanceColorCache((color) =>
			createThreeJsColor(color, true),
		);
		const a = cache.get([255, 0, 0, 255], true);
		const b = cache.get([0, 255, 0, 255], true);
		expect(a).not.toEqual(b);
	});

	test("converts colour objects every time", () => {
		// a colour object has no key: two objects must not share one
		const convert = jest.fn(
			(color: Color) => color as unknown as THREE.Color,
		);
		const cache = new InstanceColorCache(convert);
		const red = new THREE.Color(1, 0, 0) as unknown as Color;
		const green = new THREE.Color(0, 1, 0) as unknown as Color;
		expect(colorKey(red)).toBeUndefined();
		expect(cache.get(red, true)).toEqual([1, 0, 0]);
		expect(cache.get(green, true)).toEqual([0, 1, 0]);
		expect(cache.get(red, true)).toEqual([1, 0, 0]);
		expect(convert).toHaveBeenCalledTimes(3);
	});

	test("returns a new array each time", () => {
		const cache = new InstanceColorCache((color) =>
			createThreeJsColor(color, true),
		);
		const first = cache.get([255, 0, 0, 255], true);
		first[0] = 42;
		expect(cache.get([255, 0, 0, 255], true)[0]).not.toBe(42);
	});

	test("is bounded", () => {
		const convert = jest.fn((color: Color) =>
			createThreeJsColor(color, true),
		);
		const cache = new InstanceColorCache(convert, 4);
		for (let i = 0; i < 20; i++) cache.get([i, 0, 0, 255], true);
		expect(convert).toHaveBeenCalledTimes(20);
		// the earlier colours were dropped, the result is still right
		const again = cache.get([0, 0, 0, 255], true);
		const expected = createThreeJsColor([0, 0, 0, 255], true);
		expect(again).toEqual([expected.r, expected.g, expected.b]);
		// colour 0 was dropped with the clear, so it was converted again
		expect(convert).toHaveBeenCalledTimes(21);
	});
});

describe("composeInstanceMatrix", () => {
	const world = new THREE.Matrix4()
		.makeRotationFromEuler(new THREE.Euler(0.3, 0.5, 0.7))
		.setPosition(1, 2, 3).elements;
	const offset = new THREE.Matrix4()
		.makeScale(2, 1, 0.5)
		.setPosition(0.5, -1, 4);

	/** The composition as it was before SS-10782. */
	const before = (worldMatrix: ArrayLike<number>, o?: THREE.Matrix4) => {
		if (!o) return new Float32Array(worldMatrix);
		return new Float32Array(
			new THREE.Matrix4().fromArray(worldMatrix).multiply(o).elements,
		);
	};

	test("without an offset it is a copy of the world matrix", () => {
		const world32 = new Float32Array(world);
		const result = composeInstanceMatrix(world32);
		expect(Array.from(result)).toEqual(Array.from(before(world32)));
		expect(result).not.toBe(world32);
	});

	test("with an offset it is world * offset", () => {
		const world32 = new Float32Array(world);
		expect(Array.from(composeInstanceMatrix(world32, offset))).toEqual(
			Array.from(before(world32, offset)),
		);
	});

	test("does not change the world matrix", () => {
		const world32 = new Float32Array(world);
		const copy = Array.from(world32);
		composeInstanceMatrix(world32, offset);
		expect(Array.from(world32)).toEqual(copy);
	});
});

describe("transformBox", () => {
	const local = new THREE.Box3(
		new THREE.Vector3(-1, 0, 0.5),
		new THREE.Vector3(2, 3, 4),
	);
	const matrices = [
		new THREE.Matrix4(),
		new THREE.Matrix4()
			.makeRotationFromEuler(new THREE.Euler(0.4, -1.2, 2.2))
			.setPosition(5, -6, 7),
		new THREE.Matrix4().makeScale(-1, 2, 0.5).setPosition(1, 1, 1),
		new THREE.Matrix4().makeShear(0.2, 0.1, 0, 0.3, 0, 0.4),
	];

	test("gives what Box3.applyMatrix4 gives", () => {
		for (const matrix of matrices) {
			const expected = local.clone().applyMatrix4(matrix);
			const result = transformBox(
				new THREE.Box3(),
				local,
				new Float32Array(matrix.elements),
			);
			const reference = local
				.clone()
				.applyMatrix4(
					new THREE.Matrix4().fromArray(
						new Float32Array(matrix.elements),
					),
				);
			expect(result.min.toArray()).toEqual(reference.min.toArray());
			expect(result.max.toArray()).toEqual(reference.max.toArray());
			expect(expected.isEmpty()).toBe(false);
		}
	});

	test("an empty box stays empty", () => {
		const result = transformBox(
			new THREE.Box3(
				new THREE.Vector3(1, 1, 1),
				new THREE.Vector3(2, 2, 2),
			),
			new THREE.Box3(),
			matrices[1].elements,
		);
		expect(result.isEmpty()).toBe(true);
	});
});

describe("sameMatrix", () => {
	test("compares the 16 values", () => {
		const a = new Float32Array(new THREE.Matrix4().elements);
		const b = a.slice();
		expect(sameMatrix(a, b)).toBe(true);
		b[12] = 1e-7;
		expect(sameMatrix(a, b)).toBe(false);
	});
});
