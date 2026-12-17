/**
 * The 8.0 values of the new look (epic SS-10469) that every default settings object uses.
 * `hdr` and the effect properties are set per default settings object.
 * Settings converted from before 8.0 get the old look instead.
 */
export const NEW_LOOK_V8_0 = {
	environment: {
		mapPbrMode: "modern",
		mapOrientation: "threejs",
		mapAnalyticDfg: false,
		mapFiltering: "ggx",
		mapSquaredRoughnessBend: false,
	},
	material: {
		physicalGemDispersion: true,
		physicalGemFresnel: true,
		// SS-10704: "physical" is an option; the default and the presets keep today's look
		gemExitRefraction: "legacy",
		// SS-10718: "mirrored" is an option; the default keeps today's look
		gemEnvironmentMapLookup: "metal",
		// SS-10719: "reference" and "exact" are options; the default keeps today's look
		gemExitPointSearch: "legacy",
		// SS-10720: "exit" is an option; the default keeps today's look
		gemDispersionMode: "path",
		// SS-10705: "lossy" is an option; the default keeps today's look, the jewelry preset uses "lossy"
		gemInternalLight: "legacy",
		gemLighting: "environment",
		// SS-10512: true is an option; the default keeps today's look
		gemSceneRefraction: false,
		gemEnvironmentMapIntensity: 1.2,
		gemEnvironmentMap: null,
		gemEnvironmentMapRotation: {x: 0, y: 0, z: 0, w: 1},
		gemClampColor: false,
		gemTracing: "facets",
		gemNormalMapResolution: 512,
	},
	// SS-10506: sharper on HiDPI desktops. At 3840x2160 a close-up of the
	// ring example took 125 ms per frame on a mid-range GPU, at 2560x1440 54 ms.
	// A getter, so that every default settings object gets its own size objects.
	get rendering() {
		return {
			maximumRenderingSize: {width: 2560, height: 1440},
			maximumRenderingSizeMobile: {width: 1920, height: 1080},
		};
	},
} as const;
