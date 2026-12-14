import {expect, test} from "@playwright/test";
import {RenderingManager} from "../../rendering-engine/rendering-engine-threejs/src/managers/RenderingManager";
import {
	DEFAULT_MAXIMUM_RENDERING_SIZE,
	LEGACY_MAXIMUM_RENDERING_SIZE,
} from "../../rendering-engine/rendering-engine-threejs/src/managers/SettingsManager";

/**
 * Runs calculateSize on a fake with the fields it reads and returns the
 * drawing buffer (css size times the pixel ratio that was set), SS-10918.
 */
function buffer(
	pixelRatio: number,
	width: number,
	height: number,
	cap: {width: number; height: number},
): {width: number; height: number} {
	let ratio = 1;
	const fake = {
		pixelRatioOverride: pixelRatio,
		_width: width,
		_height: height,
		_renderingEngine: {
			automaticResizing: false,
			maximumRenderingSize: cap,
			renderer: {
				getPixelRatio: (): number => ratio,
				setPixelRatio: (value: number): void => {
					ratio = value;
				},
			},
		},
	};
	(RenderingManager.prototype as any).calculateSize.call(fake);
	return {
		width: Math.round(width * ratio),
		height: Math.round(height * ratio),
	};
}

test.describe("maximum rendering size constants", () => {
	test("defaults", () => {
		expect(DEFAULT_MAXIMUM_RENDERING_SIZE.mobile).toEqual({
			width: 1920,
			height: 1080,
		});
		expect(DEFAULT_MAXIMUM_RENDERING_SIZE.desktop).toEqual({
			width: 2560,
			height: 1440,
		});
	});

	test("legacy", () => {
		expect(LEGACY_MAXIMUM_RENDERING_SIZE.mobile).toEqual({
			width: 1920,
			height: 1080,
		});
		expect(LEGACY_MAXIMUM_RENDERING_SIZE.desktop).toEqual({
			width: 1920,
			height: 1080,
		});
	});
});

test.describe("calculateSize", () => {
	const cap1080 = {width: 1920, height: 1080};

	test("phone at DPR 3, cap 1920x1080, is turned to the view", () => {
		expect(buffer(3, 390, 844, cap1080)).toEqual({
			width: 887,
			height: 1920,
		});
		expect(buffer(3, 844, 390, cap1080)).toEqual({
			width: 1920,
			height: 887,
		});
	});

	test("phone at DPR 3, explicit cap 1280x720, is turned to the view", () => {
		const cap = {width: 1280, height: 720};
		expect(buffer(3, 390, 844, cap)).toEqual({width: 591, height: 1280});
		expect(buffer(3, 844, 390, cap)).toEqual({width: 1280, height: 591});
	});

	test("DPR 2 at 1280x720 fills the cap, portrait too", () => {
		expect(buffer(2, 1280, 720, cap1080)).toEqual({
			width: 1920,
			height: 1080,
		});
		expect(buffer(2, 720, 1280, cap1080)).toEqual({
			width: 1080,
			height: 1920,
		});
	});

	test("a view under the cap is unchanged", () => {
		expect(buffer(1, 1280, 720, cap1080)).toEqual({
			width: 1280,
			height: 720,
		});
		expect(buffer(1, 400, 800, cap1080)).toEqual({width: 400, height: 800});
	});

	test("a cap given in portrait orientation acts like landscape on a landscape view", () => {
		expect(buffer(2, 1280, 720, {width: 1080, height: 1920})).toEqual({
			width: 1920,
			height: 1080,
		});
	});

	test("screenshot size equal to the cap is exact", () => {
		expect(buffer(1, 1080, 1920, {width: 1080, height: 1920})).toEqual({
			width: 1080,
			height: 1920,
		});
		expect(buffer(1, 1920, 1080, cap1080)).toEqual({
			width: 1920,
			height: 1080,
		});
	});

	test("DPR 1.5 desktop view", () => {
		expect(buffer(1.5, 1600, 900, cap1080)).toEqual({
			width: 1920,
			height: 1080,
		});
		expect(buffer(1.5, 1600, 900, {width: 2560, height: 1440})).toEqual({
			width: 2400,
			height: 1350,
		});
	});
});
