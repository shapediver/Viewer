import {
	computeGrabScale,
	computeRotationHandleOffset,
	GRAZING_FORESHORTENING,
	MAX_MINIMUM_OFFSET_HEIGHTS,
	NO_CAP_FORESHORTENING,
	shorterSideOfQuad,
} from "../src/implementation/rectangleTransform/rectangleTransformHandleMath";

describe("computeGrabScale", () => {
	it("is 1 at and above shrinkBelow", () => {
		expect(computeGrabScale(60, 60)).toBe(1);
		expect(computeGrabScale(500, 60)).toBe(1);
	});

	it("is 0 at and below half of shrinkBelow", () => {
		expect(computeGrabScale(30, 60)).toBe(0);
		expect(computeGrabScale(5, 60)).toBe(0);
		expect(computeGrabScale(-3, 60)).toBe(0);
	});

	it("shrinks linearly in between", () => {
		expect(computeGrabScale(45, 60)).toBeCloseTo(0.5, 10);
		expect(computeGrabScale(37.5, 60)).toBeCloseTo(0.25, 10);
	});

	it("is 1 when the shrinking is off", () => {
		expect(computeGrabScale(10, 0)).toBe(1);
		expect(computeGrabScale(10, -5)).toBe(1);
		expect(computeGrabScale(10, NaN)).toBe(1);
	});

	it("is 1 for a side which is not a number", () => {
		expect(computeGrabScale(NaN, 60)).toBe(1);
	});
});

describe("shorterSideOfQuad", () => {
	it("measures an axis-aligned rectangle", () => {
		expect(
			shorterSideOfQuad([
				[0, 0],
				[40, 0],
				[40, 10],
				[0, 10],
			]),
		).toBeCloseTo(10, 10);
	});

	it("measures a rotated rectangle by its sides, not its bounds", () => {
		const angle = Math.PI / 4;
		const rotate = ([x, y]: number[]) => [
			x * Math.cos(angle) - y * Math.sin(angle),
			x * Math.sin(angle) + y * Math.cos(angle),
		];
		const corners = [
			[0, 0],
			[40, 0],
			[40, 10],
			[0, 10],
		].map(rotate);
		expect(shorterSideOfQuad(corners)).toBeCloseTo(10, 10);
	});

	it("accepts typed arrays", () => {
		expect(
			shorterSideOfQuad([
				new Float32Array([0, 0]),
				new Float32Array([3, 0]),
				new Float32Array([3, 4]),
				new Float32Array([0, 4]),
			]),
		).toBeCloseTo(3, 5);
	});
});

describe("computeRotationHandleOffset", () => {
	// a rectangle of 2 units, 0.25 of its height is 0.5 units
	it("takes the minimum for a small rectangle", () => {
		// 30 px at 0.1 units per px = 3 units
		expect(computeRotationHandleOffset(2, 0.25, 30, 0.1)).toBeCloseTo(
			3,
			10,
		);
	});

	it("takes handleDistance times height for a large rectangle", () => {
		// 30 px at 0.001 units per px = 0.03 units
		expect(computeRotationHandleOffset(2, 0.25, 30, 0.001)).toBeCloseTo(
			0.5,
			10,
		);
	});

	it("gives a tiny rectangle seen from the front the full minimum", () => {
		// 5 units tall at 1 unit per px: 30 px are 30 units (6 heights)
		expect(computeRotationHandleOffset(5, 0.25, 30, 1, 1)).toBe(30);
		// (also without the foreshortening)
		expect(computeRotationHandleOffset(5, 0.25, 30, 1)).toBe(30);
	});

	it("caps the minimum at a few heights at a grazing angle", () => {
		// a foreshortening of 0.1: a pixel of 10 units would give 300 units
		expect(computeRotationHandleOffset(2, 0.25, 30, 10, 0.1)).toBe(
			MAX_MINIMUM_OFFSET_HEIGHTS * 2,
		);
		expect(
			computeRotationHandleOffset(
				2,
				0.25,
				30,
				10,
				GRAZING_FORESHORTENING,
			),
		).toBe(MAX_MINIMUM_OFFSET_HEIGHTS * 2);
		// the relative offset is still the larger one when it exceeds the cap
		expect(computeRotationHandleOffset(2, 5, 30, 10, 0.1)).toBe(10);
	});

	it("does not cap the minimum from NO_CAP_FORESHORTENING on", () => {
		expect(
			computeRotationHandleOffset(2, 0.25, 30, 10, NO_CAP_FORESHORTENING),
		).toBe(300);
		expect(computeRotationHandleOffset(2, 0.25, 30, 10, 0.9)).toBe(300);
	});

	it("fades the cap in linearly in between (no jump)", () => {
		// halfway: 300 + (8 - 300) / 2
		expect(computeRotationHandleOffset(2, 0.25, 30, 10, 0.375)).toBeCloseTo(
			154,
			10,
		);
		// continuous at both ends
		expect(
			computeRotationHandleOffset(
				2,
				0.25,
				30,
				10,
				NO_CAP_FORESHORTENING - 1e-9,
			),
		).toBeCloseTo(300, 4);
		expect(
			computeRotationHandleOffset(
				2,
				0.25,
				30,
				10,
				GRAZING_FORESHORTENING + 1e-9,
			),
		).toBeCloseTo(8, 4);
	});

	it("is today's offset without a minimum", () => {
		expect(computeRotationHandleOffset(2, 0.25, 0, 0.1)).toBe(0.5);
		expect(computeRotationHandleOffset(2, 0.25, -1, 0.1)).toBe(0.5);
	});

	it("is today's offset when the size of a pixel cannot be measured", () => {
		expect(computeRotationHandleOffset(2, 0.25, 30, 0)).toBe(0.5);
		expect(computeRotationHandleOffset(2, 0.25, 30, NaN)).toBe(0.5);
	});
});
