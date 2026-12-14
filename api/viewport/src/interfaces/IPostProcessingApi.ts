import {
	Effect,
	EffectComposer,
	GodRaysManager,
	OutlineManager,
	SelectiveBloomManager,
} from "@shapediver/viewer.rendering-engine.rendering-engine-threejs";
import {
	ANTI_ALIASING_TECHNIQUE,
	type IBloomEffectDefinition,
	type IChromaticAberrationEffectDefinition,
	type IDepthOfFieldEffectDefinition,
	type IDotScreenEffectDefinition,
	type IGodRaysEffectDefinition,
	type IGridEffectDefinition,
	type IHBAOEffectDefinition,
	type IHueSaturationEffectDefinition,
	type INoiseEffectDefinition,
	type IOutlineEffectDefinition,
	type IPixelationEffectDefinition,
	type IPostProcessingEffectDefinition,
	type IPostProcessingEffectsArray,
	type IScanlineEffectDefinition,
	type ISelectiveBloomEffectDefinition,
	type ISepiaEffectDefinition,
	type ISSAOEffectDefinition,
	type ISSREffectDefinition,
	type ITiltShiftEffectDefinition,
	type IVignetteEffectDefinition,
	POST_PROCESSING_EFFECT_TYPE,
} from "@shapediver/viewer.shared.types";

export interface IPostProcessingApi {
	// #region Properties (9)

	/**
	 * The effect composer that is used internally for the rendering of the postprocessing effects.
	 * In combination with {@link manualPostProcessing} you can adjust the effects and passes yourself.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 */
	readonly effectComposer: EffectComposer | undefined;

	/**
	 * Whether the SMAA or FXAA pass of {@link antiAliasingTechnique} also runs on the averaged still image of `IViewportApi.accumulationMode` "hdr", once it holds two or more frames. (default: true) Applying settings sets true.
	 *
	 * With false, the jittered frames are the only anti-aliasing of the still image, which keeps fine detail (facet edges, small highlights) sharper.
	 * The first frame and the frames drawn while the camera moves are still anti-aliased.
	 * No effect with other accumulation modes, and none while an HBAO/SSAO effect in the "composite" mode or an outline effect is active: they are drawn after the averaging from the last frame alone and keep the anti-aliasing.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 */
	antiAliasingOnAccumulation: boolean;

	/**
	 * Blends each frame drawn while the camera moves with the reprojected previous frame (temporal anti-aliasing). (default: false, the legacy look) Applying settings sets false.
	 *
	 * Noise that changes per frame (screen-space reflections, ambient occlusion) and edge crawl are averaged over time; the image is slightly softer in motion.
	 * After the camera stops, the first frames of the HDR mean of the still frames (`IViewportApi.accumulationMode` "hdr") are cross-faded from the filtered image; the settled image is not changed.
	 * Frames in which the scene itself moves (animations, object rotation) are not filtered.
	 * Needs post-processing. With `antiAliasingTechnique` "ssaa" it only takes effect when a screen-space reflection or a background-masked bloom is on.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 */
	temporalAntiAliasing: boolean;

	/**
	 * Like {@link temporalAntiAliasing}, for mobile devices. (default: false) Applying settings sets false.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 */
	temporalAntiAliasingMobile: boolean;

	/**
	 * Defines the anti-aliasing technique that is used when the post-processing is active. (default: ANTI_ALIASING_TECHNIQUE.SSAA)
	 *
	 * The various anti-aliasing technique have an impact on the performance and the rendering quality.
	 * The order is as follows: NONE -> FXAA -> SMAA -> SSAA
	 * (lowest to highest quality, fastest to slowest performance)
	 *
	 * For the SSAA approach please see {@link ssaaSampleLevel}.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 */
	antiAliasingTechnique: ANTI_ALIASING_TECHNIQUE;
	/**
	 * Defines the anti-aliasing technique that is used when the post-processing is active on mobile. (default: ANTI_ALIASING_TECHNIQUE.FXAA)
	 *
	 * The various anti-aliasing technique have an impact on the performance and the rendering quality.
	 * The order is as follows: NONE -> FXAA -> SMAA -> SSAA
	 * (lowest to highest quality, fastest to slowest performance)
	 *
	 * For the SSAA approach please see {@link ssaaSampleLevel}.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 */
	antiAliasingTechniqueMobile: ANTI_ALIASING_TECHNIQUE;
	/**
	 * If the post-processing effects should be enabled on mobile. (default: true)
	 *
	 * As some post-processing effects greatly effect the rendering performance it might make sense to not use post-processing on mobile device.
	 * This will ensure that the rendering on mobile devices is still fluid, while providing the best results on desktop.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 */
	enablePostProcessingOnMobile: boolean;
	/**
	 * Render the post-processing effects in half-float (HDR) buffers. (default: false)
	 *
	 * With HDR, colors brighter than white survive until tone mapping.
	 * Recommended setup: tone mapping `TONE_MAPPING.NEUTRAL` (or AGX), exposure 1, and bloom with `highlightsOnly: true`, so only highlights brighter than white glow.
	 * Devices that can't render to half-float buffers fall back to 8-bit buffers.
	 *
	 * Changing this value replaces the {@link effectComposer}. With {@link manualPostProcessing}, set it before adding your own passes.
	 *
	 * This setting is not stored in the viewer settings. Applying settings sets false.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 */
	hdr: boolean;
	/**
	 * Access to all currently added god ray effects via token.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 *
	 * @see addEffect
	 * @see updateEffect
	 * @see removeEffect
	 */
	godRaysEffects: {
		[key: string]: GodRaysManager;
	};

	/**
	 * By setting this option to `true` you can manually work on the postprocessing pipeline.
	 * All current effects and passes are removed from the EffectComposer and you can start from scratch.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 *
	 * @see effectComposer
	 */
	manualPostProcessing: boolean;
	/**
	 * Access to all currently added outline effects via token.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 *
	 * @see addEffect
	 * @see updateEffect
	 * @see removeEffect
	 */
	outlineEffects: {
		[key: string]: OutlineManager;
	};

	/**
	 * Access to all currently added selective bloom effects via token.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 *
	 * @see addEffect
	 * @see updateEffect
	 * @see removeEffect
	 */
	selectiveBloomEffects: {
		[key: string]: SelectiveBloomManager;
	};

	/**
	 * The number of samples that are taken in the Supersample Anti-Aliasing Render Pass.
	 * Specified as n, where the number of samples is 2^n, so sampleLevel = 4, is 2^4 samples, 16. (default: 4)
	 *
	 * Only works with {@link ANTI_ALIASING_TECHNIQUE.SSAA}.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 */
	ssaaSampleLevel: number;

	// #endregion Properties (9)

	// #region Public Methods (24)

	addEffect(definition: IBloomEffectDefinition): string;
	addEffect(definition: IChromaticAberrationEffectDefinition): string;
	addEffect(definition: IDepthOfFieldEffectDefinition): string;
	addEffect(definition: IDotScreenEffectDefinition): string;
	addEffect(definition: IGodRaysEffectDefinition): string;
	addEffect(definition: IGridEffectDefinition): string;
	addEffect(definition: IHBAOEffectDefinition): string;
	addEffect(definition: IHueSaturationEffectDefinition): string;
	addEffect(definition: INoiseEffectDefinition): string;
	addEffect(definition: IOutlineEffectDefinition): string;
	addEffect(definition: IPixelationEffectDefinition): string;
	addEffect(definition: ISSAOEffectDefinition): string;
	addEffect(definition: ISSREffectDefinition): string;
	addEffect(definition: IScanlineEffectDefinition): string;
	addEffect(definition: ISelectiveBloomEffectDefinition): string;
	addEffect(definition: ISepiaEffectDefinition): string;
	addEffect(definition: ITiltShiftEffectDefinition): string;
	addEffect(definition: IVignetteEffectDefinition): string;
	/**
	 * Add an effect to the postprocessing pipeline.
	 * A token is return which identifies this effect when using other API functions.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 *
	 * @param definition
	 * @param token Optional token that can be used to identify the effect in other API functions.
	 *
	 * @see updateEffect
	 * @see removeEffect
	 */
	addEffect(
		definition: IPostProcessingEffectDefinition,
		token?: string,
	): string;
	/**
	 * Get the default settings of an effect by their type.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 *
	 * @param type
	 */
	getDefaultEffectProperties(type: POST_PROCESSING_EFFECT_TYPE): unknown;
	/**
	 * Get the effect that was created with the specified token.
	 * This functions returns the Effect-Classes as used by the postprocessing package.
	 *
	 * Returns `undefined` if no effect is built for the token: the effect is
	 * skipped on this device (for example screen-space reflections on mobile
	 * without `enableOnMobile`, or HBAO and SSAO on WebGL 1), the post-processing
	 * passes are not built (before the scene has content, on mobile with
	 * `enablePostProcessingOnMobile` set to false, or with
	 * {@link manualPostProcessing}), or the token is unknown. This also holds
	 * when the switch is changed at runtime: the effects built before are
	 * disposed, and built again when the post-processing is turned back on.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 *
	 * @param token
	 */
	getEffect(token: string): Effect | undefined;
	/**
	 * Get all currently specified effects in a dictionary with the token as a key and
	 * the type as a value. This includes effects that were skipped on this device,
	 * for which {@link getEffect} returns `undefined`.
	 */
	getEffectTokens(): {[key: string]: POST_PROCESSING_EFFECT_TYPE};
	/**
	 * Get a description of the post-processing effects that are current applied.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 */
	getPostProcessingEffectsArray(): IPostProcessingEffectsArray;
	/**
	 * Remove an effect of the postprocessing pipeline.
	 * Use the token that was generated by the {@link addEffect}-function.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 *
	 * @param token
	 *
	 * @see addEffect
	 * @see updateEffect
	 */
	removeEffect(token: string): boolean;
	/**
	 * Update an effect of the postprocessing pipeline with the specified token and definition.
	 * Use the token that was generated by the {@link addEffect}-function.
	 *
	 * Note: The post-processing API is still WIP. Breaking changes are to be expected.
	 *
	 * @param token
	 * @param definition
	 *
	 * @see addEffect
	 * @see removeEffect
	 */
	updateEffect(
		token: string,
		definition: IPostProcessingEffectDefinition,
	): void;

	// #endregion Public Methods (24)
}
