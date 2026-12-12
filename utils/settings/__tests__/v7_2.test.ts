import {
	convert,
	DefaultsV5,
	ISettingsV7_1,
	ISettingsV7_2,
	latestVersion,
	validate,
} from "../src";

const createSettingsV7_1 = (): ISettingsV7_1 => {
	const settings = <ISettingsV7_1>convert(DefaultsV5(), "7.1");
	settings.postprocessing.effects = [
		{type: "hbao", properties: {intensity: 2, radius: 0.5}},
		{type: "ssao", properties: {intensity: 1}},
		{type: "bloom", properties: {intensity: 1, mipmapBlur: true}},
	];
	return settings;
};

const createSettingsV7_2 = (): ISettingsV7_2 => {
	const settings = <ISettingsV7_2>convert(createSettingsV7_1(), "7.2");
	settings.postprocessing.effects = [
		{
			type: "hbao",
			properties: {
				intensity: 2,
				radius: 0.5,
				mode: "shading",
				specularOcclusion: "uniform",
				excludeGems: true,
			},
		},
		{
			type: "ssao",
			properties: {intensity: 1, mode: "composite", excludeGems: false},
		},
		{
			type: "bloom",
			properties: {
				intensity: 1,
				mipmapBlur: true,
				backgroundBloom: false,
				highlightsOnly: true,
			},
		},
	];
	return settings;
};

describe("settings V7.2", () => {
	it("latest version is 7.2", () => {
		expect(latestVersion).toBe("7.2");
	});

	it("validate - HBAO and SSAO mode", () => {
		const settings = createSettingsV7_2();
		expect(() => validate(settings, "7.2")).not.toThrow();
		expect(settings.postprocessing.effects[0].properties).toMatchObject({
			mode: "shading",
		});
		expect(settings.postprocessing.effects[1].properties).toMatchObject({
			mode: "composite",
		});
	});

	it("validate - mode is optional", () => {
		const settings = createSettingsV7_2();
		settings.postprocessing.effects = [
			{type: "hbao"},
			{type: "ssao", properties: {intensity: 1, excludeGems: false}},
		];
		expect(() => validate(settings, "7.2")).not.toThrow();
	});

	it("validate - bloom without properties is valid", () => {
		const settings = createSettingsV7_2();
		settings.postprocessing.effects = [{type: "bloom"}];
		expect(() => validate(settings, "7.2")).not.toThrow();
	});

	it("validate - bloom mipmapBlur is optional", () => {
		const settings = createSettingsV7_2();
		settings.postprocessing.effects = [
			{
				type: "bloom",
				properties: {backgroundBloom: false, highlightsOnly: true},
			},
		];
		expect(() => validate(settings, "7.2")).not.toThrow();
	});

	it("validate - bloom highlightLimit is an optional number", () => {
		const settings = createSettingsV7_2();
		expect(() => validate(settings, "7.2")).not.toThrow();
		(settings.postprocessing.effects[2].properties as any).highlightLimit =
			1;
		expect(() => validate(settings, "7.2")).not.toThrow();
		(settings.postprocessing.effects[2].properties as any).highlightLimit =
			"1";
		expect(() => validate(settings, "7.2")).toThrow();
	});

	it("convert 7.2 -> 7.1 -> 7.2 handles the bloom highlightLimit", () => {
		const settings = createSettingsV7_2();
		(settings.postprocessing.effects[2].properties as any).highlightLimit =
			1;

		const older = <ISettingsV7_1>convert(settings, "7.1");
		expect(older.postprocessing.effects[2].properties).not.toHaveProperty(
			"highlightLimit",
		);

		// settings saved by the Viewer with a 7.1 label keep the value
		(older.postprocessing.effects[2].properties as any).highlightLimit = 1;
		const newer = <ISettingsV7_2>convert(older, "7.2");
		expect(newer.postprocessing.effects[2].properties).toMatchObject({
			highlightLimit: 1,
		});
		expect(() => validate(newer, "7.2")).not.toThrow();
	});

	it("validate - bloom filter is an optional mipmap | dualFilter", () => {
		const settings = createSettingsV7_2();
		expect(() => validate(settings, "7.2")).not.toThrow();
		for (const filter of ["mipmap", "dualFilter"]) {
			(settings.postprocessing.effects[2].properties as any).filter =
				filter;
			expect(() => validate(settings, "7.2")).not.toThrow();
		}
		(settings.postprocessing.effects[2].properties as any).filter =
			"additive";
		expect(() => validate(settings, "7.2")).toThrow();
	});

	it("convert 7.2 -> 7.1 -> 7.2 handles the bloom filter", () => {
		const settings = createSettingsV7_2();
		(settings.postprocessing.effects[2].properties as any).filter =
			"dualFilter";

		const older = <ISettingsV7_1>convert(settings, "7.1");
		expect(older.postprocessing.effects[2].properties).not.toHaveProperty(
			"filter",
		);

		// settings saved by the Viewer with a 7.1 label keep the value
		(older.postprocessing.effects[2].properties as any).filter =
			"dualFilter";
		const newer = <ISettingsV7_2>convert(older, "7.2");
		expect(newer.postprocessing.effects[2].properties).toMatchObject({
			filter: "dualFilter",
		});
		expect(() => validate(newer, "7.2")).not.toThrow();
	});

	it("validate - renderScaleFilter accepts bilinear, bicubic and sharp", () => {
		for (const filter of ["bilinear", "bicubic", "sharp"] as const) {
			const settings = createSettingsV7_2();
			settings.rendering.renderScaleFilter = filter;
			expect(() => validate(settings, "7.2")).not.toThrow();
		}
		const settings = createSettingsV7_2();
		(settings.rendering as any).renderScaleFilter = "lanczos";
		expect(() => validate(settings, "7.2")).toThrow();
	});

	it("validate - gemEnvironmentMap accepts null, a string and a string array", () => {
		for (const value of [null, "studio", ["a", "b", "c", "d", "e", "f"]]) {
			const settings = createSettingsV7_2();
			settings.material.gemEnvironmentMap = value;
			expect(() => validate(settings, "7.2")).not.toThrow();
		}
	});

	it("validate - invalid HBAO mode fails", () => {
		const settings = createSettingsV7_2();
		(settings.postprocessing.effects[0].properties as any).mode = "invalid";
		expect(() => validate(settings, "7.2")).toThrow();
	});

	it("validate - AO specularOcclusion", () => {
		const settings = createSettingsV7_2();
		(
			settings.postprocessing.effects[1].properties as any
		).specularOcclusion = "physical";
		expect(() => validate(settings, "7.2")).not.toThrow();
		(
			settings.postprocessing.effects[0].properties as any
		).specularOcclusion = "invalid";
		expect(() => validate(settings, "7.2")).toThrow();
	});

	it("validate - SSAO algorithm", () => {
		const settings = createSettingsV7_2();
		(settings.postprocessing.effects[1].properties as any).algorithm =
			"sao";
		expect(() => validate(settings, "7.2")).not.toThrow();
		(settings.postprocessing.effects[1].properties as any).algorithm =
			"invalid";
		expect(() => validate(settings, "7.2")).toThrow();
	});

	it("validate - invalid SSAO mode fails", () => {
		const settings = createSettingsV7_2();
		(settings.postprocessing.effects[1].properties as any).mode = 1;
		expect(() => validate(settings, "7.2")).toThrow();
	});

	it("validate - missing new options fail", () => {
		const missing: ((s: ISettingsV7_2) => void)[] = [
			(s) => delete (s.postprocessing as any).hdr,
			(s) => delete (s.postprocessing as any).antiAliasingOnAccumulation,
			(s) => delete (s.postprocessing as any).temporalAntiAliasing,
			(s) => delete (s.postprocessing as any).temporalAntiAliasingMobile,
			(s) => delete (s.environment as any).mapPbrMode,
			(s) => delete (s.environment as any).mapOrientation,
			(s) => delete (s.environment as any).mapAnalyticDfg,
			(s) => delete (s.environment as any).mapFiltering,
			(s) => delete (s.environment as any).mapSquaredRoughnessBend,
			(s) => delete (s.material as any).physicalGemDispersion,
			(s) => delete (s.material as any).physicalGemFresnel,
			(s) => delete (s.material as any).gemExitRefraction,
			(s) => delete (s.material as any).gemEnvironmentMapLookup,
			(s) => delete (s.material as any).gemExitPointSearch,
			(s) => delete (s.material as any).gemDispersionMode,
			(s) => delete (s.material as any).gemInternalLight,
			(s) => delete (s.material as any).gemLighting,
			(s) => delete (s.material as any).gemSceneRefraction,
			(s) => delete (s.material as any).gemEnvironmentMapIntensity,
			(s) => delete (s.material as any).gemEnvironmentMap,
			(s) => delete (s.material as any).gemEnvironmentMapRotation,
			(s) => delete (s.material as any).gemClampColor,
			(s) => delete (s.material as any).gemTracing,
			(s) => delete (s.material as any).gemNormalMapResolution,
			(s) => delete (s.rendering as any).accumulationFrames,
			(s) => delete (s.rendering as any).accumulationFramesMobile,
			(s) => delete (s.rendering as any).accumulationMode,
			(s) => delete (s.rendering as any).ambientOcclusionWhileMoving,
			(s) => delete (s.rendering as any).softShadowsWhileMoving,
			(s) => delete (s.rendering as any).shadowFilter,
			(s) => delete (s.rendering as any).renderScaleWhileMoving,
			(s) => delete (s.rendering as any).renderScaleFilter,
			(s) => delete (s.rendering as any).renderScaleWhileMovingMin,
			(s) => delete (s.rendering as any).settleReflectionsOverFrames,
			(s) => delete (s.rendering as any).smoothLines,
			(s) => delete (s.rendering as any).maximumRenderingSize,
			(s) => delete (s.rendering as any).maximumRenderingSizeMobile,
			(s) =>
				delete (s.postprocessing.effects[0].properties as any)
					.excludeGems,
			(s) =>
				delete (s.postprocessing.effects[1].properties as any)
					.excludeGems,
			(s) =>
				delete (s.postprocessing.effects[2].properties as any)
					.backgroundBloom,
			(s) =>
				delete (s.postprocessing.effects[2].properties as any)
					.highlightsOnly,
		];
		missing.forEach((remove) => {
			const settings = createSettingsV7_2();
			remove(settings);
			expect(() => validate(settings, "7.2")).toThrow();
		});
	});

	it("validate - wrong types of new options fail", () => {
		const wrong: ((s: ISettingsV7_2) => void)[] = [
			(s) => ((s.postprocessing as any).hdr = "true"),
			(s) =>
				((s.postprocessing as any).antiAliasingOnAccumulation = "true"),
			(s) => ((s.postprocessing as any).temporalAntiAliasing = "true"),
			(s) =>
				((s.postprocessing as any).temporalAntiAliasingMobile = "true"),
			(s) => ((s.environment as any).mapPbrMode = "other"),
			(s) => ((s.environment as any).mapPbrMode = true),
			(s) => ((s.environment as any).mapOrientation = "other"),
			(s) => ((s.environment as any).mapAnalyticDfg = "true"),
			(s) => ((s.environment as any).mapFiltering = "other"),
			(s) => ((s.environment as any).mapFiltering = true),
			(s) => ((s.environment as any).mapSquaredRoughnessBend = "true"),
			(s) => ((s.material as any).physicalGemDispersion = "yes"),
			(s) => ((s.material as any).physicalGemFresnel = "yes"),
			(s) => ((s.material as any).gemExitRefraction = "snell"),
			(s) => ((s.material as any).gemExitRefraction = true),
			(s) => ((s.material as any).gemEnvironmentMapLookup = "reflected"),
			(s) => ((s.material as any).gemEnvironmentMapLookup = true),
			(s) => ((s.material as any).gemExitPointSearch = "closest"),
			(s) => ((s.material as any).gemExitPointSearch = true),
			(s) => ((s.material as any).gemDispersionMode = "reference"),
			(s) => ((s.material as any).gemDispersionMode = true),
			(s) => ((s.material as any).gemInternalLight = "reference"),
			(s) => ((s.material as any).gemInternalLight = false),
			(s) => ((s.material as any).gemLighting = 5),
			(s) => ((s.material as any).gemLighting = "yes"),
			(s) => ((s.material as any).gemSceneRefraction = "true"),
			(s) => ((s.material as any).gemSceneRefraction = 1),
			(s) => ((s.material as any).gemEnvironmentMapIntensity = "1"),
			(s) => ((s.material as any).gemEnvironmentMapIntensity = -1),
			(s) => ((s.material as any).gemEnvironmentMap = 1),
			(s) => ((s.material as any).gemEnvironmentMap = [1]),
			(s) => delete (s.material as any).gemEnvironmentMapRotation.w,
			(s) => ((s.material as any).gemEnvironmentMapRotation.x = "0"),
			(s) => ((s.material as any).gemClampColor = "false"),
			(s) => ((s.material as any).gemTracing = "foo"),
			(s) => ((s.material as any).gemNormalMapResolution = 300),
			(s) => ((s.material as any).gemNormalMapResolution = "512"),
			(s) => ((s.rendering as any).accumulationFrames = "16"),
			(s) => ((s.rendering as any).accumulationFrames = -1),
			(s) => ((s.rendering as any).accumulationFramesMobile = 2.5),
			(s) => ((s.rendering as any).accumulationMode = "canvas"),
			(s) => ((s.rendering as any).accumulationMode = true),
			(s) => ((s.rendering as any).ambientOcclusionWhileMoving = "false"),
			(s) => ((s.rendering as any).softShadowsWhileMoving = 0),
			(s) => ((s.rendering as any).shadowFilter = "soft"),
			(s) => ((s.rendering as any).shadowFilter = false),
			(s) => ((s.rendering as any).renderScaleWhileMoving = 0.1),
			(s) => ((s.rendering as any).renderScaleWhileMoving = 1.5),
			(s) => ((s.rendering as any).renderScaleWhileMoving = "0.5"),
			(s) => ((s.rendering as any).renderScaleFilter = "lanczos"),
			(s) => ((s.rendering as any).renderScaleWhileMovingMin = 0.1),
			(s) => ((s.rendering as any).renderScaleWhileMovingMin = 1.5),
			(s) => ((s.rendering as any).renderScaleWhileMovingMin = "0.5"),
			(s) => ((s.rendering as any).settleReflectionsOverFrames = "true"),
			(s) => ((s.rendering as any).smoothLines = "true"),
			(s) => ((s.rendering as any).maximumRenderingSize = 1920),
			(s) => ((s.rendering as any).maximumRenderingSize = {width: 1920}),
			(s) =>
				(s.rendering.maximumRenderingSize = {width: 0, height: 1080}),
			(s) =>
				(s.rendering.maximumRenderingSizeMobile = {
					width: 1280.5,
					height: 720,
				}),
			(s) =>
				((s.postprocessing.effects[0].properties as any).excludeGems =
					"yes"),
			(s) =>
				((s.postprocessing.effects[1].properties as any).excludeGems =
					1),
			(s) =>
				((s.postprocessing.effects[2].properties as any).mipmapBlur =
					"yes"),
			(s) =>
				((
					s.postprocessing.effects[2].properties as any
				).backgroundBloom = "no"),
			(s) =>
				((
					s.postprocessing.effects[2].properties as any
				).highlightsOnly = 0),
		];
		wrong.forEach((change) => {
			const settings = createSettingsV7_2();
			change(settings);
			expect(() => validate(settings, "7.2")).toThrow();
		});
	});

	it("convert 7.1 -> 7.2 writes the old look", () => {
		const settingsV7_1 = createSettingsV7_1();
		const before = JSON.stringify(settingsV7_1);

		const converted = <ISettingsV7_2>convert(settingsV7_1, "7.2");

		expect(converted.settings_version).toBe("7.2");
		expect(converted.postprocessing.hdr).toBe(false);
		expect(converted.postprocessing.antiAliasingOnAccumulation).toBe(true);
		expect(converted.postprocessing.temporalAntiAliasing).toBe(false);
		expect(converted.postprocessing.temporalAntiAliasingMobile).toBe(false);
		expect(converted.environment.mapPbrMode).toBe("legacy");
		expect(converted.environment.mapOrientation).toBe("legacy");
		expect(converted.environment.mapAnalyticDfg).toBe(false);
		expect(converted.environment.mapFiltering).toBe("ggx");
		expect(converted.environment.mapSquaredRoughnessBend).toBe(false);
		expect(converted.material.physicalGemDispersion).toBe(false);
		expect(converted.material.physicalGemFresnel).toBe(false);
		expect(converted.material.gemExitRefraction).toBe("legacy");
		expect(converted.material.gemEnvironmentMapLookup).toBe("metal");
		expect(converted.material.gemExitPointSearch).toBe("legacy");
		expect(converted.material.gemDispersionMode).toBe("path");
		expect(converted.material.gemInternalLight).toBe("legacy");
		expect(converted.material.gemLighting).toBe("all");
		expect(converted.material.gemSceneRefraction).toBe(false);
		expect(converted.material.gemEnvironmentMapIntensity).toBe(1);
		expect(converted.material.gemEnvironmentMap).toBeNull();
		expect(converted.material.gemEnvironmentMapRotation).toStrictEqual({
			x: 0,
			y: 0,
			z: 0,
			w: 1,
		});
		expect(converted.material.gemClampColor).toBe(true);
		expect(converted.material.gemTracing).toBe("sphere");
		expect(converted.material.gemNormalMapResolution).toBe(1024);
		expect(converted.rendering.accumulationFrames).toBe(0);
		expect(converted.rendering.accumulationFramesMobile).toBe(0);
		expect(converted.rendering.accumulationMode).toBe("display");
		expect(converted.rendering.ambientOcclusionWhileMoving).toBe(true);
		expect(converted.rendering.softShadowsWhileMoving).toBe(true);
		expect(converted.rendering.shadowFilter).toBe("smooth");
		expect(converted.rendering.renderScaleWhileMoving).toBe(1);
		expect(converted.rendering.renderScaleFilter).toBe("bilinear");
		expect(converted.rendering.renderScaleWhileMovingMin).toBe(1);
		expect(converted.rendering.settleReflectionsOverFrames).toBe(false);
		expect(converted.rendering.smoothLines).toBe(true);
		expect(converted.rendering.maximumRenderingSize).toStrictEqual({
			width: 1920,
			height: 1080,
		});
		expect(converted.rendering.maximumRenderingSizeMobile).toStrictEqual({
			width: 1280,
			height: 720,
		});
		expect(converted.postprocessing.effects).toStrictEqual([
			{
				type: "hbao",
				properties: {intensity: 2, radius: 0.5, excludeGems: false},
			},
			{type: "ssao", properties: {intensity: 1, excludeGems: false}},
			{
				type: "bloom",
				properties: {
					intensity: 1,
					mipmapBlur: true,
					backgroundBloom: true,
					highlightsOnly: false,
				},
			},
		]);
		expect(() => validate(converted, "7.2")).not.toThrow();
		// the input must not be changed
		expect(JSON.stringify(settingsV7_1)).toBe(before);
	});

	it("convert 7.1 -> 7.2 keeps values the 7.1 object already carries", () => {
		const settingsV7_1: any = createSettingsV7_1();
		settingsV7_1.postprocessing.hdr = true;
		settingsV7_1.postprocessing.antiAliasingOnAccumulation = false;
		settingsV7_1.postprocessing.temporalAntiAliasing = true;
		settingsV7_1.postprocessing.temporalAntiAliasingMobile = true;
		settingsV7_1.environment.mapPbrMode = "modern";
		settingsV7_1.environment.mapAnalyticDfg = true;
		settingsV7_1.environment.mapFiltering = "gaussian";
		settingsV7_1.environment.mapSquaredRoughnessBend = true;
		settingsV7_1.material.physicalGemDispersion = true;
		settingsV7_1.material.physicalGemFresnel = true;
		settingsV7_1.material.gemExitRefraction = "physical";
		settingsV7_1.material.gemEnvironmentMapLookup = "mirrored";
		settingsV7_1.material.gemExitPointSearch = "exact";
		settingsV7_1.material.gemDispersionMode = "exit";
		settingsV7_1.material.gemInternalLight = "lossy";
		settingsV7_1.material.gemLighting = "environment";
		settingsV7_1.material.gemSceneRefraction = true;
		settingsV7_1.material.gemEnvironmentMapIntensity = 1.5;
		settingsV7_1.material.gemEnvironmentMap = "studio";
		settingsV7_1.material.gemEnvironmentMapRotation = {
			x: 0,
			y: 1,
			z: 0,
			w: 0,
		};
		settingsV7_1.material.gemClampColor = false;
		settingsV7_1.material.gemTracing = "facets";
		settingsV7_1.material.gemNormalMapResolution = 512;
		settingsV7_1.rendering.accumulationFrames = 16;
		settingsV7_1.rendering.accumulationFramesMobile = 4;
		settingsV7_1.rendering.smoothLines = false;
		settingsV7_1.environment.mapOrientation = "threejs";
		settingsV7_1.rendering.maximumRenderingSizeMobile = {
			width: 960,
			height: 540,
		};
		settingsV7_1.rendering.ambientOcclusionWhileMoving = false;
		settingsV7_1.rendering.softShadowsWhileMoving = false;
		settingsV7_1.rendering.shadowFilter = "hard";
		settingsV7_1.rendering.renderScaleWhileMoving = 0.5;
		settingsV7_1.rendering.renderScaleFilter = "bicubic";
		settingsV7_1.rendering.renderScaleWhileMovingMin = 0.4;
		settingsV7_1.rendering.settleReflectionsOverFrames = true;
		settingsV7_1.rendering.accumulationMode = "hdr";
		settingsV7_1.rendering.maximumRenderingSize = {
			width: 3840,
			height: 2160,
		};
		settingsV7_1.postprocessing.effects = [
			{type: "hbao", properties: {intensity: 2, excludeGems: true}},
			{type: "ssao", properties: {intensity: 1, excludeGems: true}},
			{
				type: "bloom",
				properties: {
					intensity: 1,
					mipmapBlur: true,
					backgroundBloom: false,
					highlightsOnly: true,
				},
			},
		];
		const before = JSON.stringify(settingsV7_1);

		const converted = <ISettingsV7_2>convert(settingsV7_1, "7.2");

		expect(converted.postprocessing.hdr).toBe(true);
		expect(converted.postprocessing.antiAliasingOnAccumulation).toBe(false);
		expect(converted.postprocessing.temporalAntiAliasing).toBe(true);
		expect(converted.postprocessing.temporalAntiAliasingMobile).toBe(true);
		expect(converted.environment.mapPbrMode).toBe("modern");
		expect(converted.environment.mapOrientation).toBe("threejs");
		expect(converted.environment.mapAnalyticDfg).toBe(true);
		expect(converted.environment.mapFiltering).toBe("gaussian");
		expect(converted.environment.mapSquaredRoughnessBend).toBe(true);
		expect(converted.material.physicalGemDispersion).toBe(true);
		expect(converted.material.physicalGemFresnel).toBe(true);
		expect(converted.material.gemExitRefraction).toBe("physical");
		expect(converted.material.gemEnvironmentMapLookup).toBe("mirrored");
		expect(converted.material.gemExitPointSearch).toBe("exact");
		expect(converted.material.gemDispersionMode).toBe("exit");
		expect(converted.material.gemInternalLight).toBe("lossy");
		expect(converted.material.gemLighting).toBe("environment");
		expect(converted.material.gemSceneRefraction).toBe(true);
		expect(converted.material.gemEnvironmentMapIntensity).toBe(1.5);
		expect(converted.material.gemEnvironmentMap).toBe("studio");
		expect(converted.material.gemEnvironmentMapRotation).toStrictEqual({
			x: 0,
			y: 1,
			z: 0,
			w: 0,
		});
		expect(converted.material.gemClampColor).toBe(false);
		expect(converted.material.gemTracing).toBe("facets");
		expect(converted.material.gemNormalMapResolution).toBe(512);
		expect(converted.rendering.accumulationFrames).toBe(16);
		expect(converted.rendering.accumulationFramesMobile).toBe(4);
		expect(converted.rendering.smoothLines).toBe(false);
		expect(converted.rendering.accumulationMode).toBe("hdr");
		expect(converted.rendering.ambientOcclusionWhileMoving).toBe(false);
		expect(converted.rendering.softShadowsWhileMoving).toBe(false);
		expect(converted.rendering.shadowFilter).toBe("hard");
		expect(converted.rendering.renderScaleWhileMoving).toBe(0.5);
		expect(converted.rendering.renderScaleFilter).toBe("bicubic");
		expect(converted.rendering.renderScaleWhileMovingMin).toBe(0.4);
		expect(converted.rendering.settleReflectionsOverFrames).toBe(true);
		expect(converted.rendering.maximumRenderingSize).toStrictEqual({
			width: 3840,
			height: 2160,
		});
		expect(converted.rendering.maximumRenderingSizeMobile).toStrictEqual({
			width: 960,
			height: 540,
		});
		expect(converted.postprocessing.effects).toStrictEqual([
			{type: "hbao", properties: {intensity: 2, excludeGems: true}},
			{type: "ssao", properties: {intensity: 1, excludeGems: true}},
			{
				type: "bloom",
				properties: {
					intensity: 1,
					mipmapBlur: true,
					backgroundBloom: false,
					highlightsOnly: true,
				},
			},
		]);
		expect(() => validate(converted, "7.2")).not.toThrow();
		expect(JSON.stringify(settingsV7_1)).toBe(before);
	});

	it("convert 7.1 -> 7.2 leaves effects without properties alone", () => {
		const settingsV7_1 = createSettingsV7_1();
		settingsV7_1.postprocessing.effects = [
			{type: "bloom"},
			{type: "hbao"},
			{type: "ssao"},
			{type: "vignette", properties: {offset: 0.5}},
		];
		const before = JSON.stringify(settingsV7_1);

		const converted = <ISettingsV7_2>convert(settingsV7_1, "7.2");

		expect(converted.postprocessing.effects).toStrictEqual(
			settingsV7_1.postprocessing.effects,
		);
		expect(() => validate(converted, "7.2")).not.toThrow();
		expect(JSON.stringify(settingsV7_1)).toBe(before);
	});

	it("convert 7.2 -> 7.1 drops the new options", () => {
		const settingsV7_2 = createSettingsV7_2();
		settingsV7_2.rendering.smoothLines = false;
		const before = JSON.stringify(settingsV7_2);

		const converted = <ISettingsV7_1>convert(settingsV7_2, "7.1");

		expect(converted.settings_version).toBe("7.1");
		expect(converted.postprocessing.effects).toStrictEqual([
			{type: "hbao", properties: {intensity: 2, radius: 0.5}},
			{type: "ssao", properties: {intensity: 1}},
			{type: "bloom", properties: {intensity: 1, mipmapBlur: true}},
		]);
		expect(converted.postprocessing).not.toHaveProperty("hdr");
		expect(converted.postprocessing).not.toHaveProperty(
			"antiAliasingOnAccumulation",
		);
		expect(converted.postprocessing).not.toHaveProperty(
			"temporalAntiAliasing",
		);
		expect(converted.postprocessing).not.toHaveProperty(
			"temporalAntiAliasingMobile",
		);
		expect(converted.environment).not.toHaveProperty("mapPbrMode");
		expect(converted.environment).not.toHaveProperty("mapOrientation");
		expect(converted.environment).not.toHaveProperty("mapAnalyticDfg");
		expect(converted.environment).not.toHaveProperty("mapFiltering");
		expect(converted.environment).not.toHaveProperty(
			"mapSquaredRoughnessBend",
		);
		expect(converted.material).not.toHaveProperty("physicalGemDispersion");
		expect(converted.material).not.toHaveProperty("physicalGemFresnel");
		expect(converted.material).not.toHaveProperty("gemExitRefraction");
		expect(converted.material).not.toHaveProperty(
			"gemEnvironmentMapLookup",
		);
		expect(converted.material).not.toHaveProperty("gemExitPointSearch");
		expect(converted.material).not.toHaveProperty("gemDispersionMode");
		expect(converted.material).not.toHaveProperty("gemInternalLight");
		expect(converted.material).not.toHaveProperty("gemLighting");
		expect(converted.material).not.toHaveProperty("gemSceneRefraction");
		expect(converted.material).not.toHaveProperty(
			"gemEnvironmentMapIntensity",
		);
		expect(converted.material).not.toHaveProperty("gemEnvironmentMap");
		expect(converted.material).not.toHaveProperty(
			"gemEnvironmentMapRotation",
		);
		expect(converted.material).not.toHaveProperty("gemClampColor");
		expect(converted.material).not.toHaveProperty("gemTracing");
		expect(converted.material).not.toHaveProperty("gemNormalMapResolution");
		expect(converted.rendering).not.toHaveProperty("accumulationFrames");
		expect(converted.rendering).not.toHaveProperty(
			"accumulationFramesMobile",
		);
		expect(converted.rendering).not.toHaveProperty("accumulationMode");
		expect(converted.rendering).not.toHaveProperty(
			"ambientOcclusionWhileMoving",
		);
		expect(converted.rendering).not.toHaveProperty(
			"softShadowsWhileMoving",
		);
		expect(converted.rendering).not.toHaveProperty("shadowFilter");
		expect(converted.rendering).not.toHaveProperty(
			"renderScaleWhileMoving",
		);
		expect(converted.rendering).not.toHaveProperty("renderScaleFilter");
		expect(converted.rendering).not.toHaveProperty(
			"renderScaleWhileMovingMin",
		);
		expect(converted.rendering).not.toHaveProperty(
			"settleReflectionsOverFrames",
		);
		expect(converted.rendering).not.toHaveProperty("smoothLines");
		expect(converted.rendering).not.toHaveProperty("maximumRenderingSize");
		expect(converted.rendering).not.toHaveProperty(
			"maximumRenderingSizeMobile",
		);
		expect(() => validate(converted, "7.1")).not.toThrow();
		// the input must not be changed
		expect(JSON.stringify(settingsV7_2)).toBe(before);
		expect(settingsV7_2.postprocessing.effects[0].properties).toMatchObject(
			{mode: "shading", excludeGems: true},
		);
	});

	it("validate - SSR effect", () => {
		const settings = createSettingsV7_2();
		settings.postprocessing.effects.push(
			{type: "ssr"},
			{
				type: "ssr",
				properties: {
					intensity: 1,
					maxRoughness: 0.3,
					steps: 16,
					distance: 2,
					thickness: 0.1,
					enableOnMobile: false,
				},
			},
			{type: "ssr", properties: {compositing: "radiance"}},
			{type: "ssr", properties: {compositing: "specular"}},
			{type: "ssr", properties: {refineHits: false}},
			{type: "ssr", properties: {refineHits: true}},
			{type: "ssr", properties: {tracer: "view"}},
			{type: "ssr", properties: {tracer: "screen"}},
		);
		expect(() => validate(settings, "7.2")).not.toThrow();
	});

	it("validate - invalid SSR properties fail", () => {
		const invalid: unknown[] = [
			{steps: 0},
			{steps: 65},
			{steps: 1.5},
			{intensity: -1},
			{enableOnMobile: "yes"},
			{compositing: "environment"},
			{refineHits: "no"},
			{tracer: "world"},
			{unknownProperty: 1},
		];
		for (const properties of invalid) {
			const settings = createSettingsV7_2();
			settings.postprocessing.effects.push({
				type: "ssr",
				properties: properties as {steps?: number},
			});
			expect(() => validate(settings, "7.2")).toThrow();
		}
	});

	it("convert 7.2 -> 7.1 drops the SSR effect", () => {
		const settingsV7_2 = createSettingsV7_2();
		settingsV7_2.postprocessing.effects.splice(1, 0, {
			type: "ssr",
			properties: {intensity: 0.5},
		});

		const converted = <ISettingsV7_1>convert(settingsV7_2, "7.1");

		expect(converted.postprocessing.effects.map((e) => e.type)).toEqual([
			"hbao",
			"ssao",
			"bloom",
		]);
		expect(() => validate(converted, "7.1")).not.toThrow();
		expect(settingsV7_2.postprocessing.effects[1].type).toBe("ssr");
	});

	it("convert 7.2 -> 7.1 fills mipmapBlur of bloom", () => {
		const settingsV7_2 = createSettingsV7_2();
		settingsV7_2.postprocessing.effects = [
			{
				type: "bloom",
				properties: {
					intensity: 1,
					mipmapBlur: undefined,
					backgroundBloom: false,
					highlightsOnly: true,
				},
			},
		];
		const settingsV7_2Json = <ISettingsV7_2>(
			JSON.parse(JSON.stringify(settingsV7_2))
		);
		expect(() => validate(settingsV7_2Json, "7.2")).not.toThrow();

		const converted = <ISettingsV7_1>convert(settingsV7_2Json, "7.1");

		expect(converted.postprocessing.effects).toStrictEqual([
			{type: "bloom", properties: {intensity: 1, mipmapBlur: false}},
		]);
		expect(() => validate(converted, "7.1")).not.toThrow();
	});

	it("convert 7.0 -> 7.2 and back", () => {
		const settingsV7_0 = convert(DefaultsV5(), "7.0");
		const converted = <ISettingsV7_2>convert(settingsV7_0, "7.2");
		expect(converted.settings_version).toBe("7.2");
		expect(() => validate(converted, "7.2")).not.toThrow();
		const back = convert(converted, "7.0");
		expect(back.settings_version).toBe("7.0");
		expect(() => validate(back, "7.0")).not.toThrow();
	});

	const setNewOptions = (settings: ISettingsV7_2) => {
		settings.postprocessing.antiAliasingOnAccumulation = false;

		settings.postprocessing.temporalAntiAliasing = true;

		settings.postprocessing.temporalAntiAliasingMobile = true;

		settings.rendering.accumulationFrames = 32;

		settings.rendering.accumulationFramesMobile = 8;

		settings.rendering.accumulationMode = "hdr";

		settings.rendering.ambientOcclusionWhileMoving = false;

		settings.rendering.softShadowsWhileMoving = false;

		settings.rendering.shadowFilter = "hard";

		settings.rendering.renderScaleWhileMoving = 0.7;

		settings.rendering.renderScaleFilter = "sharp";

		settings.rendering.renderScaleWhileMovingMin = 0.5;

		settings.rendering.settleReflectionsOverFrames = true;

		settings.rendering.smoothLines = false;
	};

	const NEW_OPTION_KEYS = {
		postprocessing: [
			"antiAliasingOnAccumulation",

			"temporalAntiAliasing",

			"temporalAntiAliasingMobile",
		],

		rendering: [
			"accumulationFrames",

			"accumulationFramesMobile",

			"accumulationMode",

			"ambientOcclusionWhileMoving",

			"softShadowsWhileMoving",

			"shadowFilter",

			"renderScaleWhileMoving",

			"renderScaleFilter",

			"renderScaleWhileMovingMin",

			"settleReflectionsOverFrames",

			"smoothLines",
		],
	} as const;

	it("round trip 7.2 -> 7.1 -> 7.2 falls back to the old look for the dropped options", () => {
		const settings = createSettingsV7_2();

		setNewOptions(settings);

		const older = <ISettingsV7_1>convert(settings, "7.1");

		const back = <ISettingsV7_2>convert(older, "7.2");

		expect(() => validate(back, "7.2")).not.toThrow();

		expect(back.postprocessing.antiAliasingOnAccumulation).toBe(true);

		expect(back.postprocessing.temporalAntiAliasing).toBe(false);

		expect(back.postprocessing.temporalAntiAliasingMobile).toBe(false);

		expect(back.rendering.accumulationFrames).toBe(0);

		expect(back.rendering.accumulationFramesMobile).toBe(0);

		expect(back.rendering.accumulationMode).toBe("display");

		expect(back.rendering.ambientOcclusionWhileMoving).toBe(true);

		expect(back.rendering.softShadowsWhileMoving).toBe(true);

		expect(back.rendering.shadowFilter).toBe("smooth");

		expect(back.rendering.renderScaleWhileMoving).toBe(1);

		expect(back.rendering.renderScaleFilter).toBe("bilinear");

		expect(back.rendering.renderScaleWhileMovingMin).toBe(1);

		expect(back.rendering.settleReflectionsOverFrames).toBe(false);

		expect(back.rendering.smoothLines).toBe(true);
	});

	it("round trip 7.2 -> 7.1 -> 7.2 keeps the options the 7.1 object still carries", () => {
		const settings = createSettingsV7_2();

		setNewOptions(settings);

		const older: any = convert(settings, "7.1");

		for (const key of NEW_OPTION_KEYS.postprocessing)
			older.postprocessing[key] = settings.postprocessing[key];

		for (const key of NEW_OPTION_KEYS.rendering)
			older.rendering[key] = settings.rendering[key];

		const back = <ISettingsV7_2>convert(older, "7.2");

		expect(() => validate(back, "7.2")).not.toThrow();

		for (const key of NEW_OPTION_KEYS.postprocessing)
			expect([key, back.postprocessing[key]]).toEqual([
				key,

				settings.postprocessing[key],
			]);

		for (const key of NEW_OPTION_KEYS.rendering)
			expect([key, back.rendering[key]]).toEqual([
				key,

				settings.rendering[key],
			]);
	});

	it("converting a 7.2 object to 7.2 returns it unchanged", () => {
		const settings = createSettingsV7_2();
		settings.postprocessing.hdr = true;
		settings.postprocessing.antiAliasingOnAccumulation = false;
		settings.postprocessing.temporalAntiAliasing = true;
		settings.postprocessing.temporalAntiAliasingMobile = true;
		settings.rendering.toneMapping = "AgX";
		settings.environment.mapPbrMode = "modern";
		settings.environment.mapOrientation = "threejs";
		settings.environment.mapAnalyticDfg = true;
		settings.environment.mapFiltering = "gaussian";
		settings.environment.mapSquaredRoughnessBend = true;
		settings.rendering.accumulationFrames = 16;
		settings.rendering.accumulationFramesMobile = 8;
		settings.rendering.accumulationMode = "hdr";
		settings.rendering.ambientOcclusionWhileMoving = false;
		settings.rendering.softShadowsWhileMoving = false;
		settings.rendering.shadowFilter = "hard";
		settings.rendering.renderScaleWhileMoving = 0.7;
		settings.rendering.renderScaleFilter = "bicubic";
		settings.rendering.renderScaleWhileMovingMin = 0.4;
		settings.rendering.settleReflectionsOverFrames = true;
		settings.rendering.smoothLines = false;
		settings.rendering.maximumRenderingSize = {width: 2560, height: 1440};
		settings.rendering.maximumRenderingSizeMobile = {
			width: 960,
			height: 540,
		};
		const roundTripped = <ISettingsV7_2>(
			JSON.parse(JSON.stringify(settings))
		);

		const converted = <ISettingsV7_2>convert(roundTripped, "7.2");

		expect(() => validate(converted, "7.2")).not.toThrow();
		expect(converted).toStrictEqual(roundTripped);
		expect(converted.postprocessing.hdr).toBe(true);
		expect(converted.postprocessing.antiAliasingOnAccumulation).toBe(false);
		expect(converted.postprocessing.temporalAntiAliasing).toBe(true);
		expect(converted.postprocessing.temporalAntiAliasingMobile).toBe(true);
		expect(converted.rendering.toneMapping).toBe("AgX");
		expect(converted.environment.mapPbrMode).toBe("modern");
		expect(converted.environment.mapOrientation).toBe("threejs");
		expect(converted.environment.mapAnalyticDfg).toBe(true);
		expect(converted.environment.mapFiltering).toBe("gaussian");
		expect(converted.environment.mapSquaredRoughnessBend).toBe(true);
		expect(converted.rendering.accumulationFrames).toBe(16);
		expect(converted.rendering.accumulationFramesMobile).toBe(8);
		expect(converted.rendering.ambientOcclusionWhileMoving).toBe(false);
		expect(converted.rendering.softShadowsWhileMoving).toBe(false);
		expect(converted.rendering.shadowFilter).toBe("hard");
		expect(converted.rendering.renderScaleWhileMoving).toBe(0.7);
		expect(converted.rendering.renderScaleFilter).toBe("bicubic");
		expect(converted.rendering.renderScaleWhileMovingMin).toBe(0.4);
		expect(converted.rendering.settleReflectionsOverFrames).toBe(true);
		expect(converted.rendering.smoothLines).toBe(false);
		const sharp = <ISettingsV7_2>JSON.parse(
			JSON.stringify({
				...roundTripped,
				rendering: {
					...roundTripped.rendering,
					renderScaleFilter: "sharp",
				},
			}),
		);
		const convertedSharp = <ISettingsV7_2>convert(sharp, "7.2");
		expect(() => validate(convertedSharp, "7.2")).not.toThrow();
		expect(convertedSharp.rendering.renderScaleFilter).toBe("sharp");
		expect(converted.rendering.maximumRenderingSize).toStrictEqual({
			width: 2560,
			height: 1440,
		});
		expect(converted.rendering.maximumRenderingSizeMobile).toStrictEqual({
			width: 960,
			height: 540,
		});
		expect(converted.postprocessing.effects[0].properties).toMatchObject({
			mode: "shading",
			excludeGems: true,
		});
		expect(converted.postprocessing.effects[2].properties).toMatchObject({
			backgroundBloom: false,
			highlightsOnly: true,
		});
	});
});
