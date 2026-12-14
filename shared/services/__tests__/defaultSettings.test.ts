import {latestVersion, validate} from "@shapediver/viewer.settings";
import {defaultSettings} from "../src/settings-engine/SettingsEngine";

type Preset = keyof typeof defaultSettings;

const PRESETS = Object.keys(defaultSettings) as Preset[];

// Viewer 3.24.0 stays on settings 7.1. These keys only exist in the later
// settings version (8.0), so no 7.1 preset may contain them.
const NEW_KEYS: Record<string, string[]> = {
	rendering: [
		"accumulationFrames",
		"accumulationFramesMobile",
		"accumulationMode",
		"ambientOcclusionWhileMoving",
		"softShadowsWhileMoving",
		"shadowFilter",
		"renderScaleWhileMoving",
		"renderScaleWhileMovingMin",
		"renderScaleFilter",
		"settleReflectionsOverFrames",
		"maximumRenderingSize",
		"maximumRenderingSizeMobile",
	],
	postprocessing: [
		"hdr",
		"antiAliasingOnAccumulation",
		"temporalAntiAliasing",
		"temporalAntiAliasingMobile",
	],
	environment: [
		"mapPbrMode",
		"mapOrientation",
		"mapAnalyticDfg",
		"mapFiltering",
		"mapSquaredRoughnessBend",
	],
	material: [
		"physicalGemDispersion",
		"physicalGemFresnel",
		"gemExitRefraction",
		"gemEnvironmentMapLookup",
		"gemExitPointSearch",
		"gemDispersionMode",
		"gemInternalLight",
		"gemLighting",
		"gemSceneRefraction",
		"gemEnvironmentMapIntensity",
		"gemEnvironmentMap",
		"gemEnvironmentMapRotation",
		"gemClampColor",
		"gemTracing",
		"gemNormalMapResolution",
	],
};

// The effect properties that settings 7.1 know, per effect type
const EFFECT_PROPERTIES_7_1: Record<string, string[]> = {
	bloom: [
		"blendFunction",
		"intensity",
		"kernelSize",
		"luminanceSmoothing",
		"luminanceThreshold",
		"mipmapBlur",
	],
	ssao: [
		"resolutionScale",
		"spp",
		"distance",
		"distanceIntensity",
		"intensity",
		"color",
		"iterations",
		"radius",
		"rings",
		"lumaPhi",
		"depthPhi",
		"normalPhi",
		"samples",
	],
};

describe("default settings presets", () => {
	it("stays on settings version 7.1", () => {
		expect(latestVersion).toBe("7.1");
	});

	it.each(PRESETS)(
		"%s is valid settings of the pinned settings package",
		(preset) => {
			const settings = defaultSettings[preset]();
			expect(settings.settings_version).toBe("7.1");
			expect(settings.settings_version).toBe(latestVersion);
			expect(() => validate(settings)).not.toThrow();
		},
	);

	it.each(PRESETS)("%s has no key that is newer than 7.1", (preset) => {
		const settings = defaultSettings[preset]() as unknown as Record<
			string,
			Record<string, unknown>
		>;
		for (const [section, keys] of Object.entries(NEW_KEYS))
			for (const key of keys)
				expect([
					preset,
					section,
					key,
					key in settings[section],
				]).toEqual([preset, section, key, false]);
	});

	it.each(PRESETS)(
		"%s has only post-processing effects and properties of 7.1",
		(preset) => {
			const settings = defaultSettings[preset]() as unknown as {
				postprocessing: {
					effects?: {
						type: string;
						properties?: Record<string, unknown>;
					}[];
				};
			};
			for (const effect of settings.postprocessing.effects ?? []) {
				expect(Object.keys(EFFECT_PROPERTIES_7_1)).toContain(
					effect.type,
				);
				for (const key of Object.keys(effect.properties ?? {}))
					expect(EFFECT_PROPERTIES_7_1[effect.type]).toContain(key);
			}
		},
	);

	// The presets are the 3.23 presets; only these values differ from them
	it("the jewelry preset has the 3.23 look with the contact shadow", () => {
		const settings = defaultSettings.jewelry() as any;
		expect(settings.environment.map).toBe("jewelry_studio");
		expect(settings.postprocessing.antiAliasingTechniqueMobile).toBe(
			"fxaa",
		);
		expect(settings.postprocessing.effects).toEqual([
			{
				type: "bloom",
				properties: {intensity: 1, luminanceThreshold: 0.95},
			},
		]);
		expect(settings.environmentGeometry).toMatchObject({
			contactShadowVisibility: true,
			contactShadowBlur: 3.5,
			contactShadowDarkness: 1.5,
			contactShadowOpacity: 0.6,
		});
	});

	it("the default preset has SSAO with a resolution scale of 0.5", () => {
		const settings = defaultSettings.default() as any;
		const ssao = settings.postprocessing.effects.filter(
			(e: any) => e.type === "ssao",
		);
		expect(ssao).toHaveLength(1);
		expect(ssao[0].properties.resolutionScale).toBe(0.5);
	});
});
