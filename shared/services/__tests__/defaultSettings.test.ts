import {latestVersion, validate} from "@shapediver/viewer.settings";
import {defaultSettings} from "../src/settings-engine/SettingsEngine";

type Preset = keyof typeof defaultSettings;

const PRESETS = Object.keys(defaultSettings) as Preset[];

// What each preset drew before settings 8.0 listed these fields in every preset:
// a field a preset left out took the viewer's fallback, which is the look of
// settings before 8.0. The values must not change.
const OLD_LOOK_RENDERING = {
	accumulationFrames: 0,
	accumulationFramesMobile: 0,
	accumulationMode: "display",
	ambientOcclusionWhileMoving: true,
	softShadowsWhileMoving: true,
	shadowFilter: "smooth",
	renderScaleWhileMoving: 1,
	renderScaleFilter: "bilinear",
	renderScaleWhileMovingMin: 1,
	settleReflectionsOverFrames: false,
};
const OLD_LOOK_POSTPROCESSING = {
	antiAliasingOnAccumulation: true,
	temporalAntiAliasing: false,
	temporalAntiAliasingMobile: false,
};

const EXPECTED: Record<
	Preset,
	{
		rendering: Record<string, unknown>;
		postprocessing: Record<string, unknown>;
	}
> = {
	// settings 8.0 (SS-10910): the jewelry values, except gems and AO
	default: {
		rendering: {
			accumulationFrames: 32,
			accumulationFramesMobile: 8,
			accumulationMode: "hdr",
			ambientOcclusionWhileMoving: true,
			softShadowsWhileMoving: true,
			shadowFilter: "smooth",
			renderScaleWhileMoving: 0.85,
			renderScaleFilter: "bicubic",
			renderScaleWhileMovingMin: 0.7,
			settleReflectionsOverFrames: true,
		},
		postprocessing: {
			antiAliasingOnAccumulation: false,
			temporalAntiAliasing: true,
			temporalAntiAliasingMobile: false,
		},
	},
	furniture: {
		rendering: OLD_LOOK_RENDERING,
		postprocessing: OLD_LOOK_POSTPROCESSING,
	},
	highPerformance: {
		rendering: OLD_LOOK_RENDERING,
		postprocessing: OLD_LOOK_POSTPROCESSING,
	},
	medical: {
		rendering: OLD_LOOK_RENDERING,
		postprocessing: OLD_LOOK_POSTPROCESSING,
	},
	twoDimensional: {
		rendering: OLD_LOOK_RENDERING,
		postprocessing: OLD_LOOK_POSTPROCESSING,
	},
	jewelry: {
		rendering: {
			accumulationFrames: 32,
			accumulationFramesMobile: 8,
			accumulationMode: "hdr",
			ambientOcclusionWhileMoving: true,
			softShadowsWhileMoving: true,
			shadowFilter: "smooth",
			renderScaleWhileMoving: 0.7,
			renderScaleFilter: "sharp",
			renderScaleWhileMovingMin: 0.5,
			settleReflectionsOverFrames: true,
		},
		postprocessing: {
			antiAliasingOnAccumulation: false,
			temporalAntiAliasing: true,
			temporalAntiAliasingMobile: false,
		},
	},
};

describe("default settings presets", () => {
	it("covers every preset", () => {
		expect(PRESETS.sort()).toEqual(Object.keys(EXPECTED).sort());
	});

	it.each(PRESETS)(
		"%s is valid settings of the pinned settings package",
		(preset) => {
			const settings = defaultSettings[preset]();
			expect(latestVersion).toBe("8.0");
			expect(settings.settings_version).toBe(latestVersion);
			expect(() => validate(settings)).not.toThrow();
		},
	);

	it.each(PRESETS)(
		"%s keeps its rendering and post-processing values",
		(preset) => {
			const settings = defaultSettings[preset]() as unknown as {
				rendering: Record<string, unknown>;
				postprocessing: Record<string, unknown>;
			};
			const {rendering, postprocessing} = EXPECTED[preset];
			for (const [key, value] of Object.entries(rendering))
				expect([preset, key, settings.rendering[key]]).toEqual([
					preset,
					key,
					value,
				]);
			for (const [key, value] of Object.entries(postprocessing))
				expect([preset, key, settings.postprocessing[key]]).toEqual([
					preset,
					key,
					value,
				]);
		},
	);

	it.each(PRESETS)("%s caps phones at 1920x1080 (SS-10918)", (preset) => {
		const settings = defaultSettings[preset]() as unknown as {
			rendering: Record<string, unknown>;
		};
		expect(settings.rendering.maximumRenderingSizeMobile).toEqual({
			width: 1920,
			height: 1080,
		});
	});
});
