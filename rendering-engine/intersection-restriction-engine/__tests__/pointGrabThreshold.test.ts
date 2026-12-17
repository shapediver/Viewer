import {computePointGrabThreshold} from "../src/implementation/pointGrabThreshold";

describe("computePointGrabThreshold", () => {
	// size 30, factor 1.2: today's threshold is 36 (a grab radius of 18)
	const size = 30;
	const factor = 1.2;

	it("is today's threshold without a grab scale", () => {
		expect(computePointGrabThreshold(size, factor, false)).toBeCloseTo(
			36,
			10,
		);
		expect(
			computePointGrabThreshold(size, factor, false, undefined, 10),
		).toBeCloseTo(36, 10);
	});

	it("is today's threshold at grab scale 1 and above", () => {
		expect(computePointGrabThreshold(size, factor, false, 1, 10)).toBe(
			size * factor,
		);
		expect(computePointGrabThreshold(size, factor, false, 2, 10)).toBe(
			size * factor,
		);
	});

	it("shrinks linearly to the drawn size", () => {
		expect(
			computePointGrabThreshold(size, factor, false, 0.5, 20),
		).toBeCloseTo(28, 10);
		expect(
			computePointGrabThreshold(size, factor, false, 0, 20),
		).toBeCloseTo(20, 10);
		expect(
			computePointGrabThreshold(size, factor, false, -1, 20),
		).toBeCloseTo(20, 10);
	});

	it("uses the size of the points as the drawn size by default", () => {
		expect(computePointGrabThreshold(size, factor, false, 0)).toBe(size);
		expect(computePointGrabThreshold(size, factor, false, 0.5)).toBeCloseTo(
			33,
			10,
		);
	});

	it("doubles the regular threshold on mobile, also when shrinking", () => {
		// the same as the old doubling of the check: 36 * 2
		expect(computePointGrabThreshold(size, factor, true)).toBeCloseTo(
			72,
			10,
		);
		expect(
			computePointGrabThreshold(size, factor, true, 1, 20),
		).toBeCloseTo(72, 10);
		expect(
			computePointGrabThreshold(size, factor, true, 0.5, 20),
		).toBeCloseTo(46, 10);
		// the drawn size is not doubled
		expect(
			computePointGrabThreshold(size, factor, true, 0, 20),
		).toBeCloseTo(20, 10);
	});

	it("never grows the grab area above today's threshold", () => {
		// the drawn size is larger than today's threshold
		expect(computePointGrabThreshold(10, 1, false, 0, 50)).toBe(10);
		expect(computePointGrabThreshold(10, 1, false, 0.5, 50)).toBe(10);
	});
});
