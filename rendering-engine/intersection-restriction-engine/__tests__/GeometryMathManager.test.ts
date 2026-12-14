import {SystemInfo} from "@shapediver/viewer";
import {GeometryMathManager} from "../src/implementation/GeometryMathManager";

jest.mock("@shapediver/viewer", () => ({
	SystemInfo: {instance: {isMobile: false}},
}));

// The canvas is 1000 x 1000 px: the NDC of the stub camera maps to canvas px
// (x px right of the centre), a ray along -z hits a point at z = 0 with a
// screen distance of its x offset.
const createManager = (pointSize = 1, clientHeight = 1080) => {
	const viewport = {
		camera: {
			project: (p: number[]) => [p[0] / 500, p[1] / 500, 0],
		},
		canvas: {width: 1000, height: 1000, clientHeight},
		pointSize,
	};
	// size_0 30 and a factor of 1.2: a point is hit within 18 px (36 / 2)
	const settings = {
		points: {size_0: 30},
		distanceMultiplicationFactor: 1.2,
	};
	return new GeometryMathManager(viewport as never, settings as never);
};

const hits = (
	manager: GeometryMathManager,
	distancePx: number,
	drawnSize?: number,
) =>
	manager.checkPointDistances(
		{origin: [distancePx, 0, 10], direction: [0, 0, -1]} as never,
		new Float32Array([0, 0, 0]),
		drawnSize,
	) !== undefined;

const setMobile = (isMobile: boolean) => {
	(SystemInfo.instance as {isMobile: boolean}).isMobile = isMobile;
};

describe("GeometryMathManager.checkPointDistances", () => {
	afterEach(() => setMobile(false));

	describe("desktop", () => {
		it("hits within half of size_0 x factor without a provider", () => {
			const manager = createManager();
			expect(hits(manager, 17)).toBe(true);
			expect(hits(manager, 19)).toBe(false);
		});

		it("is the same at grab scale 1", () => {
			const manager = createManager();
			manager.setGrabScaleProvider(() => 1);
			expect(hits(manager, 17)).toBe(true);
			expect(hits(manager, 19)).toBe(false);
		});

		it("shrinks to the drawn size (size_0) at grab scale 0", () => {
			const manager = createManager();
			manager.setGrabScaleProvider(() => 0);
			expect(hits(manager, 14)).toBe(true);
			expect(hits(manager, 16)).toBe(false);
		});

		it("is linear in between", () => {
			const manager = createManager();
			manager.setGrabScaleProvider(() => 0.5);
			// (30 + 36) / 2 = 33: a radius of 16.5
			expect(hits(manager, 16)).toBe(true);
			expect(hits(manager, 17)).toBe(false);
		});

		it("uses the drawn size of the parameter (controls) as the floor", () => {
			const manager = createManager();
			manager.setGrabScaleProvider(() => 0);
			// 20 px drawn: a radius of 10
			expect(hits(manager, 9, 20)).toBe(true);
			expect(hits(manager, 11, 20)).toBe(false);
			// without the grab scale the parameter does not matter
			manager.setGrabScaleProvider(undefined);
			expect(hits(manager, 17, 20)).toBe(true);
			expect(hits(manager, 19, 20)).toBe(false);
		});

		it("scales the drawn size like the rendering (point size, height)", () => {
			// 30 x 2 x (540 / 1080) = 30 drawn px
			const manager = createManager(2, 540);
			manager.setGrabScaleProvider(() => 0);
			expect(hits(manager, 14)).toBe(true);
			expect(hits(manager, 16)).toBe(false);
			// 30 x 1 x (2160 / 1080) = 60 drawn px, capped by today's 36
			const large = createManager(1, 2160);
			large.setGrabScaleProvider(() => 0);
			expect(hits(large, 17)).toBe(true);
			expect(hits(large, 19)).toBe(false);
		});
	});

	describe("mobile", () => {
		beforeEach(() => setMobile(true));

		it("doubles the regular threshold once (not four times)", () => {
			const manager = createManager();
			expect(hits(manager, 35)).toBe(true);
			expect(hits(manager, 37)).toBe(false);
			manager.setGrabScaleProvider(() => 1);
			expect(hits(manager, 35)).toBe(true);
			expect(hits(manager, 37)).toBe(false);
		});

		it("blends the doubled threshold with the drawn size at grab scale 0.5", () => {
			const manager = createManager();
			manager.setGrabScaleProvider(() => 0.5);
			// drawn 20: 20 + (72 - 20) / 2 = 46, a radius of 23
			expect(hits(manager, 22, 20)).toBe(true);
			expect(hits(manager, 24, 20)).toBe(false);
			// drawn 30: 30 + (72 - 30) / 2 = 51, a radius of 25.5
			expect(hits(manager, 25)).toBe(true);
			expect(hits(manager, 26)).toBe(false);
		});

		it("shrinks to the drawn size without doubling at grab scale 0", () => {
			const manager = createManager();
			manager.setGrabScaleProvider(() => 0);
			expect(hits(manager, 14)).toBe(true);
			expect(hits(manager, 16)).toBe(false);
			expect(hits(manager, 9, 20)).toBe(true);
			expect(hits(manager, 11, 20)).toBe(false);
		});
	});

	describe("screenSpaceDistanceCheck", () => {
		const check = (manager: GeometryMathManager, distancePx: number) =>
			manager.screenSpaceDistanceCheck(
				[distancePx, 0, 0] as never,
				[0, 0, 0] as never,
				36,
			).check;

		it("still doubles the threshold on mobile by default", () => {
			const manager = createManager();
			setMobile(true);
			// 36 x 2: a radius of 36
			expect(check(manager, 35)).toBe(true);
			expect(check(manager, 37)).toBe(false);
		});

		it("does not double it on desktop", () => {
			const manager = createManager();
			expect(check(manager, 17)).toBe(true);
			expect(check(manager, 19)).toBe(false);
		});
	});
});
