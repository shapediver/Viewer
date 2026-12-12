import {type ISettingsV7_1} from "../..";
import {type IGlobalSettings} from "../../interfaces/IGlobalSettings";
import {type IPostProcessingEffectsArray} from "./IPostProcessingEffectSettings";

/**
 * How the environment map is used by physically based materials.
 * Settings converted from before 7.2 use "legacy".
 */
export type IEnvironmentMapPbrMode = "legacy" | "modern";

/**
 * Orientation convention of the environment map.
 * Settings converted from before 7.2 use "legacy".
 */
export type IEnvironmentMapOrientation = "legacy" | "threejs";

/**
 * How the blurred levels of HDR environment maps are prefiltered:
 * "ggx" with the GGX importance sampling of current three.js,
 * "gaussian" with the Gaussian blur of three.js r160 and older.
 * Settings converted from before 7.2 use "ggx".
 */
export type IEnvironmentMapFiltering = "ggx" | "gaussian";

/**
 * How gems are traced: against a sphere approximation or against the facet planes.
 * Settings converted from before 7.2 use "sphere".
 */
export type IGemTracing = "sphere" | "facets";

/**
 * Resolution in pixels of the gem normal maps.
 * Settings converted from before 7.2 use 1024.
 */
export type IGemNormalMapResolution = 256 | 512 | 1024;

/**
 * A drawing buffer size in physical pixels. Both values are whole numbers of at least 1.
 */
export type IRenderingSize = {width: number; height: number};

/**
 * Where the jittered frames of a still view are averaged:
 * "display" averages the finished frames on the canvas, after post-processing and tone mapping;
 * "hdr" averages the scene in the high dynamic range buffer of the post-processing,
 * before bloom and tone mapping, which then run once on the average.
 * "hdr" needs post-processing with `postprocessing.hdr`; otherwise "display" is used.
 * Settings converted from before 7.2 use "display".
 */
export type IAccumulationMode = "display" | "hdr";

export interface ISettings extends IGlobalSettings {
	ar: ISettingsV7_1["ar"];
	camera: ISettingsV7_1["camera"];
	environment: ISettingsV7_1["environment"] & {
		mapPbrMode: IEnvironmentMapPbrMode;
		mapOrientation: IEnvironmentMapOrientation;
		/**
		 * Uses the analytic approximation of the environment reflection term (DFG) from older three.js versions instead of the lookup table.
		 * Settings converted from before 7.2 use false.
		 */
		mapAnalyticDfg: boolean;
		mapFiltering: IEnvironmentMapFiltering;
		/**
		 * Bends the reflection vector of rough reflections by roughness² like three.js r162 and older, instead of roughness⁴.
		 * No effect with `mapPbrMode` "legacy", which already does.
		 * Settings converted from before 7.2 use false.
		 */
		mapSquaredRoughnessBend: boolean;
	};
	environmentGeometry: ISettingsV7_1["environmentGeometry"];
	general: ISettingsV7_1["general"];
	light: ISettingsV7_1["light"];
	postprocessing: Omit<ISettingsV7_1["postprocessing"], "effects"> & {
		effects: IPostProcessingEffectsArray;
		/**
		 * Whether the post processing renders in high dynamic range.
		 * Settings converted from before 7.2 use false.
		 */
		hdr: boolean;
		/**
		 * Whether the SMAA/FXAA anti-aliasing pass also runs on the averaged still image of `rendering.accumulationMode` "hdr" once it holds two or more frames.
		 * false skips the pass there (the jittered frames already anti-alias the image); the first frame and frames drawn while the camera moves keep it.
		 * No effect with other accumulation modes, nor with an HBAO/SSAO effect in "composite" mode or an outline effect (drawn after the averaging, they keep the pass).
		 * Settings converted from before 7.2 use true. Not set = true.
		 */
		antiAliasingOnAccumulation?: boolean;
		/**
		 * Whether each frame drawn while the camera moves is blended with the reprojected previous frame (temporal anti-aliasing).
		 * Noise that changes per frame (screen-space reflections, ambient occlusion) and edge crawl are averaged over time; the image is slightly softer in motion.
		 * Frames in which the scene itself moves are not filtered. Needs post-processing.
		 * Settings converted from before 7.2 use false. Not set = false.
		 */
		temporalAntiAliasing?: boolean;
		/**
		 * Like `temporalAntiAliasing`, for mobile devices.
		 * Settings converted from before 7.2 use false. Not set = false.
		 */
		temporalAntiAliasingMobile?: boolean;
	};
	rendering: ISettingsV7_1["rendering"] & {
		/**
		 * The number of jittered frames averaged while nothing changes (desktop).
		 * 0 and 1 turn the accumulation off.
		 * Settings converted from before 7.2 use 0. Not set = 0.
		 */
		accumulationFrames?: number;
		/**
		 * The number of jittered frames averaged while nothing changes on mobile devices.
		 * 0 and 1 turn the accumulation off.
		 * Settings converted from before 7.2 use 0. Not set = 0.
		 */
		accumulationFramesMobile?: number;
		/**
		 * Where the jittered frames are averaged, see {@link IAccumulationMode}.
		 * Settings converted from before 7.2 use "display". Not set = "display".
		 */
		accumulationMode?: IAccumulationMode;
		/**
		 * Whether ambient occlusion is drawn while the camera moves.
		 * false: it returns when the beauty rendering starts after the camera stopped.
		 * Settings converted from before 7.2 use true. Not set = true.
		 */
		ambientOcclusionWhileMoving?: boolean;
		/**
		 * Whether soft shadows are drawn while the camera moves.
		 * false: hard shadows while the camera moves, the soft shadows fade in after it stopped.
		 * Settings converted from before 7.2 use true. Not set = true.
		 */
		softShadowsWhileMoving?: boolean;
		/**
		 * How the shadow of a light is filtered.
		 * "smooth": the shadow edge is smoothed (3×3 filter, 16 shadow-map reads per pixel).
		 * "hard": one shadow-map read per pixel, a hard (aliased) edge, and no soft shadows;
		 * `softShadows` has no effect then. The programs are smaller and faster to compile.
		 * Settings converted from before 7.2 use "smooth". Not set = "smooth".
		 */
		shadowFilter?: "smooth" | "hard";
		/**
		 * The fraction of the drawing buffer's width and height the frames are rendered at while
		 * the camera moves, 0.25 to 1. 1: full size. It is the scale of the first frames of each
		 * camera move and the top of the adaptive range of `renderScaleWhileMovingMin`. Frames below full size are enlarged in the
		 * last pass of the post-processing; the drawing buffer and screenshots keep their size.
		 * Settings converted from before 7.2 use 1. Not set = 1.
		 */
		renderScaleWhileMoving?: number;
		/**
		 * How the smaller frames of `renderScaleWhileMoving` are enlarged.
		 * "bicubic" is sharper and adds a pass at the end of the post-processing.
		 * "sharp" is "bicubic" plus a sharpening in the same pass (fixed strength 0.5; the sharpening never
		 * pushes a pixel past its brightest or darkest neighbour), applied to the smaller frames while the
		 * camera moves. Moving frames at full size are neither enlarged nor sharpened. With
		 * `accumulationMode = "hdr"` and more than 1 accumulation frame it fades out over the frames
		 * after the stop when the last moving frame was smaller than full size; otherwise it ends at
		 * the stop. Screenshots are not sharpened.
		 * Settings converted from before 7.2 use "bilinear". Not set = "bilinear".
		 */
		renderScaleFilter?: "bilinear" | "bicubic" | "sharp";
		/**
		 * The lowest render scale while the camera moves, 0.25 to 1. When below
		 * `renderScaleWhileMoving` (also when that is 1), the scale adapts to the frame time: each
		 * camera move starts at `renderScaleWhileMoving` (a drag that starts while the camera still
		 * glides, or right after it stops, continues that move), the scale drops while the median of 8 moving
		 * frames is slower than about 22 ms (if the first check of a move finds slow frames, the scale
		 * jumps straight to the value expected to reach about 16 ms per frame, at least one 0.1 step;
		 * after that it moves in 0.1 steps) and rises again while it is faster than 14 ms, up to
		 * `renderScaleWhileMoving`. Autorotation counts as one long move: it adapts too, and starts
		 * again at `renderScaleWhileMoving` on any redraw request, for example a scene, settings or
		 * canvas size change, or a hover highlight.
		 * 1 (or any value >= `renderScaleWhileMoving`): the scale stays at `renderScaleWhileMoving`.
		 * Settings converted from before 7.2 use 1. Not set = 1.
		 */
		renderScaleWhileMovingMin?: number;
		/**
		 * The first frame of a still image is drawn again over the next frames until its
		 * screen-space reflections settle, instead of six times within one frame. Removes a
		 * 66 to 88 ms hitch at each camera stop; the still image starts about 4 frames later.
		 * false: drawn six times in one frame.
		 * Settings converted from before 7.2 use false. Not set = false.
		 */
		settleReflectionsOverFrames?: boolean;
		/**
		 * Draws lines as smooth screen-space lines, 1 CSS pixel wide (default: true).
		 * false: GL lines, one pixel of the drawing buffer wide.
		 * Not set = true. Settings converted from before 7.2 stay unset.
		 */
		smoothLines?: boolean;
		/**
		 * The largest drawing buffer on desktop devices, in physical pixels
		 * (after the device pixel ratio). A larger viewport is rendered at this size and scaled up.
		 * Settings converted from before 7.2 use 1920x1080.
		 */
		maximumRenderingSize: IRenderingSize;
		/**
		 * The largest drawing buffer on mobile devices, in physical pixels.
		 * Settings converted from before 7.2 use 1280x720.
		 */
		maximumRenderingSizeMobile: IRenderingSize;
	};
	session: ISettingsV7_1["session"];
	material: ISettingsV7_1["material"] & {
		/**
		 * Whether gems use a physical dispersion with one refraction index per colour channel.
		 * Settings converted from before 7.2 use false.
		 */
		physicalGemDispersion: boolean;
		/**
		 * Whether the light inside gems leaves the stone by the physical Fresnel weights.
		 * Settings converted from before 7.2 use false.
		 */
		physicalGemFresnel: boolean;
		/**
		 * How a ray bends when it leaves a gem: "legacy" with 1 / refraction index (the look tuned by eye),
		 * "physical" with the refraction index (Snell's law).
		 * Settings converted from before 7.2 use "legacy".
		 */
		gemExitRefraction: "legacy" | "physical";
		/**
		 * How a gem looks up the environment map: "metal" like the metal next to it,
		 * "mirrored" with the outer reflection looked up at the opposite direction and the vertical component of light leaving the gem negated.
		 * Settings converted from before 7.2 use "metal".
		 */
		gemEnvironmentMapLookup: "metal" | "mirrored";
		/**
		 * How a gem finds the point and facet where a ray leaves the stone.
		 * "legacy": two plane steps, normal of the last plane kept (the legacy look).
		 * "reference": two plane steps, then the facet normal is read again at the hit point, as other gem renderers do; more facets get dark.
		 * "exact": eight plane steps, closer to the exact exit point, more texture reads per bounce.
		 * Only has an effect with plane tracing (gemTracing "facets" with half-float normal maps).
		 * Settings converted from before 7.2 use "legacy".
		 */
		gemExitPointSearch: "legacy" | "reference" | "exact";
		/**
		 * How a gem splits white light into colours.
		 * "path": each colour channel traces its own path with its own refraction index (the legacy look).
		 * "exit": one path for all colours; the colours split only where the light leaves the stone, by a fraction of the material's dispersion. Traces one path instead of three.
		 * Only has an effect for gems with a dispersion other than 0.
		 * Settings converted from before 7.2 use "path".
		 */
		gemDispersionMode: "path" | "exit";
		/**
		 * How light is weighted inside gems: "legacy" with Schlick Fresnel weights, the rest of the light continuing after the last bounce;
		 * "lossy" with Fresnel weights from an approximation of the environment BRDF, light lost at every bounce and only totally reflected light continuing after the last bounce.
		 * Settings converted from before 7.2 use "legacy".
		 */
		gemInternalLight: "legacy" | "lossy";
		/**
		 * Which lights shade gems: "all" scene lights and the environment map on every surface the ray hits;
		 * "firstSurface" for the point, spot, directional and rect-area lights on the first surface only (the light that bounces inside the stone uses the environment and ambient light);
		 * "environment" for the environment map only, no scene lights at all.
		 * Settings converted from before 7.2 use "all".
		 */
		gemLighting: "all" | "firstSurface" | "environment";
		/**
		 * Whether light leaving gems shows the opaque scene behind them (prongs, bezel, band) in screen space, instead of only the environment map.
		 * Other gems and the background color behind a stone still show the environment map (with the environment map as background, that background is refracted too). Has no effect on mobile devices.
		 * Settings converted from before 7.2 use false.
		 */
		gemSceneRefraction: boolean;
		/**
		 * Factor on the environment light that gems receive.
		 * Settings converted from before 7.2 use 1.
		 */
		gemEnvironmentMapIntensity: number;
		/**
		 * Separate environment map for gem materials without their own `envMap`: a built-in map name, an .hdr URL, or a six-image cube map folder/URL array (same inputs as `environment.map`). null = not set, gems use `environment.map`.
		 * Settings converted from before 7.2 use null.
		 */
		gemEnvironmentMap: string | string[] | null;
		/**
		 * Rotation quaternion of `gemEnvironmentMap` (y-up, like `environment.rotation`, and separate from it). No effect while `gemEnvironmentMap` is null.
		 * Settings converted from before 7.2 use the identity {x: 0, y: 0, z: 0, w: 1}.
		 */
		gemEnvironmentMapRotation: {x: number; y: number; z: number; w: number};
		/**
		 * Whether gems clamp their traced colors at 1 when the scene is not rendered into an HDR buffer (no post-processing effect, or `hdr` off).
		 * With the clamp, stones never reach white after tone mapping in viewports without effects.
		 * Settings converted from before 7.2 use true.
		 */
		gemClampColor: boolean;
		/**
		 * How gems are traced.
		 * Settings converted from before 7.2 use "sphere".
		 */
		gemTracing: IGemTracing;
		/**
		 * Resolution of the gem normal maps.
		 * Settings converted from before 7.2 use 1024.
		 */
		gemNormalMapResolution: IGemNormalMapResolution;
	};
	configuration: ISettingsV7_1["configuration"];
}
