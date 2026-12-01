import {vec2} from "gl-matrix";
import {type Color} from "../../types";

export enum POST_PROCESSING_EFFECT_TYPE {
	BLOOM = "bloom",
	CHROMATIC_ABERRATION = "chromatic_aberration",
	DEPTH_OF_FIELD = "depth_of_field",
	DOT_SCREEN = "dot_screen",
	GOD_RAYS = "god_rays",
	GRID = "grid",
	HBAO = "hbao",
	HUE_SATURATION = "hue_saturation",
	NOISE = "noise",
	OUTLINE = "outline",
	PIXELATION = "pixelation",
	SSAO = "ssao",
	SSR = "ssr",
	SCANLINE = "scanline",
	SELECTIVE_BLOOM = "selective_bloom",
	SEPIA = "sepia",
	TILT_SHIFT = "tilt_shift",
	VIGNETTE = "vignette",
}

export enum ANTI_ALIASING_TECHNIQUE {
	FXAA = "fxaa",
	NONE = "none",
	SMAA = "smaa",
	SSAA = "ssaa",
}

export interface IPostProcessingEffectDefinition {
	// #region Properties (1)

	/** The type of this effect. */
	type: POST_PROCESSING_EFFECT_TYPE;
	/** The token of the effect, is only returned by the viewer, but ignored as an input. */
	token?: string;
	properties?: any;

	// #endregion Properties (1)
}

export interface IBloomEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (11)

	properties?: {
		/** Whether the background (pixels where no geometry was drawn) contributes to the bloom. Set to false to keep a bright clear color or background from blooming. (default: true) */
		backgroundBloom?: boolean;
		/**
		 * How the light above the threshold is found and blurred. (default: "mipmap")
		 * - "mipmap": the luminance of each pixel is thresholded and blurred as `mipmapBlur` or the kernel blur say.
		 * - "dualFilter": the brightest channel of a slightly blurred frame (each channel clamped at 16) is thresholded, with a soft knee of `luminanceSmoothing` times `luminanceThreshold` on each side; the blur adds weighted levels at full, 1/4, 1/8 and 1/16 resolution, so at the same `intensity` it adds about 2.4 times the light let through and the glow is wider and softer. `highlightLimit`, `mipmapBlur` and `kernelSize` have no effect. Meant for `IPostProcessingApi.hdr`.
		 */
		filter?: "mipmap" | "dualFilter";
		/** Bloom only the light above `luminanceThreshold` (soft knee of width `luminanceSmoothing`, per-pixel cap, tighter mipmap blur), so only highlights glow and bright surfaces keep their colour. Recommended together with `IPostProcessingApi.hdr`. When enabled, unset `luminanceThreshold`, `luminanceSmoothing` and `mipmapBlur` default to 1, 0.25 and true. With 8-bit buffers the threshold is capped at 0.8. (default: false) */
		highlightsOnly?: boolean;
		/** Only with `highlightsOnly` and `IPostProcessingApi.hdr`: the most bloom light a single pixel can add, in multiples of white. Lower it (e.g. 1) when very bright gems leave a glow on the metal around them. (default: 8) */
		highlightLimit?: number;
		/** The blend function of this effect. (default: BlendFunction.ADD) */
		blendFunction?: number;
		/** The bloom intensity. (default: 1.0) */
		intensity?: number;
		/** The blur kernel size. (default: KernelSize.LARGE) */
		kernelSize?: number;
		/** Controls the smoothness of the luminance threshold. Range is [0, 1]. (default: 0.025) */
		luminanceSmoothing?: number;
		/** The luminance threshold. Raise this value to mask out darker elements in the scene. Range is [0, 1] with 8-bit buffers; with `IPostProcessingApi.hdr` enabled it may exceed 1, so only highlights brighter than white bloom. (default: 0.9) */
		luminanceThreshold?: number;
		/** Enables or disables mipmap blur. (default: false) */
		mipmapBlur?: boolean;
	};
	type: POST_PROCESSING_EFFECT_TYPE.BLOOM;

	// #endregion Properties (10)
}

export interface IChromaticAberrationEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (5)

	properties?: {
		/** The blend function of this effect. (default: BlendFunction.NORMAL) */
		blendFunction?: number;
		/** The modulation offset. Only applies if `radialModulation` is enabled. (default: 0.15) */
		modulationOffset?: number;
		/** The color offset. (default: [0.001, 0.0005]) */
		offset?: vec2 | {x: number; y: number};
		/** Whether the effect should be modulated with a radial gradient. (default: false) */
		radialModulation?: boolean;
	};
	type: POST_PROCESSING_EFFECT_TYPE.CHROMATIC_ABERRATION;

	// #endregion Properties (5)
}

export interface IDepthOfFieldEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (9)

	properties?: {
		/** The blend function of this effect. (default: BlendFunction.NORMAL) */
		blendFunction?: number;
		/** The scale of the bokeh blur. (default: 5.0) */
		bokehScale?: number;
		/** The normalized focus distance. Range is [0.0, 1.0]. (default: 0.0) */
		focusDistance?: number;
		/** The focus range. Range is [0.0, 1.0]. (default: 0.01) */
		focusRange?: number;
	};
	type: POST_PROCESSING_EFFECT_TYPE.DEPTH_OF_FIELD;

	// #endregion Properties (9)
}

export interface IDotScreenEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (4)

	properties?: {
		/** The angle of the dot pattern. (default: 1.57) */
		angle?: number;
		/** The blend function of this effect. (default: BlendFunction.NORMAL) */
		blendFunction?: number;
		/** The scale of the dot pattern. (default: 1.0) */
		scale?: number;
	};
	type: POST_PROCESSING_EFFECT_TYPE.DOT_SCREEN;

	// #endregion Properties (4)
}

export interface IGodRaysEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (13)

	properties?: {
		/** The blend function of this effect. (default: BlendFunction.SCREEN) */
		blendFunction?: number;
		/** Whether the god rays should be blurred to reduce artifacts. (default: true) */
		blur?: boolean;
		/** An upper bound for the saturation of the overall effect. (default: 1.0) */
		clampMax?: number;
		/** An illumination decay factor. (default: 0.9) */
		decay?: number;
		/** The density of the light rays. (default: 0.96) */
		density?: number;
		/** A constant attenuation coefficient. (default: 0.6) */
		exposure?: number;
		/** The blur kernel size. Has no effect if blur is disabled. (default: KernelSize.SMALL) */
		kernelSize?: number;
		/** A light ray weight factor. (default: 0.4) */
		weight?: number;
	};
	type: POST_PROCESSING_EFFECT_TYPE.GOD_RAYS;

	// #endregion Properties (13)
}

export interface IGridEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (4)

	properties?: {
		/** The blend function of this effect. (default: BlendFunction.MULTIPLY) */
		blendFunction?: number;
		/** The scale of the grid pattern. (default: 1.0) */
		scale?: number;
	};
	type: POST_PROCESSING_EFFECT_TYPE.GRID;

	// #endregion Properties (4)
}

export interface IHBAOEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (15)

	properties?: {
		/** The resolution scale of the ambient occlusion. (default: 1) */
		resolutionScale?: number;
		/** The samples that are taken per pixel to compute the ambient occlusion. (default: 16) */
		spp?: number;
		/** Controls the radius/size of the ambient occlusion in world units. (default: 1) */
		distance?: number;
		/** Controls how fast the ambient occlusion fades away with distance in world units. (default: 1) */
		distanceIntensity?: number;
		/** A purely artistic control for the intensity of the AO - runs the ao through the function pow(ao, intensity), which has the effect of darkening areas with more ambient occlusion. (default: 2.5) */
		intensity?: number;
		/** The color of the ambient occlusion. (default: black) */
		color?: Color;
		/** The bias that is used for the effect in world units. (default: 10) */
		bias?: number;
		/** The thickness if the ambient occlusion effect. (default: 0.5) */
		thickness?: number;

		/** The number of iterations of the denoising pass. (default: 1) */
		iterations?: number;
		/** The radius of the poisson disk. (default: 12) */
		radius?: number;
		/** The rings of the poisson disk. (default: 11) */
		rings?: number;
		/** Allows to adjust the influence of the luma difference in the denoising pass. (default: 10) */
		lumaPhi?: number;
		/** How the ambient occlusion is applied. "composite" darkens the final image, "shading" darkens only indirect (ambient and environment) light inside material shading, so highlights keep their brightness. Gems are never darkened in the "shading" mode. (default: "composite") */
		mode?: "composite" | "shading";
		/** How the ambient occlusion darkens the environment reflections in the "shading" mode. "physical" uses the specular occlusion of three.js, which leaves polished metal seen head-on almost untouched and darkens it strongly at grazing angles. "uniform" darkens the reflections by the ambient occlusion itself, like the ambient light. (default: "physical") */
		specularOcclusion?: "physical" | "uniform";
		/** Whether gems are left out of the ambient occlusion in the composite mode. (default: false) */
		excludeGems?: boolean;
		/** Allows to adjust the influence of the depth difference in the denoising pass. (default: 2) */
		depthPhi?: number;
		/** Allows to adjust the influence of the normal difference in the denoising pass. (default: 3.25) */
		normalPhi?: number;
		/** The samples that are used in the poisson disk. (default: 16) */
		samples?: number;
	};

	type: POST_PROCESSING_EFFECT_TYPE.HBAO;

	// #endregion Properties (15)
}

export interface IHueSaturationEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (4)

	properties?: {
		/** The blend function of this effect. (default: BlendFunction.NORMAL) */
		blendFunction?: number;
		/** The hue in radians. (default: 0.0) */
		hue?: number;
		/** The saturation factor, ranging from -1 to 1, where 0 means no change. (default: 0.0) */
		saturation?: number;
	};
	type: POST_PROCESSING_EFFECT_TYPE.HUE_SATURATION;

	// #endregion Properties (4)
}

export interface INoiseEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (3)

	properties?: {
		/** The blend function of this effect. (default: BlendFunction.SCREEN) */
		blendFunction?: number;
		/** Whether the noise should be multiplied with the input colors prior to blending. (default: false) */
		premultiply?: boolean;
	};
	type: POST_PROCESSING_EFFECT_TYPE.NOISE;

	// #endregion Properties (3)
}

export interface IOutlineEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (16)

	properties?: {
		/** The blend function of this effect. (default: BlendFunction.SCREEN) */
		blendFunction?: number;
		/** Whether the outline should be blurred. (default: false) */
		blur?: boolean;
		/** The edge strength. (default: 1.0) */
		edgeStrength?: number;
		/** The color of hidden edges. (default: #22090a) */
		hiddenEdgeColor?: Color;
		/** The blur kernel size. (default: KernelSize.VERY_SMALL) */
		kernelSize?: number;
		/** The number of samples used for multisample antialiasing. Requires WebGL 2. (default: 0) */
		multisampling?: number;
		/** The pulse speed. A value of zero disables the pulse effect. (default: 0.0) */
		pulseSpeed?: number;
		/** The resolution that is used for the effect. (default: 480) */
		resolution?: number;
		/** The resolution scale for the outline render targets.
		 *  A value of 1 renders at full canvas resolution (× devicePixelRatio),
		 *  0.5 at half resolution. Higher values reduce stair-stepping artifacts
		 *  at the cost of GPU memory. (default: 1) */
		resolutionScale?: number;
		/** Whether each selected node should be outlined separately instead of as a unified group.
		 *  Prevents depth artifacts when objects are layered (e.g. one in front, one behind).
		 *  Has a per-node performance cost. (default: false) */
		separateObjects?: boolean;
		/** The color of visible edges. (default: #ffffff) */
		visibleEdgeColor?: Color;
		/** Whether occluded parts of selected objects should be visible. (default: true) */
		xRay?: boolean;
	};

	type: POST_PROCESSING_EFFECT_TYPE.OUTLINE;
	// #endregion Properties (16)
}

export interface IPixelationEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (2)

	properties?: {
		/** The pixel granularity. (default: 30.0) */
		granularity?: number;
	};
	type: POST_PROCESSING_EFFECT_TYPE.PIXELATION;

	// #endregion Properties (2)
}

export interface ISSAOEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (15)

	properties?: {
		/** The resolution scale of the ambient occlusion. (default: 0.5) */
		resolutionScale?: number;
		/** The samples that are taken per pixel to compute the ambient occlusion. (default: 16) */
		spp?: number;
		/** Controls the radius/size of the ambient occlusion in world units. (default: 1) */
		distance?: number;
		/** Controls how fast the ambient occlusion fades away with distance in world units. (default: 1) */
		distanceIntensity?: number;
		/** A purely artistic control for the intensity of the AO - runs the ao through the function pow(ao, intensity), which has the effect of darkening areas with more ambient occlusion. (default: 2.5) */
		intensity?: number;
		/** The color of the ambient occlusion. (default: black) */
		color?: Color;

		/** The number of iterations of the denoising pass. (default: 1) */
		iterations?: number;
		/** The radius of the poisson disk. (default: 12) */
		radius?: number;
		/** The rings of the poisson disk. (default: 11) */
		rings?: number;
		/** Allows to adjust the influence of the luma difference in the denoising pass. (default: 10) */
		lumaPhi?: number;
		/** How the ambient occlusion is applied. "composite" darkens the final image, "shading" darkens only indirect (ambient and environment) light inside material shading, so highlights keep their brightness. Gems are never darkened in the "shading" mode. (default: "composite") */
		mode?: "composite" | "shading";
		/** How the ambient occlusion darkens the environment reflections in the "shading" mode. "physical" uses the specular occlusion of three.js, which leaves polished metal seen head-on almost untouched and darkens it strongly at grazing angles. "uniform" darkens the reflections by the ambient occlusion itself, like the ambient light. (default: "physical") */
		specularOcclusion?: "physical" | "uniform";
		/** The AO algorithm. "hemisphere" (default) samples a hemisphere in world space. "sao" is Scalable Ambient Obscurance (11 samples on a screen-space spiral, with the shading normals), the algorithm of three.js's SAOShader; `distance` scales its radius relative to the scene size; 1 is the radius of the WebGi reference for the same scene (the samples reach about 2 % of the scene's bounding-box diagonal). (default: "hemisphere") */
		algorithm?: "hemisphere" | "sao";
		/** Whether gems are left out of the ambient occlusion in the composite mode. (default: false) */
		excludeGems?: boolean;
		/** Allows to adjust the influence of the depth difference in the denoising pass. (default: 2) */
		depthPhi?: number;
		/** Allows to adjust the influence of the normal difference in the denoising pass. (default: 3.25) */
		normalPhi?: number;
		/** The samples that are used in the poisson disk. (default: 16) */
		samples?: number;
	};

	type: POST_PROCESSING_EFFECT_TYPE.SSAO;

	// #endregion Properties (15)
}

export interface ISSREffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (6)

	properties?: {
		/** How much the reflected geometry replaces the environment reflection, from 0 to 1. (default: 1) */
		intensity?: number;
		/** Materials with a roughness up to this value receive reflections; they fade out from half of it. Only opaque metallic materials receive reflections, gems never do. (default: 0.3) */
		maxRoughness?: number;
		/** The number of ray march steps per pixel, at most 64. (default: 16) */
		steps?: number;
		/** The longest reflected ray, relative to the scene size like the distance of the ambient occlusion. (default: 2) */
		distance?: number;
		/** How thick a surface is assumed behind its depth, relative to the scene size like the distance. (default: 0.2) */
		thickness?: number;
		/**
		 * How a reflection is combined with the material. (default: "radiance")
		 * - "radiance": the reflected color replaces the environment reflection before the material's reflectance is applied; the reflection fades with the hit distance, at the screen edges and from half of `maxRoughness`.
		 * - "specular": the reflected color times the material's reflectance, at most white, replaces the whole indirect specular light. Every hit counts fully, surfaces that face the camera get no reflection, the reflections fade towards the screen edges, and `maxRoughness` applies to the material's roughness without the curvature of the surface. Used by the `jewelry` preset.
		 */
		compositing?: "radiance" | "specular";
		/**
		 * Whether a hit is refined to the exact point where the reflected ray meets the surface. (default: true)
		 * Without it, the reflected color is taken at the first ray march step behind the surface, a little further along the ray. In narrow gaps and grooves the exact point mostly lies on the nearby dark walls; without the refinement the reflections there come out lighter and closer to the reference renderer's accumulated image. Used by the `jewelry` preset (false).
		 */
		refineHits?: boolean;
		/**
		 * How the reflected ray is searched for a hit. (default: "view")
		 * - "view": the ray is sampled in even steps in space, up to `distance`; a sample is a hit when it lies behind a surface by less than `thickness`.
		 * - "screen": the ray is sampled in even steps on the screen, so a long ray does not skip geometry close to the camera and does not waste samples far away. `distance` is the length of the ray and `thickness` how far behind a surface a sample still counts as a hit; both want larger values than with "view" (the `jewelry` preset uses 5 and 0.625). The hit is placed between the last sample in front of the surface and the first one behind it; `refineHits` is not used. Close-ups show more and wider reflections of nearby geometry. Used by the `jewelry` preset.
		 */
		tracer?: "view" | "screen";
		/** Whether the reflections are rendered on mobile devices. (default: false) */
		enableOnMobile?: boolean;
	};

	type: POST_PROCESSING_EFFECT_TYPE.SSR;

	// #endregion Properties (7)
}

export interface IScanlineEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (3)

	properties?: {
		/** The blend function of this effect. (default: BlendFunction.OVERLAY) */
		blendFunction?: number;
		/** The scanline density. (default: 1.25) */
		density?: number;
	};
	type: POST_PROCESSING_EFFECT_TYPE.SCANLINE;

	// #endregion Properties (3)
}

export interface ISelectiveBloomEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (10)

	properties?: {
		/** The blend function of this effect. (default: BlendFunction.ADD) */
		blendFunction?: number;
		/** The bloom intensity. (default: 1.0) */
		intensity?: number;
		/** The blur kernel size. (default: KernelSize.LARGE) */
		kernelSize?: number;
		/** Controls the smoothness of the luminance threshold. Range is [0, 1]. (default: 0.025) */
		luminanceSmoothing?: number;
		/** The luminance threshold. Raise this value to mask out darker elements in the scene. Range is [0, 1] with 8-bit buffers; with `IPostProcessingApi.hdr` enabled it may exceed 1, so only highlights brighter than white bloom. (default: 0.9) */
		luminanceThreshold?: number;
		/** Enables or disables mipmap blur. (default: false) */
		mipmapBlur?: boolean;
		/** Enables or disables if the background is evaluated for the bloom calculation. (default: true) */
		ignoreBackground?: boolean;
	};
	type: POST_PROCESSING_EFFECT_TYPE.SELECTIVE_BLOOM;

	// #endregion Properties (10)
}

export interface ISepiaEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (3)

	properties?: {
		/** The blend function of this effect. (default: BlendFunction.NORMAL) */
		blendFunction?: number;
	};
	type: POST_PROCESSING_EFFECT_TYPE.SEPIA;

	// #endregion Properties (3)
}

export interface ITiltShiftEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (10)

	properties?: {
		/** The blend function of this effect. (default: BlendFunction.NORMAL) */
		blendFunction?: number;
		/** The softness of the focus area edges. (default: 0.3) */
		feather?: number;
		/** The relative size of the focus area. (default: 0.4) */
		focusArea?: number;
		/** The blur kernel size. (default: KernelSize.MEDIUM) */
		kernelSize?: number;
		/** The relative offset of the focus area. (default: 0.0) */
		offset?: number;
		/** The rotation of the focus area in radians. (default: 0.0) */
		rotation?: number;
	};
	type: POST_PROCESSING_EFFECT_TYPE.TILT_SHIFT;

	// #endregion Properties (10)
}

export interface IVignetteEffectDefinition extends IPostProcessingEffectDefinition {
	// #region Properties (5)

	properties?: {
		/** The blend function of this effect. (default: BlendFunction.NORMAL) */
		blendFunction?: number;
		/** The Vignette darkness. (default: 0.5) */
		darkness?: number;
		/** The Vignette offset. (default: 0.5) */
		offset?: number;
		/** The Vignette technique. (default: VignetteTechnique.DEFAULT) */
		technique?: number;
	};
	type: POST_PROCESSING_EFFECT_TYPE.VIGNETTE;

	// #endregion Properties (5)
}

export type IPostProcessingEffectsArray = (
	| IBloomEffectDefinition
	| IChromaticAberrationEffectDefinition
	| IDepthOfFieldEffectDefinition
	| IDotScreenEffectDefinition
	| IGridEffectDefinition
	| IHBAOEffectDefinition
	| IHueSaturationEffectDefinition
	| INoiseEffectDefinition
	| IPixelationEffectDefinition
	| ISSAOEffectDefinition
	| ISSREffectDefinition
	| IScanlineEffectDefinition
	| ISepiaEffectDefinition
	| ITiltShiftEffectDefinition
	| IVignetteEffectDefinition
)[];
