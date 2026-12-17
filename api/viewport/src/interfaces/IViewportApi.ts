import {
	type OrthographicCameraProperties,
	type PerspectiveCameraProperties,
} from "@shapediver/viewer.rendering-engine.camera-engine";
import {type IConvert3Dto2DResult} from "@shapediver/viewer.rendering-engine.rendering-engine";
import {ISettings} from "@shapediver/viewer.settings";
import {
	type ITreeNode,
	MaterialBasicLineData,
	MaterialPointData,
	MaterialStandardData,
} from "@shapediver/viewer.shared.node-tree";
import {
	type IDomEventListener,
	SESSION_SETTINGS_MODE,
} from "@shapediver/viewer.shared.services";
import {
	type Color,
	ENVIRONMENT_MAP_FILTERING,
	ENVIRONMENT_MAP_ORIENTATION,
	ENVIRONMENT_MAP_PBR_MODE,
	FLAG_TYPE,
	type IAnimationData,
	type IGeometryData,
	type IIntersectionFilter,
	type ILoadingProgress,
	type ISceneState,
	type ISDTFAttributeVisualizationData,
	type ISDTFItemData,
	type ISDTFOverview,
	MATERIAL_TYPE,
	RENDERER_TYPE,
	TEXTURE_ENCODING,
	TONE_MAPPING,
} from "@shapediver/viewer.shared.types";
import {quat, vec3} from "gl-matrix";
import * as THREE from "three";
import {type ICameraApi} from "./camera/ICameraApi";
import {type IOrthographicCameraApi} from "./camera/IOrthographicCameraApi";
import {type IPerspectiveCameraApi} from "./camera/IPerspectiveCameraApi";
import {type IPostProcessingApi} from "./IPostProcessingApi";
import {type ILightSceneApi} from "./lights/ILightSceneApi";

/**
 * The api for viewports.
 *
 * Viewports are created by calling the `createViewport` method.
 *
 * Each viewport has corresponding [cameras]{@link ICameraApi} and [lights]{@link ILightApi}.
 *
 * Additionally, there are various other settings to adjust the behavior and rendering of the viewport.
 *
 * By default a new viewport displays the complete scene tree. Viewports can be excluded from
 * displaying geometry for specific sessions by using the `excludeViewports` property of
 * `ISessionApi`.
 */
export interface IViewportApi {
	// #region Properties (60)

	/**
	 * A dictionary of all animations that are currently present in the parts of
	 * the scene tree relevant to this viewport.
	 */
	readonly animations: {
		[key: string]: IAnimationData;
	};

	/**
	 * The current [camera]{@link ICameraApi}.
	 */
	readonly camera: ICameraApi | null;
	/**
	 * The [cameras]{@link ICameraApi} of the viewport.
	 */
	readonly cameras: {[key: string]: ICameraApi};
	/**
	 * The canvas that is used to render the viewport.
	 */
	readonly canvas: HTMLCanvasElement;
	/**
	 * The default line material that is used for line geometry without a specified material.
	 * Please use {@link updateDefaultLineMaterial} to update the material.
	 */
	readonly defaultLineMaterial: MaterialBasicLineData;
	/**
	 * The default material that is used for geometry without a specified material.
	 * Please use {@link updateDefaultMaterial} to update the material.
	 */
	readonly defaultMaterial: MaterialStandardData;
	/**
	 * The default point material that is used for point geometry without a specified material.
	 * Please use {@link updateDefaultPointMaterial} to update the material.
	 */
	readonly defaultPointMaterial: MaterialPointData;
	/**
	 * The id of the viewport.
	 */
	readonly id: string;
	/**
	 * If the viewer is currently busy.
	 * This is set by the viewer [addFlag]{@link addFlag} and [removeFlag]{@link removeFlag} methods.
	 */
	readonly isBusy: boolean;
	/**
	 * The current [light scene]{@link ILightSceneApi}.
	 */
	readonly lightScene: ILightSceneApi | null;
	/**
	 * The [light scenes]{@link ILightSceneApi} of the viewport.
	 */
	readonly lightScenes: {[key: string]: ILightSceneApi};
	/**
	 * The [post processing api]{@link IPostProcessingApi} of the viewport.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 */
	readonly postProcessing: IPostProcessingApi;
	/**
	 * Optional identifier of the session to be used for loading / persisting settings of the viewport.
	 * This is ignored in case {@link sessionSettingsMode} is not {@link SESSION_SETTINGS_MODE.MANUAL}.
	 */
	readonly sessionSettingsId?: string;
	/**
	 * Allows to control which session to use for loading / persisting settings of the viewport.
	 * (default: {@link SESSION_SETTINGS_MODE.FIRST}).
	 * With {@link SESSION_SETTINGS_MODE.NONE} the viewport never gets settings of a session. It starts with the default settings of new models instead.
	 * @see {@link sessionSettingsId}
	 */
	readonly sessionSettingsMode?: SESSION_SETTINGS_MODE;

	/**
	 * The rotation factor that is used when exporting the scene for AR (Augmented Reality). The unit system used by AR is meter.
	 *
	 * @see {@link arScale}
	 * @see {@link arTranslation}
	 * @see {@link arRotation}
	 */
	arRotation: vec3;
	/**
	 * The scaling factor that is used when exporting the scene for AR (Augmented Reality).
	 *
	 * The unit system used by AR is meter, therefore this scaling factor needs to be chosen
	 * such that scene coordinates are transformed to meters.
	 *
	 * @see {@link arScale}
	 * @see {@link arTranslation}
	 * @see {@link arRotation}
	 */
	arScale: vec3;
	/**
	 * The translation factor that is used when exporting the scene for AR (Augmented Reality). The unit system used by AR is meter.
	 *
	 * @see {@link arScale}
	 * @see {@link arTranslation}
	 * @see {@link arRotation}
	 */
	arTranslation: vec3;
	/**
	 * The number of jittered frames that are averaged on desktop devices once the
	 * camera and the scene are still. This smooths edges, small facets and highlights.
	 * Any change restarts the averaging. 0 and 1 turn it off. (default: 0)
	 * Applying settings sets 0.
	 *
	 * The averaging runs in the same frames as the soft-shadow fade and starts once the
	 * shadows have settled. The event `BEAUTY_RENDERING_FINISHED` is emitted
	 * when all frames are averaged. Use {@link getSettledScreenshot} for a screenshot of the
	 * averaged image; {@link getScreenshot} starts a new average and returns a single frame.
	 */
	accumulationFrames: number;
	/**
	 * Like {@link accumulationFrames}, for mobile devices. (default: 0)
	 * Applying settings sets 0.
	 */
	accumulationFramesMobile: number;
	/**
	 * Whether ambient occlusion (the SSAO and HBAO effects, in the "composite" and the "shading" mode)
	 * is drawn while the camera moves. (default: true) Applying settings sets true.
	 * false: frames drawn while the camera moves leave the ambient occlusion out. It returns at full
	 * strength on the first frame of the beauty rendering after the camera stopped
	 * (that is, {@link beautyRenderDelay} after the camera stopped). The camera moves from
	 * `CAMERA_START` until then, which covers user interaction, camera animations and autorotation.
	 * Other changes keep the ambient occlusion. No effect without an ambient occlusion effect.
	 */
	ambientOcclusionWhileMoving: boolean;
	/**
	 * The fraction of the drawing buffer's width and height the frames are rendered at while the
	 * camera moves, 0.25 to 1 (default: 1, full size; the property clamps other values). (SS-10762)
	 * It is the scale of the first frames of each camera move and the top of the adaptive range
	 * of {@link renderScaleWhileMovingMin}. For jewelry, 1 with a minimum of 0.5 is recommended.
	 * Smaller scales (this value or the adaptive scale) draw fewer pixels and are enlarged with
	 * {@link renderScaleFilter} in the last pass. The drawing buffer, the canvas size and screenshots stay at full size. After the
	 * camera stops (the `CAMERA_END` event), the frames return to full size right away, but keep the
	 * moving settings (for example {@link ambientOcclusionWhileMoving}) until the beauty rendering
	 * starts ({@link beautyRenderDelay} later). When the viewer fades from a copy of the last moving
	 * frame (HDR accumulation without temporal anti-aliasing, see below), they stay small until the
	 * beauty rendering starts.
	 * An autorotating camera counts as moving: it uses the smaller size and adapts the scale like a
	 * drag.
	 * With the post-processing option `temporalAntiAliasing` (`temporalAntiAliasingMobile` on mobile) on,
	 * its anti-aliased image is kept when the size switches. With `accumulationMode = "hdr"` and more
	 * than 1 accumulation frame, the beauty rendering fades in from the last moving frame over its first
	 * 7 frames (fewer with fewer accumulation frames).
	 * Otherwise the still image replaces the last moving frame at once. With `accumulationMode = "hdr"` and
	 * more than 1 accumulation frame but without temporal anti-aliasing (off, or with "ssaa" and no
	 * screen-space reflection or background-masked bloom), the viewer keeps a copy of the last moving
	 * frame and fades from it in the same way, at the cost of two more render targets of the
	 * drawing-buffer size and one copy per moving frame. A canvas resize, also one done by a screenshot,
	 * drops the kept image or copy. The screen-space reflection history still starts over.
	 * Points keep their size on screen while the scale is below 1.
	 * No effect without post-processing, and not while manual post-processing is on.
	 * Settings (7.1) don't store the value; applying settings sets it to 1.
	 */
	renderScaleWhileMoving: number;
	/**
	 * How the smaller frames of {@link renderScaleWhileMoving} are enlarged. (default: "bilinear")
	 * "bicubic" is sharper and adds a pass at the end of the post-processing.
	 * "sharp" is "bicubic" plus a sharpening in the same pass (fixed strength 0.5; the sharpening never
	 * pushes a pixel past its brightest or darkest neighbour), applied to the smaller frames while the camera moves.
	 * Moving frames at full size are neither enlarged nor sharpened. With `accumulationMode = "hdr"`
	 * and more than 1 accumulation frame it fades out over the frames after the stop when the last
	 * moving frame was smaller than full size; otherwise it ends at the stop. Screenshots are not sharpened. "sharp" is recommended for jewelry.
	 * Settings (7.1) don't store the value; applying settings sets it to "bilinear".
	 */
	renderScaleFilter: "bilinear" | "bicubic" | "sharp";
	/**
	 * The lowest render scale while the camera moves, 0.25 to 1 (default: 1; the property clamps other values). (SS-10743)
	 * When below {@link renderScaleWhileMoving} (also when that is 1), the scale adapts to the frame
	 * time: each camera move starts at {@link renderScaleWhileMoving} (a drag that starts while the
	 * camera still glides, or right after it stops, continues that move), the scale drops while the median
	 * of 8 moving frames is slower than about 22 ms (if the first check of a move finds slow frames, the
	 * scale jumps straight to the value expected to reach about 16 ms per frame, at least one 0.1 step;
	 * after that it moves in 0.1 steps) and rises again while it is faster than 14 ms, up to
	 * {@link renderScaleWhileMoving}. Autorotation counts as one long move: it adapts too, and starts
	 * again at {@link renderScaleWhileMoving} on any redraw request, for example a scene, settings or
	 * canvas size change, or a hover highlight.
	 * 1 (or any value >= {@link renderScaleWhileMoving}): the scale stays at {@link renderScaleWhileMoving}.
	 * 0.5 is recommended for jewelry.
	 * Settings (7.1) don't store the value; applying settings sets it to 1.
	 */
	renderScaleWhileMovingMin: number;
	/**
	 * The first frame of a still image is drawn again over the next frames until its screen-space
	 * reflections settle, instead of six times within one frame (default: false). (SS-10767)
	 * Removes a 66 to 88 ms hitch at each camera stop; the still image starts about 4 frames later.
	 * false: drawn six times in one frame.
	 * Settings (7.1) don't store the value; applying settings sets it to false.
	 */
	settleReflectionsOverFrames: boolean;
	/**
	 * Draws lines as smooth screen-space lines, 1 CSS pixel wide, with their own edge smoothing (default: true). (SS-10875)
	 * In a screenshot with an explicit resolution the width scales with the image (1 CSS pixel times image height over viewport height).
	 * false: lines are GL lines, one pixel of the drawing buffer wide.
	 * Some lines always stay GL lines, for example highlighted, dragged, dashed, depth-writing transparent,
	 * shadow-casting and very large line objects.
	 * Settings (7.1) don't store the value; applying settings sets it to true.
	 */
	smoothLines: boolean;
	/**
	 * Where the frames of {@link accumulationFrames} are averaged. (default: "display", the legacy look; applying settings sets "display")
	 * "display" averages the finished frames on the canvas, after post-processing and tone mapping.
	 * "hdr" averages the scene in the high dynamic range buffer of the post-processing, before bloom
	 * and tone mapping, which then run once on the average. Small bright highlights keep their
	 * brightness instead of being clipped in every frame before they are averaged.
	 * "hdr" needs post-processing with HDR buffers (`postprocessing.hdr`, a device with half-float
	 * render targets); otherwise "display" is used.
	 */
	accumulationMode: "display" | "hdr";
	/**
	 * Option to enable / disable the automatic color space adaption. This converts all color inputs to the chosen {@link outputEncoding}. (default: true)
	 */
	automaticColorAdjustment: boolean;
	/**
	 * Option to enable / disable the automatic resizing of the viewport to changes of the {@link canvas}. (default: true)
	 */
	automaticResizing: boolean;
	/**
	 * The duration used by the beauty rendering to blend in (milliseconds).
	 * The fade is drawn in 16 steps, evenly in time, so it draws 16 frames over this duration
	 * (about 94 ms apart for the default 1500). It ends after the same time as before.
	 */
	beautyRenderBlendingDuration: number;
	/**
	 * The delay after which the beauty rendering starts (milliseconds).
	 */
	beautyRenderDelay: number;
	/**
	 * The clear alpha value of the viewport.
	 * Use this to influence the background appearance of the viewport.
	 */
	clearAlpha: number;
	/**
	 * The clear color value of the viewport. (default: "#e2e2e2ff")
	 * Use this to influence the background appearance of the viewport.
	 */
	clearColor: Color;
	/**
	 * The maximum percentage of height that is still considered for the creation of the contact shadow. (default: 0.25)
	 * The maximum height is equal to the width and height of the ground plane.
	 */
	contactShadowHeight: number;
	/**
	 * Option to enable / disable the contact shadow. (default: true)
	 */
	contactShadowVisibility: boolean;
	/**
	 * The blur amount of the contact shadow. (default: 1.5)
	 */
	contactShadowBlur: number;
	/**
	 * The darkness of the contact shadow. (default: 1.5)
	 */
	contactShadowDarkness: number;
	/**
	 * The opacity of the contact shadow. (default: 1)
	 */
	contactShadowOpacity: number;
	/**
	 * The color that is used when no material is specified. (default: #199b9b)
	 */
	defaultMaterialColor: Color;
	/**
	 * Option to enable / disable the AR (Augmented Reality) functionality for this viewport. (default: true)
	 * This setting is used purely for UI purposes, it does not have any influence on the viewport itself.
	 */
	enableAR: boolean;
	/**
	 * The environment map used by the viewport.
	 * You can either use the HDR maps at `ENVIRONMENT_MAP` or the LDR legacy maps at `ENVIRONMENT_MAP_CUBE`.
	 * Additionally, you can specify your own maps. For HDR maps, provide a link to a .hdr file, for LDR provide the folder where the six cube map images are located.
	 */
	environmentMap: string | string[];
	/**
	 * Uses the analytic approximation of the environment reflection term (DFG) from older three.js versions instead of the lookup table. Polished metal gets slightly brighter, matching renderers on older three.js. Independent of `environmentMapPbrMode`. In the `LEGACY` PBR mode it has no effect, because that mode already uses it. (default: false) Applying settings sets false.
	 */
	environmentMapAnalyticDfg: boolean;
	/**
	 * Option to set the environment map as the background of the viewport. (default: false)
	 */
	environmentMapAsBackground: boolean;
	/**
	 * The amount of which the environment map is blurred. (default: 0)
	 */
	environmentMapBlurriness: number;
	/**
	 * How the blurred levels of HDR environment maps are prefiltered. `GGX` (default) uses the GGX importance sampling of current three.js. `GAUSSIAN` uses the Gaussian blur of three.js r160 and older: polished metal on thin, curved parts reflects a slightly brighter environment, matching renderers on older three.js. The sharp level, and so mirror-like surfaces away from edges and gems with roughness 0, are the same in both. Changing it reloads the current environment map. Cube maps of six images are not affected. Applying settings sets `GGX`.
	 */
	environmentMapFiltering: ENVIRONMENT_MAP_FILTERING;
	/**
	 * Option to set the environment map for unlit materials. (default: false)
	 * For unlit materials, which use the three.js MeshBasicMaterial, per default we don't set the environment map to keep the colors as realistic as possible.
	 */
	environmentMapForUnlitMaterials: boolean;
	/**
	 * Scales how much the environment map effects the materials. (default: 1)
	 */
	environmentMapIntensity: number;
	/**
	 * The orientation of custom .hdr environment maps. `LEGACY` keeps the orientation of earlier Viewer versions, a quarter turn around the vertical axis off from three.js. `THREEJS` (engine default) uses the same orientation as three.js and other tools for the same file. Built-in presets are not affected. Applying settings (also with `SESSION_SETTINGS_MODE.NONE`) sets `LEGACY`.
	 */
	environmentMapOrientation: ENVIRONMENT_MAP_ORIENTATION;
	/**
	 * The PBR environment-map shader mode. (engine default: modern) `legacy` is the three.js r162 behavior of earlier Viewer versions. Applying settings (also with `SESSION_SETTINGS_MODE.NONE`) sets `legacy`.
	 */
	environmentMapPbrMode: ENVIRONMENT_MAP_PBR_MODE;
	/**
	 * The environment map resolution that is used for preset cube maps.
	 * @see {@link environmentMap}
	 */
	environmentMapResolution: string;
	/**
	 * The rotation quaternion that is used on the environment map. (default: [0,0,0,1])
	 * The quaternion uses the y-up convention of three.js: a rotation around the y-axis turns the environment around the vertical axis of the scene, for preset (LDR) and .hdr environment maps alike.
	 */
	environmentMapRotation: quat;
	/**
	 * Bends the reflection vector of rough reflections towards the surface normal by roughness² like older three.js versions (r162 and older), instead of roughness⁴. The highlights on polished, thin and curved metal land where renderers on older three.js put them. Independent of `environmentMapPbrMode`. In the `LEGACY` PBR mode it has no effect, because that mode already bends by roughness². (default: false) Applying settings sets false.
	 */
	environmentMapSquaredRoughnessBend: boolean;
	/**
	 * How a ray bends when it leaves a gem. (default: "legacy", the legacy look; applying settings sets "legacy")
	 * "legacy" bends it with 1 / refraction index, the look tuned by eye that existing models show.
	 * "physical" bends it with the refraction index (Snell's law), like other physically based gem renderers. Other facets light up, and the stones get slightly brighter.
	 */
	gemExitRefraction: "legacy" | "physical";
	/**
	 * How a gem looks up the environment map. (default: "metal", the legacy look; applying settings sets "metal")
	 * "metal" shows the environment in the same direction as the polished metal next to the gem.
	 * "mirrored" looks up the outer reflection at the opposite direction and negates the vertical component (world z) of every lookup for light leaving the gem. The gem then shows the environment mirrored compared with the metal, as other gem renderers do, and other facets light up. On an environment that differs between top and bottom (sky above, floor below), the gem shows the floor where the sky is expected.
	 */
	gemEnvironmentMapLookup: "metal" | "mirrored";
	/**
	 * How a gem finds the point and facet where a ray leaves the stone. (default: "legacy", the legacy look; applying settings sets "legacy")
	 * "legacy": two plane steps, normal of the last plane kept (the legacy look).
	 * "reference": two plane steps, then the facet normal is read again at the hit point, as other gem renderers do; more facets get dark.
	 * "exact": eight plane steps, closer to the exact exit point, more texture reads per bounce.
	 * Only has an effect with plane tracing (`gemTracing` "facets" with half-float normal maps).
	 */
	gemExitPointSearch: "legacy" | "reference" | "exact";
	/**
	 * How a gem splits white light into colours. (default: "path", the legacy look; applying settings sets "path")
	 * "path": each colour channel traces its own path with its own refraction index, along the whole path inside the stone.
	 * "exit": one path with one refraction index for all colours; the colours split only where the light leaves the stone, by a fraction of the material's `dispersion` (a quarter for red and blue, in opposite directions, so about ±0.01 for diamond). Traces one path instead of three.
	 * Only has an effect for gems with a `dispersion` other than 0.
	 */
	gemDispersionMode: "path" | "exit";
	/**
	 * How light is weighted inside gems. (default: "legacy", the legacy look; applying settings sets "legacy")
	 * "legacy" uses Schlick Fresnel weights, and after the last bounce the rest of the light always continues along the reflected direction.
	 * "lossy" uses Fresnel weights from an approximation of the environment BRDF at roughness 0. Less light is carried on at every bounce than in "legacy", light may already leave at the first inner hit, and after the last bounce only totally reflected light continues, along its unreflected direction. Other facets light up and the stones get slightly darker. It replaces the weights of `physicalGemFresnel`.
	 */
	gemInternalLight: "legacy" | "lossy";
	/**
	 * Which lights shade gems. (engine default: "environment"; applying settings, also with `SESSION_SETTINGS_MODE.NONE`, sets "all")
	 * "all" evaluates the point, spot, directional and rect-area lights, the ambient and hemisphere lights and the environment map on every surface the ray hits.
	 * "firstSurface" evaluates the point, spot, directional and rect-area lights on the first surface only and uses the environment and ambient light for the internal bounces, which cuts the shader cost.
	 * "environment" ignores all scene lights (including ambient and hemisphere lights): the environment map is the only light on the first surface and the internal bounces.
	 */
	gemLighting: "all" | "firstSurface" | "environment";
	/**
	 * Whether light leaving gems shows the opaque scene behind them, such as prongs, bezels and the band, refracted in screen space. (default: false, the legacy look; applying settings sets false)
	 * Without it, the light leaving a stone only shows the environment map. Other gems, transparent objects and the background color behind a stone are not part of the scene it shows; there the environment map is used as before. With `environmentMapAsBackground`, the visible background is refracted like the scene.
	 * The opaque scene is drawn a second time per frame (three.js's transmission pass), and the gems are drawn after the opaque objects and before all other transparent objects. Has no effect on mobile devices.
	 */
	gemSceneRefraction: boolean;
	/**
	 * Factor on the environment reflections that gems trace, on top of `environmentMapIntensity`. Must be 0 or larger. (engine default: 1.2; applying settings, also with `SESSION_SETTINGS_MODE.NONE`, sets 1)
	 * It applies to all gems, also to gems whose material has its own environment map. Use it to match the brightness of the stones to the rest of the scene for a given environment map.
	 */
	gemEnvironmentMapIntensity: number;
	/**
	 * Environment map for gem materials: a map from `ENVIRONMENT_MAP` or `ENVIRONMENT_MAP_CUBE`, an .hdr URL,
	 * or the six-image cube map folder or URL array, the same inputs as `environmentMap`.
	 * Every gem material uses it unless the material has its own `envMap`.
	 * Metal, other materials and the background keep `environmentMap`.
	 * With any `materialOverrideType` set (also `MATERIAL_TYPE.GEM`), gems are not drawn with the gem shader, so it has no effect there.
	 * If the map fails to load, an error is logged, the previous gem map stays and `gemEnvironmentMap` returns it again.
	 * (default: undefined, gems use `environmentMap` as before; applying settings sets undefined)
	 */
	gemEnvironmentMap: string | string[] | undefined;
	/**
	 * Rotation quaternion of `gemEnvironmentMap`, y-up like `environmentMapRotation`
	 * and independent of it. `environmentMapOrientation` applies to a custom .hdr gem map
	 * the same way as to the viewport map. No effect without `gemEnvironmentMap`.
	 * Gems with their own `envMap` keep following `environmentMapRotation`.
	 * (default: [0,0,0,1]; applying settings sets [0,0,0,1])
	 */
	gemEnvironmentMapRotation: quat;
	/**
	 * Whether gems clamp their traced colors at 1 when no post-processing effect renders the scene into an HDR buffer. (engine default: false; applying settings, also with `SESSION_SETTINGS_MODE.NONE`, sets true)
	 * With the clamp, stones never reach white after tone mapping in viewports without effects. Set it to false to let the highlights of the stones reach white there as well. With `hdr` and at least one effect the colors are never clamped.
	 */
	gemClampColor: boolean;
	/**
	 * The resolution per cube face of the map that captures the facets of a gem. Allowed values are 256, 512 and 1024. (engine default: 512; applying settings, also with `SESSION_SETTINGS_MODE.NONE`, sets 1024)
	 * Used for gems whose material does not set `normalMapResolution`. Changing it captures the facet maps of the gems already in the scene again.
	 */
	gemNormalMapResolution: number;
	/**
	 * How light is traced inside gems. (engine default: "facets"; applying settings, also with `SESSION_SETTINGS_MODE.NONE`, sets "sphere")
	 * "facets" traces against the facet planes of the stone and uses the full inverse of the model matrix for the camera position, which is more accurate and correct for scaled stones; it is only used if the device supports it, otherwise sphere tracing is used.
	 * Changing it captures the facet maps of the gems already in the scene again.
	 */
	gemTracing: "sphere" | "facets";
	/**
	 * The color of the grid.
	 */
	gridColor: Color;
	/**
	 * Option to enable / disable the grid. (default: false)
	 */
	gridVisibility: boolean;
	/**
	 * The color of the ground plane. (default: "#636363ff")
	 */
	groundPlaneColor: Color;
	/**
	 * The color of the ground plane shadow.
	 */
	groundPlaneShadowColor: Color;
	/**
	 * Option to enable / disable the ground plane shadow. (default: false)
	 */
	groundPlaneShadowVisibility: boolean;
	/**
	 * Option to enable / disable the ground plane. (default: false)
	 */
	groundPlaneVisibility: boolean;
	/**
	 * Option to enable / disable lights. (default: true)
	 */
	lights: boolean;
	/**
	 * Option to load the default cameras when the viewport is created. (default: true)
	 * This will create 6 orthographic cameras (top, bottom, left, right, front, back).
	 */
	loadDefaultCameras: boolean;
	/**
	 * The type of material that is used as an override for all materials in the scene.
	 * This can be used to enforce a specific material type for all materials in the scene.
	 *
	 * As point and line materials are not supported by all three.js materials, the override will be ignored for these materials.
	 *
	 * If no override is set, the materials will be used as they are.
	 */
	materialOverrideType: MATERIAL_TYPE | undefined;
	/**
	 * Largest drawing buffer, in physical pixels.
	 * The CSS size of the viewport may be larger; the buffer is scaled down to fit.
	 * devicePixelRatio is applied before this cap.
	 * The cap is turned to the view: its long side limits the long side of the view,
	 * so 1920×1080 also allows a portrait buffer of 1080×1920.
	 * Engine default: 2560×1440 on desktop, 1920×1080 on mobile.
	 *
	 * The value is the one for the current device. Settings (7.1) don't store the value; applying settings
	 * (also with `SESSION_SETTINGS_MODE.NONE`) sets it to 1920×1080 on desktop and on mobile.
	 */
	maximumRenderingSize: {width: number; height: number};
	/**
	 * The encoding that is used for the output texture. (default: TEXTURE_ENCODING.SRGB)
	 * This is the texture that is rendered to the screen.
	 *
	 * @see {@link textureEncoding}
	 */
	outputEncoding: TEXTURE_ENCODING;
	/**
	 * Uses physically based dispersion for gem materials: the refraction index of a gem is its mid-spectrum (D line) value, its dispersion is n(G line) − n(B line) (diamond 0.044), and blue light bends most, at entry and exit of the stone. When false, the legacy dispersion is kept, as in 3.23. (engine default: true; settings (7.1) don't store the value, and applying settings, also with `SESSION_SETTINGS_MODE.NONE`, sets false)
	 */
	physicalGemDispersion: boolean;
	/**
	 * Uses the physical Fresnel weights for the light inside gems: at every facet the light hits from inside, the share 1 − reflectance leaves the stone and the rest keeps bouncing, so most light leaves at the first facet it can pass. This gives larger, calmer facet patterns. When false, the legacy look is kept (engine default: true; applying settings, also with `SESSION_SETTINGS_MODE.NONE`, sets false), where only the share of the reflectance leaves and the facet patterns are finer.
	 */
	physicalGemFresnel: boolean;
	/**
	 * Option to enable / disable the physically correct lights. (default: true)
	 */
	physicallyCorrectLights: boolean;
	/**
	 * The point size that is used for rendering point data.
	 */
	pointSize: number;
	/**
	 * Optional callback that is called after the rendering of the scene.
	 */
	postRenderingCallback?: (
		renderer: THREE.WebGLRenderer,
		scene: THREE.Scene,
		camera: THREE.Camera,
	) => void;
	/**
	 * Optional callback that is called before the rendering of the scene.
	 */
	preRenderingCallback?: (renderer: THREE.WebGLRenderer) => void;
	/**
	 * The scene state of the viewport: whether the scene changes from frame
	 * to frame by itself (an animation, object controls, continuous
	 * rendering), and per channel the time at which the viewport last
	 * applied a change (`revisions`). A new object per read.
	 * `EVENTTYPE_VIEWPORT.SCENE_STATE_CHANGED` is sent when `static` or
	 * `reasons` change.
	 */
	readonly sceneState: ISceneState;
	/**
	 * The loading progress of the viewport: `progress` is between 0 and 1 and
	 * never goes down within one load. `phase`, `done` and `total` tell which
	 * step runs (see `LOADING_PHASE`). A load starts when the viewport is
	 * created or hidden again and ends when it is shown (progress 1).
	 * It counts the sessions the viewport shows. Only the load until the
	 * viewport is shown counts; the value can be 1 early or stay low and jump
	 * to 1, see `ILoadingProgress`.
	 * `EVENTTYPE_VIEWPORT.LOADING_PROGRESS` is sent when the value changes, at
	 * most once per animation frame, plus the final event before
	 * `VIEWPORT_VISIBLE`.
	 * The object is a snapshot that is replaced on each change; read the
	 * property again or listen to `LOADING_PROGRESS`.
	 */
	readonly loadingProgress: ILoadingProgress;
	/**
	 * How the shadow of a light is filtered. (default: "smooth"; applying settings sets "smooth")
	 * "smooth": the shadow edge is smoothed (3×3 filter, 16 shadow-map reads per pixel).
	 * "hard": one shadow-map read per pixel, like plain three.js. The shadow edge is aliased, and
	 * {@link softShadows} has no effect. The shader programs are smaller and faster to compile.
	 * Changing it rebuilds the shader programs once. No effect when {@link shadows} is off.
	 */
	shadowFilter: "smooth" | "hard";
	/**
	 * Option to enable / disable rendering of shadows. (default: true)
	 */
	shadows: boolean;
	/**
	 * Option to show / hide the viewport.
	 * This will disable rendering, and hide the canvas behind the logo.
	 * Using this setting especially makes sense with `VISIBILITY_MODE.MANUAL` where you can decide at what point you first want to show the scene.
	 */
	show: boolean;
	/**
	 * Option to show / hide rendering statistics overlayed to the viewport. (default: false)
	 */
	showStatistics: boolean;
	/**
	 * Option if the soft shadows should be rendered when the camera is not moving. (default: true)
	 */
	softShadows: boolean;
	/**
	 * Whether soft shadows are drawn while the camera moves. (default: true) Applying settings sets true.
	 * false: frames drawn while the camera moves show hard shadows. After the camera stopped, the soft
	 * shadows fade in as before ({@link beautyRenderDelay}, {@link beautyRenderBlendingDuration}).
	 * The camera moves from `CAMERA_START` until the beauty rendering starts, which covers user
	 * interaction, camera animations and autorotation. Other changes keep the usual look.
	 * No effect when {@link shadows} or {@link softShadows} is off.
	 */
	softShadowsWhileMoving: boolean;
	/**
	 * The encoding that is used for textures. (default: TEXTURE_ENCODING.SRGB)
	 *
	 * @see {@link outputEncoding}
	 */
	textureEncoding: TEXTURE_ENCODING;
	/**
	 * Some of the three.js core objects so that you are free to use and adjust them yourself.
	 *
	 * Please note that the camera will be replaced when you change it via the API.
	 * The same goes for the children in the scene tree that are auto-generated and properties of the renderer that are adjusted internally.
	 */
	threeJsCoreObjects: {
		scene: THREE.Scene;
		renderer: THREE.WebGLRenderer;
		camera: THREE.Camera;
	};
	/**
	 * The tone mapping that is used, e.g. TONE_MAPPING.ACES_FILMIC, TONE_MAPPING.AGX or TONE_MAPPING.NEUTRAL. (default: TONE_MAPPING.ACES_FILMIC)
	 */
	toneMapping: TONE_MAPPING;
	/**
	 * The intensity of the tone mapping.
	 */
	toneMappingExposure: number;
	/**
	 * The type of rendering of this viewport.
	 */
	type: RENDERER_TYPE;
	/**
	 * A possibility to visualize the attributes of the scene in any way you want.
	 * Please have a look at the {@link https://help.shapediver.com/doc/Attribute-Visualization.1856733198.html|help desk} documentation for more information.
	 *
	 * Provide a callback that transforms a {@link ISDTFItemData} to a {@link ISDTFAttributeVisualizationData}.
	 * The {@link ISDTFOverview} provides general information like min and max values for numbers or the available options for strings.
	 */
	visualizeAttributes:
		| ((
				overview: ISDTFOverview,
				itemData?: ISDTFItemData,
		  ) => ISDTFAttributeVisualizationData)
		| undefined;

	// #endregion Properties (60)

	// #region Public Methods (41)

	/**
	 * Add an event listener that receives all canvas events.
	 *
	 * @param listener The listener that is called when the events occur.
	 */
	addCanvasEventListener(listener: IDomEventListener): string;
	/**
	 * Add a flag for this viewport. Adding/removing flags allows to influence the render loop.
	 * If you want to stop this again call {@link removeFlag} with the returned token.
	 */
	addFlag(flag: FLAG_TYPE): string;
	/**
	 * Add a token to the list of restricted canvas listener tokens.
	 * This can be used to restrict events for a viewport.
	 * Only listeners with a token in this list will receive events (if there is at least one item in the list).
	 *
	 * @param token
	 */
	addRestrictedCanvasListenerToken(token: string): void;
	/**
	 * Apply the settings of a viewport manually. You can get the settings via {@link getViewportSettings}.
	 * You can choose which sections will be applied, by default they are all set to false.
	 * Applying settings sets the rendering options that settings don't store (for example `postProcessing.hdr`, `accumulationFrames`, the gem options) back to their 3.23 values, for the sections that are applied.
	 *
	 * @param settings
	 * @param sections
	 *
	 * @throws `ShapeDiverViewerError`
	 */
	applyViewportSettings(
		settings: ISettings,
		sections?: {
			ar?: boolean | undefined;
			scene?: boolean | undefined;
			camera?: boolean | undefined;
			light?: boolean | undefined;
			environment?: boolean | undefined;
			general?: boolean | undefined;
			postprocessing?: boolean | undefined;
		},
	): Promise<void>;
	/**
	 * Assign the camera with the specified id to the viewport.
	 * This will make the given camera the current one.
	 *
	 * @see {@link camera}
	 *
	 * @param id The id of the camera.
	 */
	assignCamera(id: string): boolean;
	/**
	 * Assign the light scene with the current id to the viewport.
	 * This will make the given light scene the current one.
	 *
	 * @see {@link lightScene}
	 *
	 * @param id The id of the light scene.
	 */
	assignLightScene(id: string): boolean;
	/**
	 * Closes the viewport and will remove all traces of the canvas element.
	 */
	close(): Promise<void>;
	/**
	 * Continue the rendering of the scene.
	 * Can be used with {@link pauseRendering} to continue/pause the rendering at will.
	 *
	 * @see {@link pauseRendering}
	 */
	continueRendering(): void;
	/**
	 * Convert the given 3D position to different 2D coordinates of HTML Elements.
	 * If the point is hidden by geometry, the hidden property will be set to true.
	 *
	 * The returned coordinates all have their origin in the top left corner of the element.
	 * For container, the position is relative to the canvas element.
	 * For client, the position is relative to the canvas element, including the results of {@link https://developer.mozilla.org/en-US/docs/Web/API/Element/getBoundingClientRect|getBoundingClientRect}.
	 * For page, the position is relative to the whole page.
	 *
	 * @param p
	 */
	convert3Dto2D(p: vec3): IConvert3Dto2DResult;
	/**
	 * Convert the current visible elements (or just from the node specified) in the viewport into a glTF file.
	 *
	 * The ground plane and grid will not be included, as well as additionally added data that was added to the scene other than through a `GeometryData` property.
	 *
	 * @param node Optional node to provide to transform into a glTF. (default: scene tree)
	 * @param convertForAR Option to convert the scene for AR. In this case some specific use cases are target to ensure the best AR performance. (default: false)
	 *
	 * @throws `ShapeDiverViewerError`
	 */
	convertToGlTF(node?: ITreeNode, convertForAR?: boolean): Promise<Blob>;
	/**
	 * Create a link / QRCode that can be opened by mobile devices to display in AR.
	 *
	 * As some models might have a different scale then the AR apps (meters), the scaling can be chosen freely {@link arScale}.
	 *
	 * Internally, the scene will first be converted into a glTF. This glTF will be uploaded to our backend and converted into a USDZ to be able to start AR on iOS and Android.
	 *
	 * @param node Optional node to display in AR. (default: scene tree)
	 * @param qrCode Option to receive a QR Code instead of a link (default: true)
	 * @param fallbackUrl Optional fallback url if the link was opened by an unsupported device or an error occurred. If none was provided, the user will be redirected to shapediver.com/app
	 *
	 * @throws `ShapeDiverViewerError`
	 */
	createArSessionLink(
		node?: ITreeNode,
		qrCode?: boolean,
		fallbackUrl?: string,
	): Promise<string>;
	/**
	 * Create a new light scene.
	 * An id can be provided. If not, a unique id will be created.
	 * If the standard option is chosen, the default lights will be added from the start.
	 *
	 * @param properties The properties for the light scene.
	 * @param properties.name The name of the light scene.
	 * @param properties.standard The option to add the standard lights.
	 */
	createLightScene(properties?: {
		name?: string;
		standard?: boolean;
	}): ILightSceneApi;
	/**
	 * Create an orthographic camera.
	 * An id can be provided. If not, a unique id will be created.
	 *
	 * @param id The id of the camera.
	 */
	createOrthographicCamera(id?: string): IOrthographicCameraApi;
	/**
	 * Create a perspective camera.
	 * An id can be provided. If not, a unique id will be created.
	 *
	 * @param id The id of the camera.
	 */
	createPerspectiveCamera(id?: string): IPerspectiveCameraApi;
	/**
	 * Create the {@link ISDTFOverview} for the provided node.
	 * If no node was provided, the scene root is used instead.
	 *
	 * @param node The node for which the overview is created.
	 */
	createSDTFOverview(node: ITreeNode): ISDTFOverview;
	/**
	 * Display an error message on the canvas.
	 *
	 * @param message The message to display.
	 */
	displayErrorMessage(message: string): void;
	/**
	 * Get the complete URL of the current environment map, if it is a single file.
	 * This can be used in case {@link environmentMap} is set to a preset environment map.
	 */
	getEnvironmentMapImageUrl(): string;
	/**
	 * Create a screenshot for the requested type and options.
	 *
	 * @param type The type as string, default is 'image/png'.
	 * @param quality The quality of the screenshot, default is 1.
	 */
	getScreenshot(type?: string, quality?: number): string;
	/**
	 * Create a screenshot once the viewport has settled: the soft-shadow fade and
	 * the frame accumulation ({@link accumulationFrames}) are done. Like {@link getScreenshot},
	 * pending changes are applied first, which starts a new fade.
	 * Stops waiting after the fade duration plus 10 seconds, for example while continuous rendering is on.
	 *
	 * @param type The type as string, default is 'image/png'.
	 * @param quality The quality of the screenshot, default is 1.
	 */
	getSettledScreenshot(type?: string, quality?: number): Promise<string>;
	/**
	 * Create a screenshot for the requested type and options.
	 *
	 * @param type The type as string, default is 'image/png'.
	 * @param quality The quality of the screenshot, default is 1.
	 * @param resolution The resolution of the screenshot, default is the current canvas size.
	 * @param camera The camera that should be used for the screenshot, default is the current camera.
	 * If `initialAutoAdjust` is true on that camera, `zoomTo` runs with duration 0 before the capture and the previous pose is restored afterwards.
	 * An explicit `initialAutoAdjust: false` skips that fit. When the property is omitted, the camera's own `initialAutoAdjust` is used.
	 * @param includeHtml Include HTML elements rendered inside the viewport, such as HTML anchors and text tags. Default is true. Pass false to disable.
	 */
	getScreenshotAdvanced(
		type?: string,
		quality?: number,
		resolution?: {width: number; height: number},
		camera?: OrthographicCameraProperties | PerspectiveCameraProperties,
		includeHtml?: boolean,
	): Promise<string>;
	/**
	 * Get the current settings object of this viewport.
	 * Can be re-applied at a later point with {@link applyViewportSettings}.
	 * The rendering options that only the API sets (settings 7.1 does not store them) are not included,
	 * and re-applying settings resets them to the values of the 3.23 look.
	 */
	getViewportSettings(): ISettings;
	/**
	 * Determines if the current device is a mobile device (or tablet) but still doesn't support to view the content in AR.
	 *
	 * Can be used in combination with {@link viewableInAR} to display a warning to use a different browser
	 * if {@link viewableInAR} is false and {@link isMobileDeviceWithoutBrowserARSupport} is true.
	 *
	 * Reasons for that can be:
	 *  - Firefox on Android
	 *  - Instagram in App browser
	 */
	isMobileDeviceWithoutBrowserARSupport(): boolean;
	/**
	 * Pause the rendering of the scene.
	 * Can be used with {@link continueRendering} to continue/pause the rendering at will.
	 *
	 * @see {@link continueRendering}
	 */
	pauseRendering(): void;
	/**
	 * Calculate the ray that is created by the pointer event and the camera.
	 *
	 * @param event
	 * @returns
	 */
	pointerEventToRay(event: PointerEvent): {origin: vec3; direction: vec3};

	/**
	 * From the provided origin and direction, trace the ray through the scene.
	 * The intersections with GeometryData will be returned including the corresponding nodes, sorted by their smallest distance.
	 *
	 * If you want to raytrace the scene from an interaction with the the canvas,
	 * please use {@link pointerEventToRay} to create a ray first.
	 *
	 * @param origin The origin of the ray.
	 * @param direction The direction of the ray.
	 * @param filterCriteria Optional filter criteria to filter the intersections.
	 */
	raytraceScene(
		origin: vec3,
		direction: vec3,
		filterCriteria?: IIntersectionFilter[],
	): {
		distance: number;
		node: ITreeNode;
		data?: IGeometryData;
		normal?: vec3;
	}[];
	/**
	 * Remove the camera with the specified id and destroys it.
	 * If you remove the current active camera, the rendering will be stopped until a new camera is assigned.
	 *
	 * @param id The id of the camera.
	 */
	removeCamera(id: string): boolean;
	/**
	 * Remove an event listener that received all canvas events.
	 *
	 * @param token The token that was returned by {@link addCanvasEventListener}.
	 */
	removeCanvasEventListener(token: string): boolean;
	/**
	 * Removes the registered flag. Adding/removing flags allows to influence the render loop.
	 *
	 * @param token The token that was returned by {@link addFlag}.
	 */
	removeFlag(token: string): boolean;
	/**
	 * Remove the light scene with the specified id.
	 * If you remove the current active light scene, no lights will be shown.
	 *
	 * @param id The id of the light scene.
	 */
	removeLightScene(id: string): boolean;
	/**
	 * Remove the token from the list of restricted canvas listener tokens.
	 * Only listeners with a token in this list will receive events (if there is at least one item in the list).
	 */
	removeRestrictedCanvasListenerToken(token: string): void;
	/**
	 * Manual call to render the scene.
	 */
	render(): void;
	/**
	 * Delete all current cameras and create our 7 default cameras.
	 *
	 * A perspective one (default) and 6 orthographic ones (top, bottom, left, right, front, back).
	 */
	resetToDefaultCameras(): void;
	/**
	 * If the {@link automaticResizing} is option is set to `false`, this function resizes the Viewport.
	 * @param width The new width of the Viewport.
	 * @param height The new height of the Viewport.
	 */
	resize(width: number, height: number): void;
	/**
	 * Restrict events.
	 * This can be used to disable events for a viewport.
	 *
	 * Example use case: If you don't want to allow mouse wheel events for a specific viewport so that users can scroll past the viewport.
	 *
	 * Be aware that this might cause some issues with the the camera controls if the pointer events are disabled only partially.
	 *
	 * @param allowedListeners
	 */
	restrictEventListeners(allowedListeners: {
		mousewheel?: boolean;
		pointerdown?: boolean;
		pointermove?: boolean;
		pointerup?: boolean;
		pointerout?: boolean;
		keydown?: boolean;
		keyup?: boolean;
		contextmenu?: boolean;
	}): void;
	/**
	 * Update the viewport with the current changes of the complete scene tree.
	 * This carries out preparations for rendering. Call it after doing
	 * direct changes to the scene tree.
	 *
	 * It applies the changes at once and synchronously. Without it, a shown
	 * viewport applies a change with a new version (`node.updateVersion()`)
	 * in its next frame, with the same `VIEWPORT_UPDATED` report. Called
	 * without a new version, the scene state marks everything as changed
	 * (channel `unknown` of {@link sceneState}).
	 */
	update(): void;
	/**
	 * Update the default line material of the viewport.
	 *
	 * @param value The new default line material.
	 */
	updateDefaultLineMaterial(value: MaterialBasicLineData): void;
	/**
	 * Update the default materials of the viewport.
	 *
	 * @param value The new default material.
	 */
	updateDefaultMaterial(value: MaterialStandardData): void;
	/**
	 * Update the default point material of the viewport.
	 *
	 * @param value The new default point material.
	 */
	updateDefaultPointMaterial(value: MaterialPointData): void;
	/**
	 * Update the position of the environment geometry (grid, groundplane, etc) to the current viewport bounding box.
	 * Internally, this functions is called whenever a session is customized,
	 * but if you manually change parts of the scene, it might get necessary to call this function.
	 * Make sure to call {@link update} before, to apply the last changes.
	 */
	updateEnvironmentGeometry(): void;
	/**
	 * Update the material of the given geometry data on the GPU without triggering a full scene tree reconversion.
	 * Use this instead of calling {@link IGeometryData.updateVersion} when only the effect material has changed,
	 * e.g. during hover interactions, to avoid the overhead of reconstructing Three.js objects.
	 *
	 * @param geometryData The geometry data whose material should be updated.
	 * @param node The node whose occurrence of the geometry data changed. Without it, every occurrence
	 * is updated, and only effect materials that apply to all occurrences are shown.
	 */
	updateGeometryData(geometryData: IGeometryData, node?: ITreeNode): void;
	/**
	 * Update the viewport with the current changes of given scene tree node and its descendants.
	 * This carries out preparations for rendering. Call it after doing direct changes to the scene tree.
	 *
	 * @param node The node to update.
	 */
	updateNode(node: ITreeNode): void;
	/**
	 * Update the viewport with the current changes of the given scene tree nodes and their descendants,
	 * as {@link IViewportApi.updateNode} does for each, in order. The material batches are reconciled once
	 * at the end instead of once per node. If one node's update throws, the remaining nodes are not updated,
	 * the batches are still reconciled for the nodes updated so far, and the error is rethrown.
	 * Like {@link IViewportApi.updateNode}, it ignores `suspendSceneUpdates`. A node without a converted object
	 * updates its nearest converted ancestor. Nested calls reconcile once, at the outermost call.
	 * Only this viewport is affected.
	 *
	 * @param nodes The nodes to update.
	 */
	updateNodes(nodes: ITreeNode[]): void;
	/**
	 * Apply the result of {@link IViewportApi.visualizeAttributes} again to the given scene tree nodes and their
	 * descendants. Call it instead of {@link IViewportApi.updateNodes} after the callback, or what it reads, changed.
	 *
	 * Only materials and colors are updated. A given node gets a full {@link IViewportApi.updateNode} instead when a
	 * node in its subtree has changes not applied yet (data, transformation, visibility, children) or geometry not
	 * converted yet, when the callback returns a different matrix or none was applied before, or when GPU instancing
	 * of an item would change. All given nodes do when `type` is not `RENDERER_TYPE.ATTRIBUTES` or when it is called
	 * during a viewport update. Nothing is updated when the renderer type or GPU instancing changed and `update` has
	 * not run since: that update applies the callback to every node.
	 * Matrices are not read here: a transformation matrix changed in place, without the node's methods, is drawn after
	 * the next {@link IViewportApi.updateNode}, {@link IViewportApi.updateNodes} or {@link IViewportApi.update}.
	 * The material batches are reconciled once; nested calls reconcile at the outermost call.
	 * Like {@link IViewportApi.updateNodes}, it ignores `suspendSceneUpdates`. Only this viewport is affected.
	 *
	 * @param nodes The nodes to refresh.
	 * @throws A `ShapeDiverViewerValidationError` if an entry is not a scene tree node. Nothing is updated then.
	 */
	updateAttributeVisualization(nodes: ITreeNode[]): void;
	/**
	 * Update the viewport with the current changes in transformation of given scene tree node and its descendants.
	 * This carries out preparations for rendering. Call it after doing direct changes to the scene tree transformations.
	 *
	 * @param node The node to update.
	 */
	updateNodeTransformation(node: ITreeNode): void;
	/**
	 * View the current scene in AR.
	 *
	 * Please check first if the device supports the viewing of models in AR, see {@link viewableInAR}.
	 * As some models might have a different scale then the AR apps (meters), the scaling can be chosen freely {@link arScale}.
	 *
	 * Internally, the scene will first be converted into a glTF. This glTF will be uploaded to our backend to be able to start AR.
	 *
	 * @param node Optional node to display in AR. (default: scene tree)
	 *
	 * @throws `ShapeDiverViewerError`
	 */
	viewInAR(node?: ITreeNode): Promise<void>;
	/**
	 * Determines if the current device supports viewing in AR.
	 *
	 * Can be used in combination with {@link isMobileDeviceWithoutBrowserARSupport} to display a warning to use a different browser
	 * if {@link viewableInAR} is false and {@link isMobileDeviceWithoutBrowserARSupport} is true.
	 */
	viewableInAR(): boolean;

	// #endregion Public Methods (41)
}
