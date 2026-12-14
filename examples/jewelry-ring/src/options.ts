import * as SDV from "@shapediver/viewer";

/**
 * The rendering options of the jewelry ring example and its four presets.
 *
 * Every control has an id, which is also its URL parameter
 * (`?gemTracing=facets`), and the value of the old look: the engine default
 * that models showed before the jewelry rendering options existed.
 */
export type Value = string | number | boolean;
export type State = {[id: string]: Value};

export interface IControl {
	/** the id, also the name of the URL parameter */
	id: string;
	label: string;
	group: string;
	kind: "boolean" | "select" | "number" | "color";
	/** the allowed values of a select */
	options?: readonly Value[];
	min?: number;
	max?: number;
	step?: number;
	/** what the option does, shown as a tooltip */
	hint?: string;
	/**
	 * How a change reaches the running viewer: a viewport property, new
	 * materials for the stones and the metal, or new post-processing effects.
	 */
	target: "viewport" | "materials" | "effects";
	/** the post-processing effect and property this control sets */
	effect?: [type: "ssao" | "ssr" | "bloom", property?: string];
	/** the engine default: the look before the jewelry rendering options */
	old: Value;
	/** false: a scene choice that the presets leave as it is */
	preset?: false;
	/** a scene choice: the value of this example, if not the engine default */
	initial?: Value;
	/** true: a change reloads the page with the new value in the URL */
	reload?: true;
}

const ENVIRONMENT_MAPS = Object.keys(SDV.ENVIRONMENT_MAP);

export const CONTROLS: readonly IControl[] = [
	// scene choices, not part of the presets
	{
		id: "sceneEnv",
		label: "Scene environment map",
		group: "Environment maps (kept by presets)",
		kind: "select",
		options: ENVIRONMENT_MAPS,
		hint: "A preset name or, as URL parameter, the address of a .hdr file",
		target: "viewport",
		old: "DEFAULT_STUDIO",
		preset: false,
		// the high-contrast jewelry map (SS-10473)
		initial: "JEWELRY_HIGH_CONTRAST",
	},
	{
		id: "gemEnv",
		label: "Gem environment map",
		group: "Environment maps (kept by presets)",
		kind: "select",
		options: ENVIRONMENT_MAPS,
		hint: "A preset name or, as URL parameter, the address of a .hdr file",
		target: "materials",
		old: "GEM_STUDIO",
		preset: false,
		// one map for the metal and the stones (SS-10473)
		initial: "JEWELRY_HIGH_CONTRAST",
	},

	// environment map options
	{
		id: "envPbrMode",
		label: "PBR mode",
		group: "Environment lighting",
		kind: "select",
		options: ["legacy", "modern"],
		hint: "The shader that lights materials from the environment map",
		target: "viewport",
		old: "legacy",
	},
	{
		id: "envOrientation",
		label: "Orientation of .hdr maps",
		group: "Environment lighting",
		kind: "select",
		options: ["legacy", "threejs"],
		hint: "Custom .hdr maps only: a quarter turn apart",
		target: "viewport",
		old: "legacy",
	},
	{
		id: "envAnalyticDfg",
		label: "Analytic reflectance (DFG)",
		group: "Environment lighting",
		kind: "boolean",
		hint: "The reflection term of older three.js: polished metal slightly brighter",
		target: "viewport",
		old: false,
	},
	{
		id: "envFiltering",
		label: "Prefiltering",
		group: "Environment lighting",
		kind: "select",
		options: ["ggx", "gaussian"],
		hint: "How the blurred levels of .hdr maps are computed",
		target: "viewport",
		old: "ggx",
	},
	{
		id: "envSquaredRoughnessBend",
		label: "Roughness² reflection bend",
		group: "Environment lighting",
		kind: "boolean",
		hint: "Bends rough reflections like three.js r162 and older",
		target: "viewport",
		old: false,
	},

	// gem options
	{
		id: "gemTracing",
		label: "Tracing",
		group: "Gems",
		kind: "select",
		options: ["sphere", "facets"],
		hint: "Rays are traced against a sphere or against the facets of the stone",
		target: "viewport",
		old: "sphere",
	},
	{
		id: "gemNormalMapResolution",
		label: "Normal map resolution",
		group: "Gems",
		kind: "select",
		options: [256, 512, 1024],
		hint: "Resolution of the map that stores the facets of a stone",
		target: "viewport",
		old: 1024,
	},
	{
		id: "gemExitRefraction",
		label: "Exit refraction",
		group: "Gems",
		kind: "select",
		options: ["legacy", "physical"],
		hint: "How a ray bends when it leaves a stone; physical is Snell's law",
		target: "viewport",
		old: "legacy",
	},
	{
		id: "gemEnvironmentMapLookup",
		label: "Environment lookup",
		group: "Gems",
		kind: "select",
		options: ["metal", "mirrored"],
		hint: "Stones show the environment like the metal next to them, or mirrored",
		target: "viewport",
		old: "metal",
	},
	{
		id: "gemExitPointSearch",
		label: "Exit-point search",
		group: "Gems",
		kind: "select",
		options: ["legacy", "reference", "exact"],
		hint: "How a stone finds where a ray leaves it (facet tracing only)",
		target: "viewport",
		old: "legacy",
	},
	{
		id: "physicalDispersion",
		label: "Physical dispersion",
		group: "Gems",
		kind: "boolean",
		hint: "Dispersion as n(G line) - n(B line). Switching it here also sets the dispersion below to 0.044 (on) or 0.07 (off).",
		target: "viewport",
		old: false,
	},
	{
		id: "gemDispersion",
		label: "Dispersion (material)",
		group: "Gems",
		kind: "number",
		min: 0,
		max: 0.2,
		step: 0.002,
		hint: "0.044 is diamond with physical dispersion; 0.07 is the same strength in the legacy scale",
		target: "materials",
		old: 0.07,
	},
	{
		id: "gemDispersionMode",
		label: "Dispersion mode",
		group: "Gems",
		kind: "select",
		options: ["path", "exit"],
		hint: "Colours split along the whole path, or only where the light leaves the stone",
		target: "viewport",
		old: "path",
	},
	{
		id: "physicalFresnel",
		label: "Physical Fresnel",
		group: "Gems",
		kind: "boolean",
		hint: "Most light leaves at the first facet it can pass. No effect with internal light 'lossy'.",
		target: "viewport",
		old: false,
	},
	{
		id: "gemInternalLight",
		label: "Internal light",
		group: "Gems",
		kind: "select",
		options: ["legacy", "lossy"],
		hint: "How light is weighted at every bounce inside a stone",
		target: "viewport",
		old: "legacy",
	},
	{
		id: "gemLighting",
		label: "Lights on gems",
		group: "Gems",
		kind: "select",
		options: ["all", "firstSurface", "environment"],
		hint: "Which lights shade the stones",
		target: "viewport",
		old: "all",
	},
	{
		id: "gemSceneRefraction",
		label: "Scene behind stones",
		group: "Gems",
		kind: "boolean",
		hint: "Stones show the prongs, bezels and band behind them (screen space; other stones and the background still show the environment). Off on mobile devices.",
		target: "viewport",
		old: false,
	},
	{
		id: "gemIntensity",
		label: "Environment intensity of gems",
		group: "Gems",
		kind: "number",
		min: 0,
		max: 3,
		step: 0.05,
		hint: "Factor on the environment light of the stones only",
		target: "viewport",
		old: 1,
	},
	{
		id: "gemClampColor",
		label: "Clamp gem colour to white",
		group: "Gems",
		kind: "boolean",
		hint: "Off: highlights in stones keep their brightness for bloom and tone mapping",
		target: "viewport",
		old: true,
	},
	{
		id: "gemContrast",
		label: "Contrast (material)",
		group: "Gems",
		kind: "number",
		min: 0.5,
		max: 2,
		step: 0.05,
		hint: "1 applies no contrast step",
		target: "materials",
		old: 1,
	},
	{
		id: "gemAttenuationDistance",
		label: "Absorption distance (material)",
		group: "Gems",
		kind: "number",
		min: 0,
		max: 10,
		step: 0.05,
		hint: "Path length after which the light has the absorption colour; 0 turns absorption off",
		target: "materials",
		old: 0,
	},
	{
		id: "gemAttenuationColor",
		label: "Absorption colour (material)",
		group: "Gems",
		kind: "color",
		hint: "Used when the absorption distance is not 0",
		target: "materials",
		old: "#ffffff",
	},

	// metal
	{
		id: "metalReceiveSsr",
		label: "Metal receives screen-space reflections",
		group: "Metal",
		kind: "boolean",
		hint: "Per material: the metal can opt out of the screen-space reflections. Reloads the page: metal that gets a new material on the running viewer renders about one level off.",
		target: "materials",
		old: true,
		reload: true,
	},

	// rendering
	{
		id: "hdr",
		label: "HDR post-processing",
		group: "Rendering",
		kind: "boolean",
		hint: "Effects work on unclamped colours (needed for bloom thresholds above 1)",
		target: "viewport",
		old: false,
	},
	{
		id: "toneMapping",
		label: "Tone mapping",
		group: "Rendering",
		kind: "select",
		options: Object.values(SDV.TONE_MAPPING),
		target: "viewport",
		old: "none",
	},
	{
		id: "toneMappingExposure",
		label: "Exposure",
		group: "Rendering",
		kind: "number",
		min: 0,
		max: 4,
		step: 0.05,
		target: "viewport",
		old: 1,
	},
	{
		id: "accumulation",
		label: "Accumulation frames",
		group: "Rendering",
		kind: "number",
		min: 0,
		max: 256,
		step: 1,
		hint: "Averages that many jittered frames of the still view; 0 turns it off",
		target: "viewport",
		old: 0,
	},
	{
		id: "accumulationMobile",
		label: "Accumulation frames (mobile)",
		group: "Rendering",
		kind: "number",
		min: 0,
		max: 256,
		step: 1,
		target: "viewport",
		old: 0,
	},
	{
		id: "accumulationMode",
		label: "Accumulation mode",
		group: "Rendering",
		kind: "select",
		options: ["display", "hdr"],
		hint: "hdr averages the frames before bloom and tone mapping",
		target: "viewport",
		old: "display",
	},
	{
		id: "aaOnAccumulation",
		label: "Anti-aliasing on the accumulated image",
		group: "Rendering",
		kind: "boolean",
		target: "viewport",
		old: true,
	},
	{
		id: "temporalAA",
		label: "Temporal anti-aliasing",
		group: "Rendering",
		kind: "boolean",
		hint: "blends moving frames with the previous frame",
		target: "viewport",
		old: false,
	},
	{
		id: "aaTechnique",
		label: "Anti-aliasing",
		group: "Rendering",
		kind: "select",
		options: Object.values(SDV.ANTI_ALIASING_TECHNIQUE),
		target: "viewport",
		old: "smaa",
	},
	{
		id: "aaTechniqueMobile",
		label: "Anti-aliasing (mobile)",
		group: "Rendering",
		kind: "select",
		options: Object.values(SDV.ANTI_ALIASING_TECHNIQUE),
		target: "viewport",
		old: "fxaa",
	},
	{
		id: "renderScale",
		label: "Render scale while moving",
		group: "Rendering",
		kind: "select",
		options: ["1", "0.85", "0.7", "0.5", "0.35"],
		hint: "fraction of the pixels of a frame drawn while the camera moves",
		target: "viewport",
		old: "1",
	},
	{
		id: "renderScaleFilter",
		label: "Upscaling filter",
		group: "Rendering",
		kind: "select",
		options: ["bilinear", "bicubic", "sharp"],
		target: "viewport",
		old: "bilinear",
	},
	{
		id: "renderScaleMin",
		label: "Lowest render scale while moving",
		group: "Rendering",
		kind: "select",
		options: ["1", "0.7", "0.5", "0.4", "0.25"],
		hint: "the scale steps down to this value while moving frames are slow",
		target: "viewport",
		old: "1",
	},
	{
		id: "settleSpread",
		label: "Settle reflections over frames",
		group: "Rendering",
		kind: "boolean",
		hint: "the first still frame is drawn again on the next frames instead of six times in one frame",
		target: "viewport",
		old: false,
	},
	{
		id: "dampingStopPixels",
		label: "Camera damping ends below (px)",
		group: "Rendering",
		kind: "select",
		options: ["0", "0.25", "0.5", "1"],
		hint: "0: the camera coasts until its step is below 1e-5",
		target: "viewport",
		old: "0",
		preset: false,
		initial: "0.5",
	},
	{
		id: "maxRenderingSize",
		label: "Maximum rendering size",
		group: "Rendering",
		kind: "select",
		options: ["1920x1080", "2560x1440", "3840x2160"],
		target: "viewport",
		old: "1920x1080",
	},

	// ambient occlusion
	{
		id: "ssao",
		label: "Enabled",
		group: "Ambient occlusion",
		kind: "boolean",
		target: "effects",
		effect: ["ssao"],
		old: true,
	},
	{
		id: "ssaoMode",
		label: "Mode",
		group: "Ambient occlusion",
		kind: "select",
		options: ["composite", "shading"],
		hint: "composite darkens the image; shading dims the indirect light inside the materials",
		target: "effects",
		effect: ["ssao", "mode"],
		old: "composite",
	},
	{
		id: "ssaoSpecularOcclusion",
		label: "Specular occlusion",
		group: "Ambient occlusion",
		kind: "select",
		options: ["physical", "uniform"],
		hint: "Mode shading only: how reflections are occluded",
		target: "effects",
		effect: ["ssao", "specularOcclusion"],
		old: "physical",
	},
	{
		id: "ssaoAlgorithm",
		label: "Algorithm",
		group: "Ambient occlusion",
		kind: "select",
		options: ["hemisphere", "sao"],
		target: "effects",
		effect: ["ssao", "algorithm"],
		old: "hemisphere",
	},
	{
		id: "ssaoIntensity",
		label: "Intensity",
		group: "Ambient occlusion",
		kind: "number",
		min: 0,
		max: 5,
		step: 0.1,
		target: "effects",
		effect: ["ssao", "intensity"],
		old: 2.5,
	},
	{
		id: "ssaoRadius",
		label: "Denoise radius",
		group: "Ambient occlusion",
		kind: "number",
		min: 0,
		max: 24,
		step: 1,
		target: "effects",
		effect: ["ssao", "radius"],
		old: 12,
	},
	{
		id: "ssaoDistance",
		label: "Distance",
		group: "Ambient occlusion",
		kind: "number",
		min: 0,
		max: 5,
		step: 0.1,
		target: "effects",
		effect: ["ssao", "distance"],
		old: 1,
	},
	{
		id: "ssaoExcludeGems",
		label: "Exclude gems",
		group: "Ambient occlusion",
		kind: "boolean",
		target: "effects",
		effect: ["ssao", "excludeGems"],
		old: false,
	},

	// screen-space reflections
	{
		id: "ssr",
		label: "Enabled",
		group: "Screen-space reflections",
		kind: "boolean",
		target: "effects",
		effect: ["ssr"],
		old: false,
	},
	{
		id: "ssrCompositing",
		label: "Compositing",
		group: "Screen-space reflections",
		kind: "select",
		options: ["radiance", "specular"],
		hint: "How a reflection is combined with the material",
		target: "effects",
		effect: ["ssr", "compositing"],
		old: "radiance",
	},
	{
		id: "ssrTracer",
		label: "Tracer",
		group: "Screen-space reflections",
		kind: "select",
		options: ["view", "screen"],
		hint: "Even steps in space or on the screen",
		target: "effects",
		effect: ["ssr", "tracer"],
		old: "view",
	},
	{
		id: "ssrRefineHits",
		label: "Refine hits",
		group: "Screen-space reflections",
		kind: "boolean",
		hint: "Tracer view only: the colour at the exact hit point",
		target: "effects",
		effect: ["ssr", "refineHits"],
		old: true,
	},
	{
		id: "ssrDistance",
		label: "Distance",
		group: "Screen-space reflections",
		kind: "number",
		min: 0,
		max: 10,
		step: 0.1,
		target: "effects",
		effect: ["ssr", "distance"],
		old: 2,
	},
	{
		id: "ssrThickness",
		label: "Thickness",
		group: "Screen-space reflections",
		kind: "number",
		min: 0,
		max: 2,
		step: 0.025,
		target: "effects",
		effect: ["ssr", "thickness"],
		old: 0.2,
	},
	{
		id: "ssrIntensity",
		label: "Intensity",
		group: "Screen-space reflections",
		kind: "number",
		min: 0,
		max: 1,
		step: 0.05,
		target: "effects",
		effect: ["ssr", "intensity"],
		old: 1,
	},
	{
		id: "ssrMaxRoughness",
		label: "Maximum roughness",
		group: "Screen-space reflections",
		kind: "number",
		min: 0,
		max: 1,
		step: 0.05,
		target: "effects",
		effect: ["ssr", "maxRoughness"],
		old: 0.3,
	},
	{
		id: "ssrSteps",
		label: "Steps",
		group: "Screen-space reflections",
		kind: "number",
		min: 1,
		max: 64,
		step: 1,
		target: "effects",
		effect: ["ssr", "steps"],
		old: 16,
	},
	{
		id: "ssrEnableOnMobile",
		label: "Enable on mobile",
		group: "Screen-space reflections",
		kind: "boolean",
		target: "effects",
		effect: ["ssr", "enableOnMobile"],
		old: false,
	},

	// bloom
	{
		id: "bloom",
		label: "Enabled",
		group: "Bloom",
		kind: "boolean",
		target: "effects",
		effect: ["bloom"],
		old: false,
	},
	{
		id: "bloomIntensity",
		label: "Intensity",
		group: "Bloom",
		kind: "number",
		min: 0,
		max: 3,
		step: 0.05,
		target: "effects",
		effect: ["bloom", "intensity"],
		old: 1,
	},
	{
		id: "bloomLuminanceThreshold",
		label: "Luminance threshold",
		group: "Bloom",
		kind: "number",
		min: 0,
		max: 8,
		step: 0.05,
		hint: "Above 1 only with HDR post-processing",
		target: "effects",
		effect: ["bloom", "luminanceThreshold"],
		old: 0.9,
	},
	{
		id: "bloomLuminanceSmoothing",
		label: "Luminance smoothing",
		group: "Bloom",
		kind: "number",
		min: 0,
		max: 1,
		step: 0.025,
		target: "effects",
		effect: ["bloom", "luminanceSmoothing"],
		old: 0.025,
	},
	{
		id: "bloomHighlightsOnly",
		label: "Highlights only",
		group: "Bloom",
		kind: "boolean",
		target: "effects",
		effect: ["bloom", "highlightsOnly"],
		old: false,
	},
	{
		id: "bloomBackgroundBloom",
		label: "Background blooms",
		group: "Bloom",
		kind: "boolean",
		target: "effects",
		effect: ["bloom", "backgroundBloom"],
		old: true,
	},
	{
		id: "bloomFilter",
		label: "Filter",
		group: "Bloom",
		kind: "select",
		options: ["mipmap", "dualFilter"],
		target: "effects",
		effect: ["bloom", "filter"],
		old: "mipmap",
	},
	{
		id: "bloomHighlightLimit",
		label: "Highlight limit",
		group: "Bloom",
		kind: "number",
		min: 1,
		max: 64,
		step: 1,
		hint: "Filter mipmap only",
		target: "effects",
		effect: ["bloom", "highlightLimit"],
		old: 8,
	},
];

/** The values of the old look: every control at its engine default. */
const OLD: State = Object.fromEntries(CONTROLS.map((c) => [c.id, c.old]));

/** The scene choices of this example, the same for every preset. */
const SCENE: State = Object.fromEntries(
	CONTROLS.filter((c) => c.preset === false).map((c) => [
		c.id,
		c.initial ?? c.old,
	]),
);

/**
 * The values of the `jewelry` preset as this example has always applied
 * them. They are the jewelry values of the 3.24 development preset; settings
 * 7.1 don't carry them, so they are written out here and do not follow the
 * preset. Three values are the example's own: `gemClampColor` stays at the
 * engine default (the example never set it), the maximum rendering size is
 * 4K, and the dispersion of the stones is the example's diamond value.
 */
const reference = (): State => {
	type Section = {[key: string]: Value};
	const preset: {
		environment: Section;
		material: Section;
		rendering: Section;
		postprocessing: {
			hdr: Value;
			antiAliasingOnAccumulation: Value;
			temporalAntiAliasing: Value;
			antiAliasingTechnique: Value;
			antiAliasingTechniqueMobile: Value;
			effects: {type: string; properties: Section}[];
		};
	} = {
		environment: {
			mapPbrMode: "modern",
			mapOrientation: "threejs",
			mapAnalyticDfg: true,
			mapFiltering: "gaussian",
			mapSquaredRoughnessBend: true,
		},
		material: {
			gemTracing: "facets",
			gemNormalMapResolution: 512,
			gemExitRefraction: "physical",
			gemEnvironmentMapLookup: "mirrored",
			gemExitPointSearch: "reference",
			physicalGemDispersion: true,
			gemDispersionMode: "exit",
			physicalGemFresnel: true,
			gemInternalLight: "lossy",
			gemLighting: "environment",
			gemSceneRefraction: false,
			gemEnvironmentMapIntensity: 1.2,
		},
		rendering: {
			toneMapping: "aces_filmic",
			toneMappingExposure: 1,
			accumulationFrames: 32,
			accumulationFramesMobile: 8,
			accumulationMode: "hdr",
			renderScaleWhileMoving: 1,
			renderScaleFilter: "sharp",
			renderScaleWhileMovingMin: 0.5,
			settleReflectionsOverFrames: true,
		},
		postprocessing: {
			hdr: true,
			antiAliasingOnAccumulation: false,
			temporalAntiAliasing: true,
			antiAliasingTechnique: "smaa",
			antiAliasingTechniqueMobile: "smaa",
			effects: [
				{
					type: "ssao",
					properties: {
						mode: "shading",
						specularOcclusion: "physical",
						algorithm: "sao",
						intensity: 1,
						excludeGems: true,
						radius: 6,
					},
				},
				{
					type: "ssr",
					properties: {
						compositing: "specular",
						refineHits: false,
						tracer: "screen",
						distance: 5,
						thickness: 0.625,
						enableOnMobile: false,
					},
				},
				{
					type: "bloom",
					properties: {
						intensity: 0.2,
						luminanceThreshold: 2,
						luminanceSmoothing: 0.5,
						highlightsOnly: true,
						backgroundBloom: false,
						filter: "dualFilter",
					},
				},
			],
		},
	};
	const {environment, material, rendering, postprocessing} = preset;
	const state: State = {
		...OLD,
		envPbrMode: environment.mapPbrMode,
		envOrientation: environment.mapOrientation,
		envAnalyticDfg: environment.mapAnalyticDfg,
		envFiltering: environment.mapFiltering,
		envSquaredRoughnessBend: environment.mapSquaredRoughnessBend,
		gemTracing: material.gemTracing,
		gemNormalMapResolution: material.gemNormalMapResolution,
		gemExitRefraction: material.gemExitRefraction,
		gemEnvironmentMapLookup: material.gemEnvironmentMapLookup,
		gemExitPointSearch: material.gemExitPointSearch,
		physicalDispersion: material.physicalGemDispersion,
		gemDispersion: material.physicalGemDispersion ? 0.044 : 0.07,
		gemDispersionMode: material.gemDispersionMode,
		physicalFresnel: material.physicalGemFresnel,
		gemInternalLight: material.gemInternalLight,
		gemLighting: material.gemLighting,
		gemSceneRefraction: material.gemSceneRefraction,
		gemIntensity: material.gemEnvironmentMapIntensity,
		hdr: postprocessing.hdr,
		toneMapping: rendering.toneMapping,
		toneMappingExposure: rendering.toneMappingExposure,
		accumulation: rendering.accumulationFrames,
		accumulationMobile: rendering.accumulationFramesMobile,
		accumulationMode: rendering.accumulationMode,
		aaOnAccumulation: postprocessing.antiAliasingOnAccumulation,
		temporalAA: postprocessing.temporalAntiAliasing,
		aaTechnique: postprocessing.antiAliasingTechnique,
		aaTechniqueMobile: postprocessing.antiAliasingTechniqueMobile,
		renderScale: String(
			(rendering as {renderScaleWhileMoving?: number})
				.renderScaleWhileMoving ?? 1,
		),
		renderScaleFilter:
			(rendering as {renderScaleFilter?: string}).renderScaleFilter ??
			"bilinear",
		renderScaleMin: String(
			(rendering as {renderScaleWhileMovingMin?: number})
				.renderScaleWhileMovingMin ?? 1,
		),
		settleSpread:
			(rendering as {settleReflectionsOverFrames?: boolean})
				.settleReflectionsOverFrames === true,
		maxRenderingSize: "3840x2160",
	};
	// the effects of the preset; properties it leaves out keep the default
	for (const control of CONTROLS) {
		if (!control.effect) continue;
		const [type, property] = control.effect;
		const effect = postprocessing.effects.find((e) => e.type === type);
		if (property === undefined) state[control.id] = effect !== undefined;
		else if (effect && effect.properties[property] !== undefined)
			state[control.id] = effect.properties[property];
	}
	return state;
};

export interface IPreset {
	id: string;
	label: string;
	description: string;
	values: State;
	/** why a value differs from the "Reference matching" preset */
	reasons: {[id: string]: string};
}

const REFERENCE = reference();

const derive = (changes: {
	[id: string]: [Value, string];
}): Pick<IPreset, "values" | "reasons"> => ({
	values: {
		...REFERENCE,
		...Object.fromEntries(
			Object.entries(changes).map(([id, [value]]) => [id, value]),
		),
	},
	reasons: Object.fromEntries(
		Object.entries(changes).map(([id, [, reason]]) => [id, reason]),
	),
});

export const PRESETS: readonly IPreset[] = [
	{
		id: "old",
		label: "Backwards compatible (old)",
		description:
			"Every option at its engine default: the look before the jewelry rendering options.",
		values: OLD,
		reasons: {},
	},
	{
		id: "reference",
		label: "Reference matching",
		description:
			"The jewelry preset as this example applies it: the values that match the reference viewer.",
		values: REFERENCE,
		reasons: {},
	},
	{
		id: "realistic",
		label: "Realistic",
		description:
			"A proposal: the physically most plausible value of every option.",
		...derive({
			envAnalyticDfg: [
				false,
				"The lookup table is the exact reflectance integral; the analytic form is an approximation of it.",
			],
			envFiltering: [
				"ggx",
				"The blur levels are filtered with the same GGX lobe that the materials reflect with.",
			],
			envSquaredRoughnessBend: [
				false,
				"The current three.js fit (roughness⁴) follows the true reflection lobe more closely.",
			],
			gemNormalMapResolution: [
				1024,
				"The facets are stored at the finest resolution, so rays hit the cut most exactly.",
			],
			gemEnvironmentMapLookup: [
				"metal",
				"Stone and metal stand in the same room, so both show it in the same direction.",
			],
			gemExitPointSearch: [
				"exact",
				"Eight steps find the point where a ray really leaves the stone.",
			],
			gemDispersionMode: [
				"path",
				"Each colour is bent at every surface it meets, not only at the last one.",
			],
			gemIntensity: [
				1,
				"A stone receives the same light as the metal; 1.2 is a boost that matches the reference.",
			],
			gemClampColor: [
				false,
				"Glints in a stone are brighter than white paper; tone mapping rolls them off.",
			],
			toneMapping: [
				"neutral",
				"Khronos PBR Neutral is made to keep material colours true; ACES shifts and desaturates bright gold.",
			],
		}),
	},
	{
		id: "best",
		label: "Best",
		description:
			"A proposal: the values chosen for the best-looking result.",
		...derive({
			gemExitPointSearch: [
				"exact",
				"Fewer facets go dark by a missed exit point, so the stones look cleaner.",
			],
			gemClampColor: [
				false,
				"The brightest glints in the stones exceed white and get a soft glow from the bloom.",
			],
		}),
	},
];

export const DEFAULT_PRESET = "reference";

export const getPreset = (id: string | null): IPreset =>
	PRESETS.find((p) => p.id === id) ??
	PRESETS.find((p) => p.id === DEFAULT_PRESET)!;

/**
 * Whether an environment map is given as the address of a .hdr file:
 * https, or a file that `capture.mjs` serves from localhost.
 */
export const isEnvironmentMapUrl = (text: string): boolean =>
	text.startsWith("https://") || text.startsWith("http://localhost:");

/** Reads the value of a control from its URL parameter. */
export const parseValue = (
	control: IControl,
	text: string,
): Value | undefined => {
	switch (control.kind) {
		case "boolean":
			if (text === "1" || text === "true") return true;
			if (text === "0" || text === "false") return false;
			return undefined;
		case "number": {
			const value = Number(text);
			return text !== "" && Number.isFinite(value) ? value : undefined;
		}
		case "color":
			return /^#[0-9a-f]{6}$/i.test(text) ? text : undefined;
		case "select": {
			const option = control.options?.find((o) => String(o) === text);
			if (option !== undefined) return option;
			// environment maps also accept the address of a .hdr file
			return control.preset === false && isEnvironmentMapUrl(text)
				? text
				: undefined;
		}
	}
};

/** Writes the value of a control as its URL parameter. */
export const formatValue = (value: Value): string =>
	typeof value === "boolean" ? (value ? "1" : "0") : String(value);

/**
 * The state of the page: the values of a preset, the environment maps of
 * the scene, and on top the values given as URL parameters.
 */
export const readState = (
	parameters: URLSearchParams,
): {state: State; preset: IPreset} => {
	const preset = getPreset(parameters.get("preset"));
	const state: State = {...OLD, ...preset.values, ...SCENE};
	for (const control of CONTROLS) {
		const text = parameters.get(control.id);
		if (text === null) continue;
		const value = parseValue(control, text);
		if (value !== undefined) state[control.id] = value;
	}
	// URLs from before the settings panel: the dispersion of the stones
	// followed `physicalDispersion`, the mobile frames `accumulation`
	if (
		parameters.has("physicalDispersion") &&
		!parameters.has("gemDispersion")
	)
		state.gemDispersion = state.physicalDispersion ? 0.044 : 0.07;
	if (parameters.has("accumulation") && !parameters.has("accumulationMobile"))
		state.accumulationMobile = Math.min(
			state.accumulation as number,
			state.accumulationMobile as number,
		);
	return {state, preset};
};

/**
 * The ids of the controls whose value differs from the preset (for the
 * environment maps: from the example's own maps).
 */
export const differences = (state: State, preset: IPreset): string[] =>
	CONTROLS.filter(
		(c) =>
			state[c.id] !==
			(c.preset === false ? SCENE[c.id] : preset.values[c.id]),
	).map((c) => c.id);

/**
 * The URL parameters of a state: the preset and the values that differ from
 * it. Parameters that are not controls (`shot`, `late`, `panel`) are kept.
 */
export const writeState = (
	state: State,
	preset: IPreset,
	parameters: URLSearchParams,
): URLSearchParams => {
	const result = new URLSearchParams(parameters);
	for (const control of CONTROLS) result.delete(control.id);
	result.set("preset", preset.id);
	for (const id of differences(state, preset))
		result.set(id, formatValue(state[id]));
	return result;
};
