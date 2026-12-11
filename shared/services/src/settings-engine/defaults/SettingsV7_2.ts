import {ISettings} from "@shapediver/viewer.settings";

// TODO: drop this file once the @shapediver/viewer.settings pin includes settings 7.2,
// then type the default settings as ISettings directly.

// The 7.1 effect type is not a union discriminated by `type`, so the effects
// that the default settings use are typed here.
type IBloomEffect = {
	type: "bloom";
	properties: {
		intensity?: number;
		luminanceThreshold?: number;
		luminanceSmoothing?: number;
		mipmapBlur?: boolean;
		backgroundBloom: boolean;
		highlightsOnly: boolean;
		highlightLimit?: number;
		filter?: "mipmap" | "dualFilter";
	};
};

type IAmbientOcclusionEffect = {
	type: "hbao" | "ssao";
	properties: {
		[key: string]: number | string | boolean | undefined;
		mode?: "composite" | "shading";
		specularOcclusion?: "physical" | "uniform";
		// only the SSAO uses it
		algorithm?: "hemisphere" | "sao";
		excludeGems: boolean;
	};
};

type IScreenSpaceReflectionEffect = {
	type: "ssr";
	properties: {
		intensity?: number;
		maxRoughness?: number;
		steps?: number;
		distance?: number;
		thickness?: number;
		compositing?: "radiance" | "specular";
		refineHits?: boolean;
		tracer?: "view" | "screen";
		enableOnMobile?: boolean;
	};
};

/**
 * The default settings in settings version 7.2.
 * The pinned settings package ends at 7.1, so the 7.2 fields are added here.
 */
export type ISettingsV7_2 = Omit<
	ISettings,
	| "settings_version"
	| "environment"
	| "postprocessing"
	| "material"
	| "rendering"
> & {
	settings_version: "7.2";
	rendering: ISettings["rendering"] & {
		// not set = no frame accumulation
		accumulationFrames?: number;
		accumulationFramesMobile?: number;
		// not set = "display", the frames are averaged on the canvas
		accumulationMode?: "display" | "hdr";
		// not set = true, the effects are drawn while the camera moves
		ambientOcclusionWhileMoving?: boolean;
		softShadowsWhileMoving?: boolean;
		// not set = 1, the frames are drawn at full size while the camera moves
		renderScaleWhileMoving?: number;
		// not set = "bilinear"
		renderScaleFilter?: "bilinear" | "bicubic" | "sharp";
		// not set = 1, the scale stays at renderScaleWhileMoving
		renderScaleWhileMovingMin?: number;
		// not set = false, the first still frame is drawn six times in one frame
		settleReflectionsOverFrames?: boolean;
		// not set = true, lines are smooth screen-space lines
		smoothLines?: boolean;
		// not set = "smooth", the shadow edge is smoothed
		shadowFilter?: "smooth" | "hard";
		// Without the two values a viewport keeps its maximum rendering size.
		maximumRenderingSize?: {width: number; height: number};
		maximumRenderingSizeMobile?: {width: number; height: number};
	};
	environment: ISettings["environment"] & {
		mapPbrMode: "legacy" | "modern";
		mapOrientation: "legacy" | "threejs";
		mapAnalyticDfg: boolean;
		mapFiltering: "ggx" | "gaussian";
		mapSquaredRoughnessBend: boolean;
	};
	postprocessing: Omit<ISettings["postprocessing"], "effects"> & {
		effects: (
			| IBloomEffect
			| IAmbientOcclusionEffect
			| IScreenSpaceReflectionEffect
		)[];
		hdr: boolean;
		// not set = true, the SMAA/FXAA pass also runs on the accumulated still image
		antiAliasingOnAccumulation?: boolean;
		// not set = false, moving frames are not blended with the previous frame
		temporalAntiAliasing?: boolean;
		temporalAntiAliasingMobile?: boolean;
	};
	material: ISettings["material"] & {
		physicalGemDispersion: boolean;
		physicalGemFresnel: boolean;
		gemExitRefraction: "legacy" | "physical";
		gemEnvironmentMapLookup: "metal" | "mirrored";
		gemExitPointSearch: "legacy" | "reference" | "exact";
		gemDispersionMode: "path" | "exit";
		gemInternalLight: "legacy" | "lossy";
		gemLighting: "all" | "firstSurface" | "environment";
		gemSceneRefraction: boolean;
		gemEnvironmentMapIntensity: number;
		gemEnvironmentMap: string | string[] | null;
		gemEnvironmentMapRotation: {x: number; y: number; z: number; w: number};
		gemClampColor: boolean;
		gemTracing: "sphere" | "facets";
		gemNormalMapResolution: 256 | 512 | 1024;
	};
};

/**
 * The 7.2 values of the new look (epic SS-10469) that every default settings object uses.
 * `hdr` and the effect properties are set per default settings object.
 * Settings converted from before 7.2 get the old look instead.
 */
export const NEW_LOOK_V7_2 = {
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
			maximumRenderingSizeMobile: {width: 1280, height: 720},
		};
	},
} as const;

/**
 * Returns the 7.2 default settings typed for the pinned settings package (7.1).
 */
export const toSettings = (s: ISettingsV7_2): ISettings =>
	s as unknown as ISettings;
