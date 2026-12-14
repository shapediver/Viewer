import {type IManager} from "@shapediver/viewer.rendering-engine.rendering-engine";
import {type ITreeNode} from "@shapediver/viewer.shared.node-tree";
import {
	Converter,
	EventEngine,
	EVENTTYPE,
	type IEvent,
	Logger,
	SettingsEngine,
	SystemInfo,
	UuidGenerator,
} from "@shapediver/viewer.shared.services";
import {
	ANTI_ALIASING_TECHNIQUE,
	FLAG_TYPE,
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
	type ISceneEvent,
	type ISelectiveBloomEffectDefinition,
	type ISepiaEffectDefinition,
	type ISSAOEffectDefinition,
	type ISSREffectDefinition,
	type ITiltShiftEffectDefinition,
	type IVignetteEffectDefinition,
	POST_PROCESSING_EFFECT_TYPE,
	TONE_MAPPING,
} from "@shapediver/viewer.shared.types";
import {vec3} from "gl-matrix";
import {
	BlendFunction,
	BloomEffect,
	ChromaticAberrationEffect,
	CopyPass,
	DepthOfFieldEffect,
	DotScreenEffect,
	Effect,
	EffectComposer,
	EffectPass,
	FXAAEffect,
	GodRaysEffect,
	GridEffect,
	HueSaturationEffect,
	KernelSize,
	NoiseEffect,
	OutlineEffect,
	OverrideMaterialManager,
	Pass,
	PixelationEffect,
	RenderPass,
	ScanlineEffect,
	SelectiveBloomEffect,
	SepiaEffect,
	SMAAEffect,
	SMAAPreset,
	TiltShiftEffect,
	ToneMappingMode,
	VignetteEffect,
	VignetteTechnique,
} from "postprocessing";
import * as THREE from "three";
import {GemMaterial} from "../materials/GemMaterial";
import {RenderingEngine} from "../RenderingEngine";
import {AOEffect} from "./postprocessing/ao/ao/AOEffect";
import {AOShadingPass} from "./postprocessing/ao/ao/AOShadingPass";
import {HBAOEffect} from "./postprocessing/ao/hbao/HBAOEffect";
import {PoissionDenoisePass} from "./postprocessing/ao/poissionDenoise/PoissionDenoisePass";
import {SSAOEffect} from "./postprocessing/ao/ssao/SSAOEffect";
import {BicubicUpscaleEffect} from "./postprocessing/effects/BicubicUpscaleEffect";
import {BackgroundMaskedBloomEffect} from "./postprocessing/effects/bloom/BackgroundMaskedBloomEffect";
import {applyDualFilterBloom} from "./postprocessing/effects/bloom/DualFilterBloom";
import {
	DEFAULT_HIGHLIGHT_LIMIT,
	HighlightBloomEffect,
} from "./postprocessing/effects/bloom/HighlightBloomEffect";
import {ToneMappingEffect} from "./postprocessing/effects/tone-mapping/ToneMappingEffect";
import {GodRaysManager} from "./postprocessing/GodRaysManager";
import {HdrAccumulationPass} from "./postprocessing/HdrAccumulationPass";
import {OutlineManager} from "./postprocessing/OutlineManager";
import {SelectiveBloomManager} from "./postprocessing/SelectiveBloomManager";
import {SSAARenderPass} from "./postprocessing/SSAARenderPass";
import {SSREffect} from "./postprocessing/ssr/SSREffect";
import {
	TemporalAntiAliasingPass,
	type TemporalFrameMode,
} from "./postprocessing/TemporalAntiAliasingPass";
import {GemMaskPass} from "./postprocessing/utils/GemMaskPass";

/**
 * The blend function of a bloom: an explicit one wins; in a half-float (HDR)
 * composer an unset one adds the bloom, because SCREEN removes light from
 * pixels brighter than 1; 8-bit buffers keep the library default SCREEN (the
 * old look).
 */
export const resolveBloomBlendFunction = (
	explicit: BlendFunction | undefined,
	halfFloat: boolean,
): BlendFunction | undefined =>
	explicit ?? (halfFloat ? BlendFunction.ADD : undefined);

/**
 * The SMAA/FXAA pass of the composer. While `skip` returns true it leaves the
 * buffers alone (the way {@link HdrAccumulationPass} does when inactive), so the
 * next pass reads the image the pass would have anti-aliased. `prepare` runs
 * before the pass draws.
 */
class AntiAliasingPass extends EffectPass {
	private _copyPass?: CopyPass;

	constructor(
		camera: THREE.Camera,
		effect: Effect,
		private readonly _skip: () => boolean,
		private readonly _prepare?: () => void,
	) {
		super(camera, effect);
	}

	public dispose(): void {
		this._copyPass?.dispose();
		super.dispose();
	}

	public render(
		renderer: THREE.WebGLRenderer,
		inputBuffer: THREE.WebGLRenderTarget,
		outputBuffer: THREE.WebGLRenderTarget,
		deltaTime?: number,
		stencilTest?: boolean,
	): void {
		if (!this._skip()) {
			this._prepare?.();
			this.needsSwap = true;
			super.render(
				renderer,
				inputBuffer,
				outputBuffer,
				deltaTime,
				stencilTest,
			);
			return;
		}
		this.needsSwap = false;
		// the last pass shows the image (no tone mapping after it)
		if (this.renderToScreen) {
			if (!this._copyPass) {
				this._copyPass = new CopyPass();
				this._copyPass.renderToScreen = true;
				// the precision of the half-float input, as the effect pass reads it
				this._copyPass.initialize(
					renderer,
					false,
					inputBuffer.texture.type,
				);
			}
			this._copyPass.render(renderer, inputBuffer, null);
		}
	}
}

/**
 * SS-10519: what the rendering manager compiles and allocates before the
 * chain is drawn.
 */
export interface IPostProcessingDraws {
	/** The full-screen passes, and whether each draws onto the canvas. */
	passes: {
		scene: THREE.Scene;
		camera: THREE.Camera;
		toScreen: boolean;
		/** Other materials the pass draws with, compiled in its place. */
		extra?: {pass: Pass; materials: THREE.Material[]};
	}[];
	/**
	 * The ambient occlusion normal passes: each mesh with the material it
	 * is drawn with, and the gems of the mask.
	 */
	normals: {
		meshes: Map<THREE.Mesh, THREE.Material>;
		gems: Set<THREE.Mesh>;
		gemMaterial: THREE.Material;
	}[];
	/** The render targets of the chain. */
	renderTargets: THREE.WebGLRenderTarget[];
}

/**
 * How often a frame without a previous frame is drawn again when it stays on
 * screen (SS-10767; six drawings in all). The first drawing has nothing to
 * reflect; each further drawing reflects the one before, so the reflections
 * in reflections settle before the frame is shown or enters a mean. One more
 * drawing alone left the first frame of a still image visibly brighter on
 * metal that reflects metal.
 */
const SSR_SETTLE_DRAWS = 5;

/** SS-10796: the strength of the "sharp" filter's unsharp mask. */
const SHARPNESS = 0.5;

/** Settings 7.1 store only these effect types and properties (8.0 brings the rest). */
const SETTINGS_7_1_EFFECT_PROPERTIES: Partial<
	Record<POST_PROCESSING_EFFECT_TYPE, readonly string[]>
> = {
	[POST_PROCESSING_EFFECT_TYPE.BLOOM]: [
		"blendFunction",
		"intensity",
		"kernelSize",
		"luminanceSmoothing",
		"luminanceThreshold",
		"mipmapBlur",
	],
	[POST_PROCESSING_EFFECT_TYPE.CHROMATIC_ABERRATION]: [
		"blendFunction",
		"modulationOffset",
		"offset",
		"radialModulation",
	],
	[POST_PROCESSING_EFFECT_TYPE.DEPTH_OF_FIELD]: [
		"blendFunction",
		"bokehScale",
		"focusDistance",
		"focusRange",
	],
	[POST_PROCESSING_EFFECT_TYPE.DOT_SCREEN]: [
		"angle",
		"blendFunction",
		"scale",
	],
	[POST_PROCESSING_EFFECT_TYPE.GRID]: ["blendFunction", "scale"],
	[POST_PROCESSING_EFFECT_TYPE.HBAO]: [
		"resolutionScale",
		"spp",
		"distance",
		"distanceIntensity",
		"intensity",
		"color",
		"bias",
		"thickness",
		"iterations",
		"radius",
		"rings",
		"lumaPhi",
		"depthPhi",
		"normalPhi",
		"samples",
	],
	[POST_PROCESSING_EFFECT_TYPE.HUE_SATURATION]: [
		"blendFunction",
		"hue",
		"saturation",
	],
	[POST_PROCESSING_EFFECT_TYPE.NOISE]: ["blendFunction", "premultiply"],
	[POST_PROCESSING_EFFECT_TYPE.PIXELATION]: ["blendFunction", "granularity"],
	[POST_PROCESSING_EFFECT_TYPE.SSAO]: [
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
	[POST_PROCESSING_EFFECT_TYPE.SCANLINE]: ["blendFunction", "density"],
	[POST_PROCESSING_EFFECT_TYPE.SEPIA]: ["blendFunction"],
	[POST_PROCESSING_EFFECT_TYPE.TILT_SHIFT]: [
		"blendFunction",
		"feather",
		"focusArea",
		"kernelSize",
		"offset",
		"rotation",
	],
	[POST_PROCESSING_EFFECT_TYPE.VIGNETTE]: [
		"blendFunction",
		"darkness",
		"offset",
		"technique",
	],
};

export class PostProcessingManager implements IManager {
	// #region Properties (23)

	private readonly _converter: Converter = Converter.instance;
	private readonly _eventEngine: EventEngine = EventEngine.instance;
	private readonly _systemInfo: SystemInfo = SystemInfo.instance;
	private readonly _uuidGenerator: UuidGenerator = UuidGenerator.instance;

	private _antiAliasingOnAccumulation: boolean = true;
	private _antiAliasingTechnique: ANTI_ALIASING_TECHNIQUE =
		ANTI_ALIASING_TECHNIQUE.SMAA;
	private _antiAliasingTechniqueMobile: ANTI_ALIASING_TECHNIQUE =
		ANTI_ALIASING_TECHNIQUE.FXAA;
	private _composer?: EffectComposer;
	private _currentCameraId: string = "";
	private _effectDefinitions: {
		token: string;
		definition: IPostProcessingEffectDefinition;
	}[] = [];
	private _effectPasses?: EffectPass[] = [];
	private _effects: {
		token: string;
		effect: Effect;
	}[] = [];
	private _enablePostProcessingOnMobile: boolean = true;
	// an AO effect in "shading" mode: it is not composited by an effect pass,
	// the materials apply it to their indirect light instead
	private _shadingAOEffect?: {
		token: string;
		effect: AOEffect;
		uniformSpecular: boolean;
	};
	// the screen space reflections, also applied by the materials
	private _ssrEffect?: {token: string; effect: SSREffect};
	private _fxaaEffect?: FXAAEffect;
	private _godRaysManagers: {
		[key: string]: GodRaysManager;
	} = {};
	private _hdr: boolean = false;
	private _hdrAccumulation: boolean = false;
	private _hdrAccumulationActive: boolean = false;
	private _hdrAccumulationPass?: HdrAccumulationPass;
	private _initialized: boolean = false;
	private _lastSize?: {width: number; height: number};
	private readonly _logger: Logger = Logger.instance;
	private _manualPostProcessing: boolean = false;
	private _outlineManagers: {
		[key: string]: OutlineManager;
	} = {};
	private _renderPass?: RenderPass;
	/**
	 * SS-10762: the fraction of the drawing buffer the passes render at.
	 * 1 outside of the frames of a moving camera.
	 */
	private _renderScale = 1;
	/** SS-10762: whether the pass list ends with the bicubic upscale pass. */
	private _hasUpscalePass = false;
	/** SS-10796: the temporal pass the passes were built for. */
	private _temporalMode: "off" | "taa" | "fade" = "off";
	/** SS-10796: the frame being rendered is a single one (a screenshot). */
	private _singleFrame = false;
	private _refreshingInstancedEffectSelections = false;
	private _sceneExtents = 0;
	private _selectiveBloomManagers: {
		[key: string]: SelectiveBloomManager;
	} = {};
	private _smaaEffect?: SMAAEffect;
	private _ssaaRenderPass?: SSAARenderPass;
	private _suspendEffectPassUpdate = false;
	private _temporalAntiAliasing: boolean = false;
	private _temporalAntiAliasingMobile: boolean = false;
	private _temporalAntiAliasingPass?: TemporalAntiAliasingPass;
	/** SS-10872: the gem mask of the temporal filter without an AO mask. */
	private _gemMaskPass?: GemMaskPass;
	private _reflectionNoiseFixed = false;
	private _temporalFramePass?: TemporalAntiAliasingPass;
	private _toneMappingEffect?: ToneMappingEffect;
	private _continuousRenderingToken?: string;

	// #endregion Properties (23)

	// #region Constructors (1)

	constructor(private readonly _renderingEngine: RenderingEngine) {
		this._eventEngine.addListener(
			EVENTTYPE.SCENE.SCENE_BOUNDING_BOX_CHANGE,
			(e: IEvent) => {
				const viewerEvent = <ISceneEvent>e;
				if (viewerEvent.viewportId === this._renderingEngine.id) {
					this._sceneExtents = vec3.distance(
						viewerEvent.boundingBox!.min,
						viewerEvent.boundingBox!.max,
					);
					this.changeEffectPass();
				}
			},
		);
	}

	// #endregion Constructors (1)

	// #region Public Getters And Setters (16)

	/**
	 * Whether the SMAA/FXAA pass also runs on the HDR mean of a still view
	 * (accumulationMode "hdr") once it holds two or more frames. With false
	 * the jittered frames are the only anti-aliasing of the still image; the
	 * first frame and the frames drawn while the camera moves keep the pass,
	 * and so does every frame with a composited AO or an outline effect, which
	 * are drawn after the mean from the last frame alone.
	 */
	public get antiAliasingOnAccumulation(): boolean {
		return this._antiAliasingOnAccumulation;
	}

	public set antiAliasingOnAccumulation(value: boolean) {
		if (this._antiAliasingOnAccumulation !== value) this.recordChange();
		this._antiAliasingOnAccumulation = value;
	}

	public get antiAliasingTechnique(): ANTI_ALIASING_TECHNIQUE {
		return this._antiAliasingTechnique;
	}

	public set antiAliasingTechnique(value: ANTI_ALIASING_TECHNIQUE) {
		if (this._antiAliasingTechnique !== value) this.recordChange();
		this._antiAliasingTechnique = value;
		this.changeEffectPass();
	}

	public get antiAliasingTechniqueMobile(): ANTI_ALIASING_TECHNIQUE {
		return this._antiAliasingTechniqueMobile;
	}

	public set antiAliasingTechniqueMobile(value: ANTI_ALIASING_TECHNIQUE) {
		if (this._antiAliasingTechniqueMobile !== value) this.recordChange();
		this._antiAliasingTechniqueMobile = value;

		// we don't allow SSAA on mobile devices anymore as it is too slow
		if (this._antiAliasingTechniqueMobile === ANTI_ALIASING_TECHNIQUE.SSAA)
			this._antiAliasingTechniqueMobile = ANTI_ALIASING_TECHNIQUE.SMAA;

		this.changeEffectPass();
	}

	public get effectComposer(): EffectComposer | undefined {
		return this._composer;
	}

	public get effects(): {token: string; effect: Effect}[] {
		const shading: {token: string; effect: Effect}[] = [];
		if (this._shadingAOEffect)
			shading.push({
				token: this._shadingAOEffect.token,
				effect: this._shadingAOEffect.effect,
			});
		if (this._ssrEffect) shading.push(this._ssrEffect);
		return shading.length > 0
			? [...this._effects, ...shading]
			: this._effects;
	}

	public get enablePostProcessingOnMobile(): boolean {
		return this._enablePostProcessingOnMobile;
	}

	public set enablePostProcessingOnMobile(value: boolean) {
		const changed = this._enablePostProcessingOnMobile !== value;
		if (changed) this.recordChange();
		this._enablePostProcessingOnMobile = value;
		// clears the built effects when turned off, builds them when turned on
		if (changed && this._systemInfo.isMobile === true)
			this.changeEffectPass();
	}

	public get godRaysManagers(): {
		[key: string]: GodRaysManager;
	} {
		return this._godRaysManagers;
	}

	public get hdr(): boolean {
		return this._hdr;
	}

	public set hdr(value: boolean) {
		if (this._hdr === value) return;
		this.recordChange();
		this._hdr = value;

		const oldComposer = this._composer;
		if (!oldComposer) return;

		// the frame buffer type can't be changed on an existing composer
		oldComposer.dispose();
		this._composer = this.createComposer();
		this._renderingEngine.renderer.autoClear = true;
		if (this._lastSize)
			this.resize(this._lastSize.width, this._lastSize.height);
		this.changeEffectPass();
	}

	/**
	 * Whether still frames are averaged in the HDR buffer, before the
	 * effects and the tone mapping (accumulationMode "hdr").
	 */
	public get hdrAccumulation(): boolean {
		return this._hdrAccumulation;
	}

	public set hdrAccumulation(value: boolean) {
		if (this._hdrAccumulation === value) return;
		this._hdrAccumulation = value;
		this.changeEffectPass();
	}

	/**
	 * Whether the frames rendered with post-processing can be averaged in
	 * the HDR buffer, see {@link beginHdrAccumulation}.
	 */
	public get hdrAccumulationAvailable(): boolean {
		return this._hdrAccumulationPass !== undefined;
	}

	/**
	 * The number of frames in the HDR mean. A rebuild of the passes starts a
	 * new mean, so it can be lower than the number of frames drawn.
	 */
	public get hdrAccumulationCount(): number {
		return this._hdrAccumulationPass?.count ?? 0;
	}

	/**
	 * Adds the frames rendered from now on to the HDR mean, until
	 * {@link endHdrAccumulation}. The effects and the tone mapping then run
	 * on the mean. With `restart`, the next frame starts a new mean.
	 */
	public beginHdrAccumulation(restart: boolean): void {
		this._hdrAccumulationActive = true;
		this._hdrAccumulationPass?.begin(restart);
	}

	/** Renders the following frames on their own again. */
	public endHdrAccumulation(): void {
		this._hdrAccumulationActive = false;
		this._hdrAccumulationPass?.end();
	}

	public get initialized(): boolean {
		return this._initialized;
	}

	/**
	 * Whether the frames drawn while the camera moves are blended with the
	 * reprojected previous frame (SS-10744). False draws every frame on its
	 * own, as before.
	 */
	public get temporalAntiAliasing(): boolean {
		return this._temporalAntiAliasing;
	}

	public set temporalAntiAliasing(value: boolean) {
		if (this._temporalAntiAliasing === value) return;
		this.recordChange();
		this._temporalAntiAliasing = value;
		if (this._systemInfo.isMobile !== true) this.changeEffectPass();
	}

	/** Like {@link temporalAntiAliasing}, for mobile devices. */
	public get temporalAntiAliasingMobile(): boolean {
		return this._temporalAntiAliasingMobile;
	}

	public set temporalAntiAliasingMobile(value: boolean) {
		if (this._temporalAntiAliasingMobile === value) return;
		this.recordChange();
		this._temporalAntiAliasingMobile = value;
		if (this._systemInfo.isMobile === true) this.changeEffectPass();
	}

	/**
	 * Whether the frames rendered with post-processing can be filtered over
	 * time on this device, see {@link beginTemporalFrame}.
	 */
	public get temporalAntiAliasingAvailable(): boolean {
		return this._temporalAntiAliasingPass !== undefined;
	}

	/**
	 * SS-10873: whether the temporal pass only keeps the last moving frame for
	 * the cross-fade after the stop (no filter, so no image to resample).
	 */
	public get temporalFadeOnly(): boolean {
		return this._temporalMode === "fade";
	}

	/** SS-10796: the fraction of the drawing buffer the frames render at. */
	public get renderScale(): number {
		return this._renderScale;
	}

	/**
	 * Filters the frames rendered from now on over time, until
	 * {@link endTemporalFrame}: "moving" for a frame of a moving camera (it is
	 * not jittered), "still" for a frame of the HDR mean after the camera stopped,
	 * which is cross-faded from the filtered image until the mean holds
	 * `fadeFrames` frames. The scene itself must not have moved.
	 */
	public beginTemporalFrame(
		camera: THREE.Camera,
		mode: TemporalFrameMode,
		fadeFrames = 0,
	): void {
		// the pass that began the frame also ends it, even when the passes
		// are rebuilt while the frame is drawn
		this._temporalFramePass = this._temporalAntiAliasingPass;
		this._temporalFramePass?.begin(camera, mode, fadeFrames);
	}

	/** Renders the following frames on their own again. */
	public endTemporalFrame(camera: THREE.Camera): void {
		this._temporalFramePass?.end(camera);
		this._temporalFramePass = undefined;
	}

	/**
	 * Forgets the filtered image of the frames before: a frame that is not
	 * filtered was drawn, or the scene changed.
	 */
	public resetTemporalHistory(): void {
		this._temporalAntiAliasingPass?.reset();
	}

	/**
	 * Whether the picture of the effects differs from frame to frame on a
	 * still scene (SS-10688). Ambient occlusion varies its noise per frame,
	 * reflections read the previous frame, the noise effect is random and a
	 * pulsing outline depends on time. Manual passes are treated as changing.
	 * Bloom, outline, vignette, colour adjustments and the like draw the same
	 * picture every frame.
	 */
	public get effectsChangeBetweenFrames(): boolean {
		return (
			this._manualPostProcessing ||
			this._effectDefinitions.some(({definition}) => {
				switch (definition.type) {
					case POST_PROCESSING_EFFECT_TYPE.BLOOM:
					case POST_PROCESSING_EFFECT_TYPE.CHROMATIC_ABERRATION:
					case POST_PROCESSING_EFFECT_TYPE.DEPTH_OF_FIELD:
					case POST_PROCESSING_EFFECT_TYPE.DOT_SCREEN:
					case POST_PROCESSING_EFFECT_TYPE.GOD_RAYS:
					case POST_PROCESSING_EFFECT_TYPE.GRID:
					case POST_PROCESSING_EFFECT_TYPE.HUE_SATURATION:
					case POST_PROCESSING_EFFECT_TYPE.PIXELATION:
					case POST_PROCESSING_EFFECT_TYPE.SCANLINE:
					case POST_PROCESSING_EFFECT_TYPE.SELECTIVE_BLOOM:
					case POST_PROCESSING_EFFECT_TYPE.SEPIA:
					case POST_PROCESSING_EFFECT_TYPE.TILT_SHIFT:
					case POST_PROCESSING_EFFECT_TYPE.VIGNETTE:
						return false;
					case POST_PROCESSING_EFFECT_TYPE.OUTLINE:
						return (
							((<IOutlineEffectDefinition>definition).properties
								?.pulseSpeed || 0) > 0
						);
					case POST_PROCESSING_EFFECT_TYPE.HBAO:
					case POST_PROCESSING_EFFECT_TYPE.SSAO:
					case POST_PROCESSING_EFFECT_TYPE.SSR:
					case POST_PROCESSING_EFFECT_TYPE.NOISE:
					default:
						return true;
				}
			})
		);
	}

	public get manualPostProcessing(): boolean {
		return this._manualPostProcessing;
	}

	public set manualPostProcessing(value: boolean) {
		const changed = this._manualPostProcessing !== value;
		if (changed) this.recordChange();
		this._manualPostProcessing = value;
		if (this._composer && this._manualPostProcessing === true) {
			// the passes built so far are ours, later ones are the user's
			if (changed)
				for (let i = 0; i < this._composer.passes.length; i++)
					this._composer.passes[i].dispose();
			this._composer.removeAllPasses();
			this._hdrAccumulationPass?.dispose();
			this._hdrAccumulationPass = undefined;
			this._temporalAntiAliasingPass?.dispose();
			this._temporalAntiAliasingPass = undefined;
			this._gemMaskPass?.dispose();
			this._gemMaskPass = undefined;
			this._renderingEngine.materialLoader.setScreenSpaceAmbientOcclusion(
				false,
			);
			this._renderingEngine.materialLoader.setScreenSpaceReflections(
				false,
			);
		}
		// clears the built effects when turned on, builds them when turned off
		if (changed) this.changeEffectPass();
	}

	public get outlineManagers(): {
		[key: string]: OutlineManager;
	} {
		return this._outlineManagers;
	}

	public get selectiveBloomManagers(): {
		[key: string]: SelectiveBloomManager;
	} {
		return this._selectiveBloomManagers;
	}

	/**
	 * Nodes drawn on their own so outline or bloom can select that mesh.
	 * Both effects traverse the converted subtree, so a selected group's
	 * descendants have to leave the batch too. A descendant left in the
	 * batch stays hidden and the batch mesh is not in the selection.
	 */
	public effectNodeIds(): string[] {
		const ids = new Set<string>();
		const add = (node: ITreeNode) => {
			ids.add(node.id);
			for (const child of node.children) add(child);
		};
		for (const manager of Object.values(this._outlineManagers)) {
			for (const node of manager.selectedNodes()) add(node);
		}
		for (const manager of Object.values(this._selectiveBloomManagers)) {
			for (const node of manager.selectedNodes()) add(node);
		}
		return [...ids];
	}

	/**
	 * Rebuild selections after instances move between effect-combination meshes.
	 * A mesh can be shared by several effects, so every selection must observe the
	 * same current mesh after any one effect changes.
	 */
	public refreshInstancedEffectSelections(): void {
		if (this._refreshingInstancedEffectSelections) return;
		this._refreshingInstancedEffectSelections = true;
		try {
			// The first pass establishes the final effect combinations. Moving an
			// occurrence can replace a mesh selected by an earlier manager, so the
			// second pass binds every selection to the stable replacement meshes.
			for (let pass = 0; pass < 2; pass++) {
				Object.values(this._outlineManagers).forEach((manager) =>
					manager.updateOutlineEffectObjects(),
				);
				Object.values(this._selectiveBloomManagers).forEach((manager) =>
					manager.updateSelectiveBloomEffectObjects(),
				);
			}
		} finally {
			this._refreshingInstancedEffectSelections = false;
		}
	}

	public get ssaaSampleLevel(): number {
		return this._ssaaRenderPass ? this._ssaaRenderPass.sampleLevel : 2;
	}

	public set ssaaSampleLevel(value: number) {
		if (this.ssaaSampleLevel !== value) this.recordChange();
		if (this._ssaaRenderPass) this._ssaaRenderPass.sampleLevel = value;
	}

	// #endregion Public Getters And Setters (16)

	// #region Public Methods (13)

	public addEffect(
		definition: IPostProcessingEffectDefinition,
		t?: string,
	): string {
		const token = t || this._uuidGenerator.create();
		this._effectDefinitions.push({token, definition});
		this.recordChange();

		switch (definition.type) {
			case POST_PROCESSING_EFFECT_TYPE.GOD_RAYS:
				if (!this._godRaysManagers[token])
					this._godRaysManagers[token] = new GodRaysManager(
						this._renderingEngine,
					);
				break;

			case POST_PROCESSING_EFFECT_TYPE.OUTLINE:
				if (!this._outlineManagers[token])
					this._outlineManagers[token] = new OutlineManager(
						this._renderingEngine,
						token,
					);
				break;

			case POST_PROCESSING_EFFECT_TYPE.SELECTIVE_BLOOM:
				if (!this._selectiveBloomManagers[token])
					this._selectiveBloomManagers[token] =
						new SelectiveBloomManager(this._renderingEngine, token);
				break;

			// the other effects need no manager
			case POST_PROCESSING_EFFECT_TYPE.BLOOM:
			case POST_PROCESSING_EFFECT_TYPE.CHROMATIC_ABERRATION:
			case POST_PROCESSING_EFFECT_TYPE.DEPTH_OF_FIELD:
			case POST_PROCESSING_EFFECT_TYPE.DOT_SCREEN:
			case POST_PROCESSING_EFFECT_TYPE.GRID:
			case POST_PROCESSING_EFFECT_TYPE.HBAO:
			case POST_PROCESSING_EFFECT_TYPE.HUE_SATURATION:
			case POST_PROCESSING_EFFECT_TYPE.NOISE:
			case POST_PROCESSING_EFFECT_TYPE.PIXELATION:
			case POST_PROCESSING_EFFECT_TYPE.SSAO:
			case POST_PROCESSING_EFFECT_TYPE.SSR:
			case POST_PROCESSING_EFFECT_TYPE.SCANLINE:
			case POST_PROCESSING_EFFECT_TYPE.SEPIA:
			case POST_PROCESSING_EFFECT_TYPE.TILT_SHIFT:
			case POST_PROCESSING_EFFECT_TYPE.VIGNETTE:
			default:
		}

		this.changeEffectPass();
		return token;
	}

	public applySettings(settingsEngine: SettingsEngine) {
		this._suspendEffectPassUpdate = true;

		this.antiAliasingTechnique = settingsEngine.settings.postprocessing
			.antiAliasingTechnique as ANTI_ALIASING_TECHNIQUE;
		this.antiAliasingTechniqueMobile = settingsEngine.settings
			.postprocessing
			.antiAliasingTechniqueMobile as ANTI_ALIASING_TECHNIQUE;

		// we don't allow SSAA on mobile devices anymore as it is too slow
		if (this._antiAliasingTechniqueMobile === ANTI_ALIASING_TECHNIQUE.SSAA)
			this._antiAliasingTechniqueMobile = ANTI_ALIASING_TECHNIQUE.SMAA;

		this.enablePostProcessingOnMobile =
			settingsEngine.settings.postprocessing.enablePostProcessingOnMobile;
		this.ssaaSampleLevel =
			settingsEngine.settings.postprocessing.ssaaSampleLevel;
		// settings 7.1 don't carry these options (only the API sets them): the old look
		this.hdr = false;
		this.antiAliasingOnAccumulation = true;
		this.temporalAntiAliasing = false;
		this.temporalAntiAliasingMobile = false;

		this._effectDefinitions = [];
		const effects = settingsEngine.settings.postprocessing.effects;
		for (let i = 0; i < effects.length; i++) {
			const token = this._uuidGenerator.create();

			this._effectDefinitions.push({
				token,
				definition: {
					type: effects[i].type as POST_PROCESSING_EFFECT_TYPE,
					properties: effects[i].properties,
				},
			});
		}
		this._suspendEffectPassUpdate = false;
		this.recordChange();
		this.changeEffectPass();
	}

	public changeEffectPass() {
		if (!this._composer) return;
		if (this._suspendEffectPassUpdate === true) return;
		if (
			(this._systemInfo.isMobile === true &&
				this._enablePostProcessingOnMobile === false) ||
			this._manualPostProcessing
		) {
			// the passes are not built here, the frames are averaged on the canvas
			// With manual post-processing the passes of the composer are the
			// user's, the setter removed ours. Otherwise the composer is not
			// rendered, so the passes built before the switch go as well.
			if (!this._manualPostProcessing) {
				for (let i = 0; i < this._composer.passes.length; i++)
					this._composer.passes[i].dispose();
				this._composer.removeAllPasses();
			}
			// effects built before the switch are no longer part of the
			// render: getEffect returns undefined for them
			this.disposeEffects();
			for (const token in this._outlineManagers)
				this._outlineManagers[token].detachEffects();
			for (const token in this._selectiveBloomManagers)
				this._selectiveBloomManagers[token].detachEffect();
			this._effectPasses = [];
			if (this._continuousRenderingToken !== undefined) {
				this._renderingEngine.removeFlag(
					this._continuousRenderingToken,
				);
				this._continuousRenderingToken = undefined;
			}
			this._hdrAccumulationPass = undefined;
			this._temporalAntiAliasingPass = undefined;
			this._gemMaskPass?.dispose();
			this._gemMaskPass = undefined;
			// SS-10762: no passes are built, so none is the upscale pass
			this._hasUpscalePass = false;
			this._temporalMode = "off";
			this._renderingEngine.materialLoader.setScreenSpaceAmbientOcclusion(
				false,
			);
			this._renderingEngine.materialLoader.setScreenSpaceReflections(
				false,
			);
			return;
		}

		for (let i = 0; i < this._composer.passes.length; i++)
			this._composer.passes[i].dispose();
		this._composer.removeAllPasses();

		const antiAliasingTechnique =
			this._systemInfo.isMobile === true
				? this._antiAliasingTechniqueMobile
				: this._antiAliasingTechnique;
		if (antiAliasingTechnique === ANTI_ALIASING_TECHNIQUE.SSAA) {
			this.addPassToEffectComposer(this._ssaaRenderPass!);
		} else {
			this.addPassToEffectComposer(this._renderPass!);
		}

		// the effects are built again from the effectDefinitions
		this.disposeEffects();

		for (let i = 0; i < this._effectDefinitions.length; i++) {
			switch (this._effectDefinitions[i].definition.type) {
				case POST_PROCESSING_EFFECT_TYPE.BLOOM:
					{
						const definition: IBloomEffectDefinition = this
							._effectDefinitions[i]
							.definition as IBloomEffectDefinition;
						const properties = definition.properties || {};
						const highlightsOnly =
							properties.highlightsOnly === true;
						// with highlightsOnly, unset values default to the highlight
						// bloom values, otherwise they are passed through unchanged
						const bloomOptions = {
							blendFunction: resolveBloomBlendFunction(
								properties.blendFunction,
								// the same check as createComposer, the composer may not exist yet
								this._hdr &&
									this.isHalfFloatRenderingSupported(),
							),
							luminanceThreshold: highlightsOnly
								? (properties.luminanceThreshold ?? 1)
								: properties.luminanceThreshold,
							luminanceSmoothing: highlightsOnly
								? (properties.luminanceSmoothing ?? 0.25)
								: properties.luminanceSmoothing,
							mipmapBlur: highlightsOnly
								? (properties.mipmapBlur ?? true)
								: properties.mipmapBlur,
							intensity: properties.intensity,
							kernelSize: properties.kernelSize,
						};
						const bloomEffect =
							properties.backgroundBloom === false
								? new BackgroundMaskedBloomEffect(
										bloomOptions,
										highlightsOnly,
										properties.highlightLimit,
									)
								: highlightsOnly
									? new HighlightBloomEffect(
											bloomOptions,
											properties.highlightLimit,
										)
									: new BloomEffect(bloomOptions);
						if (properties.filter === "dualFilter")
							applyDualFilterBloom(bloomEffect);
						this._effects.push({
							token: this._effectDefinitions[i].token,
							effect: bloomEffect,
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.CHROMATIC_ABERRATION:
					{
						const definition: IChromaticAberrationEffectDefinition =
							this._effectDefinitions[i]
								.definition as IChromaticAberrationEffectDefinition;
						const properties = definition.properties || {};
						const offsetArray =
							properties.offset !== undefined
								? Array.isArray(properties.offset)
									? properties.offset
									: [
											(<{x: number}>properties.offset).x,
											(<{y: number}>properties.offset).y,
										]
								: undefined;

						this._effects.push({
							token: this._effectDefinitions[i].token,
							effect: new ChromaticAberrationEffect({
								blendFunction: properties.blendFunction,
								offset: offsetArray
									? new THREE.Vector2(...offsetArray)
									: undefined,
								radialModulation:
									properties.radialModulation !== undefined
										? properties.radialModulation
										: false,
								modulationOffset:
									properties.modulationOffset !== undefined
										? properties.modulationOffset
										: 0.15,
							}),
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.DEPTH_OF_FIELD:
					{
						const definition: IDepthOfFieldEffectDefinition = this
							._effectDefinitions[i]
							.definition as IDepthOfFieldEffectDefinition;
						const properties = definition.properties || {};

						const depthOfFieldEffect = new DepthOfFieldEffect(
							this._renderingEngine.camera,
							{
								blendFunction: properties.blendFunction,
								focusDistance:
									properties.focusDistance !== undefined
										? properties.focusDistance
										: 0,
								focusRange:
									properties.focusRange !== undefined
										? properties.focusRange
										: 0.01,
								bokehScale:
									properties.bokehScale !== undefined
										? properties.bokehScale
										: 5,
								resolutionScale: 1,
							},
						);

						depthOfFieldEffect.resolution.height = 1080;
						depthOfFieldEffect.blurPass.kernelSize =
							KernelSize.HUGE;

						this._effects.push({
							token: this._effectDefinitions[i].token,
							effect: depthOfFieldEffect,
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.DOT_SCREEN:
					{
						const definition: IDotScreenEffectDefinition = this
							._effectDefinitions[i]
							.definition as IDotScreenEffectDefinition;
						const properties = definition.properties || {};
						this._effects.push({
							token: this._effectDefinitions[i].token,
							effect: new DotScreenEffect({
								blendFunction: properties.blendFunction,
								scale: properties.scale,
								angle: properties.angle,
							}),
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.GOD_RAYS:
					{
						const definition: IGodRaysEffectDefinition = this
							._effectDefinitions[i]
							.definition as IGodRaysEffectDefinition;
						const properties = definition.properties || {};
						const godRaysEffect = new GodRaysEffect(
							this._renderingEngine.camera,
							new THREE.Mesh(),
							{
								blendFunction: properties.blendFunction,
								density: properties.density,
								decay: properties.decay,
								weight: properties.weight,
								exposure: properties.exposure,
								clampMax: properties.clampMax,
								kernelSize: properties.kernelSize,
								blur: properties.blur,
							},
						);
						this._effects.push({
							token: this._effectDefinitions[i].token,
							effect: godRaysEffect,
						});

						this._godRaysManagers[
							this._effectDefinitions[i].token
						].setEffect(godRaysEffect);
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.GRID:
					{
						const definition: IGridEffectDefinition = this
							._effectDefinitions[i]
							.definition as IGridEffectDefinition;
						const properties = definition.properties || {};
						this._effects.push({
							token: this._effectDefinitions[i].token,
							effect: new GridEffect({
								blendFunction:
									properties.blendFunction !== undefined
										? properties.blendFunction
										: BlendFunction.MULTIPLY,
								scale: properties.scale,
							}),
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.HBAO:
					{
						// we currently do not support devices with WebGL 1: https://shapediver.atlassian.net/browse/SS-7069
						if (
							this._renderingEngine.renderer.capabilities
								.isWebGL2 === false
						)
							break;

						const definition: IHBAOEffectDefinition = this
							._effectDefinitions[i]
							.definition as IHBAOEffectDefinition;
						const properties = definition.properties || {};

						// we adjust the scene size slightly to make the factor fit our requirements
						// with this adjusted factor, a distance value of 1 fits well as a default
						const sceneSizeFactor = this._sceneExtents / 10.0;

						const hbaoEffect = new HBAOEffect(
							this._composer,
							this._renderingEngine.camera,
							this._renderingEngine.scene,
							{
								resolutionScale:
									properties.resolutionScale !== undefined
										? properties.resolutionScale
										: 1,
								spp:
									properties.spp !== undefined
										? properties.spp
										: 16,
								distance:
									properties.distance !== undefined
										? properties.distance * sceneSizeFactor
										: sceneSizeFactor,
								distancePower:
									properties.distanceIntensity !== undefined
										? properties.distanceIntensity
										: 1,
								power:
									properties.intensity !== undefined
										? properties.intensity
										: 2.5,
								bias:
									properties.bias !== undefined
										? properties.bias
										: 10,
								thickness:
									properties.thickness !== undefined
										? properties.thickness
										: 0.5,
								color:
									properties.color !== undefined
										? new THREE.Color(
												this._converter
													.toHexColor(
														properties.color,
													)
													.substring(0, 7),
											)
										: new THREE.Color("black"),
								iterations:
									properties.iterations !== undefined
										? properties.iterations
										: 1,
								radius:
									properties.radius !== undefined
										? properties.radius
										: 12,
								rings:
									properties.rings !== undefined
										? properties.rings
										: 11,
								lumaPhi:
									properties.lumaPhi !== undefined
										? properties.lumaPhi
										: 10,
								depthPhi:
									properties.depthPhi !== undefined
										? properties.depthPhi
										: 2,
								normalPhi:
									properties.normalPhi !== undefined
										? properties.normalPhi
										: 3.25,
								samples:
									properties.samples !== undefined
										? properties.samples
										: 16,
							},
						);
						hbaoEffect.excludeGems =
							properties.excludeGems ?? false;
						this.addAOEffect(
							this._effectDefinitions[i].token,
							hbaoEffect,
							properties.mode,
							properties.specularOcclusion,
						);
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.HUE_SATURATION:
					{
						const definition: IHueSaturationEffectDefinition = this
							._effectDefinitions[i]
							.definition as IHueSaturationEffectDefinition;
						const properties = definition.properties || {};
						this._effects.push({
							token: this._effectDefinitions[i].token,
							effect: new HueSaturationEffect({
								blendFunction: properties.blendFunction,
								hue: properties.hue,
								saturation: properties.saturation,
							}),
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.NOISE:
					{
						const definition: INoiseEffectDefinition = this
							._effectDefinitions[i]
							.definition as INoiseEffectDefinition;
						const properties = definition.properties || {};
						this._effects.push({
							token: this._effectDefinitions[i].token,
							effect: new NoiseEffect({
								blendFunction: properties.blendFunction,
								premultiply: properties.premultiply,
							}),
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.OUTLINE:
					{
						const definition: IOutlineEffectDefinition = this
							._effectDefinitions[i]
							.definition as IOutlineEffectDefinition;
						const properties = definition.properties || {};
						const token = this._effectDefinitions[i].token;
						const manager = this._outlineManagers[token];
						const separateObjects =
							properties.separateObjects === true;

						manager.configure(separateObjects, () =>
							this.changeEffectPass(),
						);

						const effectOptions = {
							blendFunction:
								properties.blendFunction !== undefined
									? properties.blendFunction
									: BlendFunction.SCREEN,
							edgeStrength: properties.edgeStrength,
							pulseSpeed: properties.pulseSpeed,
							visibleEdgeColor: <number>(
								(<unknown>(
									new THREE.Color(
										this._converter
											.toHexColor(
												properties.visibleEdgeColor,
											)
											.substring(0, 7),
									)
								))
							),
							hiddenEdgeColor: <number>(
								(<unknown>(
									new THREE.Color(
										this._converter
											.toHexColor(
												properties.hiddenEdgeColor,
											)
											.substring(0, 7),
									)
								))
							),
							kernelSize: properties.kernelSize,
							blur: properties.blur,
							xRay: properties.xRay,
							multisampling: properties.multisampling,
							resolutionScale: properties.resolutionScale ?? 1,
							resolutionX: properties.resolution ?? -1,
							resolutionY: properties.resolution ?? -1,
						};

						// Replaces lowp precision qualifiers with highp in
						// the outline shaders. The library defaults to lowp
						// which on mobile/integrated GPUs is 8-10 bits per
						// channel and amplifies edge-detection noise.
						const upgradePrecision = (effect: OutlineEffect) => {
							const oe = effect as unknown as {
								outlinePass: {
									fullscreenMaterial: THREE.ShaderMaterial;
								};
							};
							const mat = oe.outlinePass?.fullscreenMaterial;
							if (mat instanceof THREE.ShaderMaterial) {
								mat.fragmentShader = mat.fragmentShader.replace(
									/lowp /g,
									"highp ",
								);
								mat.needsUpdate = true;
							}
						};

						// Returns the next unused selection layer (1-9 are reserved).
						const allocateLayer = () => {
							let layer = 10;
							while (
								this._effects
									.filter(
										(e) =>
											e.effect instanceof OutlineEffect,
									)
									.some(
										(o) =>
											(o.effect as OutlineEffect)
												.selection.layer === layer,
									)
							) {
								layer++;
							}
							return layer;
						};

						if (separateObjects) {
							const nodes = manager.selectedNodes();
							const perNodeEffects = new Map(
								nodes.map((node) => {
									const nodeEffect = new OutlineEffect(
										this._renderingEngine.scene,
										this._renderingEngine.camera,
										effectOptions,
									);
									nodeEffect.selection.layer =
										allocateLayer();
									upgradePrecision(nodeEffect);
									this._effects.push({
										token,
										effect: nodeEffect,
									});
									return [node, nodeEffect] as const;
								}),
							);
							manager.setPerNodeEffects(perNodeEffects);
						} else {
							const outlineEffect = new OutlineEffect(
								this._renderingEngine.scene,
								this._renderingEngine.camera,
								effectOptions,
							);
							outlineEffect.selection.layer = allocateLayer();
							upgradePrecision(outlineEffect);
							this._effects.push({token, effect: outlineEffect});
							manager.setEffect(outlineEffect);
						}
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.PIXELATION:
					{
						const definition: IPixelationEffectDefinition = this
							._effectDefinitions[i]
							.definition as IPixelationEffectDefinition;
						const properties = definition.properties || {};
						this._effects.push({
							token: this._effectDefinitions[i].token,
							effect: new PixelationEffect(
								properties.granularity,
							),
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.SSR:
					{
						// only one reflection effect, WebGL 2 only, and only on
						// mobile devices when asked for
						if (
							this._ssrEffect ||
							this._renderingEngine.renderer.capabilities
								.isWebGL2 === false
						)
							break;
						const definition: ISSREffectDefinition = this
							._effectDefinitions[i]
							.definition as ISSREffectDefinition;
						const properties = definition.properties || {};
						if (
							this._systemInfo.isMobile === true &&
							properties.enableOnMobile !== true
						)
							break;
						// the same scene scale as the AO distance
						const sceneSizeFactor = this._sceneExtents / 10.0;
						// no ray to march: an empty scene or a distance of 0
						if (!((properties.distance ?? 2) * sceneSizeFactor > 0))
							break;
						this._ssrEffect = {
							token: this._effectDefinitions[i].token,
							effect: new SSREffect({
								intensity: properties.intensity ?? 1,
								maxRoughness: properties.maxRoughness ?? 0.3,
								steps: Math.max(
									1,
									Math.min(
										64,
										Math.round(properties.steps ?? 16),
									),
								),
								maxDistance:
									(properties.distance ?? 2) *
									sceneSizeFactor,
								thickness:
									(properties.thickness ?? 0.2) *
									sceneSizeFactor,
								compositing:
									properties.compositing === "specular"
										? "specular"
										: "radiance",
								refineHits: properties.refineHits !== false,
								tracer:
									properties.tracer === "screen"
										? "screen"
										: "view",
							}),
						};
						this._ssrEffect.effect.fixedNoise =
							this._reflectionNoiseFixed;
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.SSAO:
					{
						// we currently do not support devices with WebGL 1: https://shapediver.atlassian.net/browse/SS-7069
						if (
							this._renderingEngine.renderer.capabilities
								.isWebGL2 === false
						)
							break;

						const definition: ISSAOEffectDefinition = this
							._effectDefinitions[i]
							.definition as ISSAOEffectDefinition;
						const properties = definition.properties || {};

						// we adjust the scene size slightly to make the factor fit our requirements
						// with this adjusted factor, a distance value of 1 fits well as a default
						const sceneSizeFactor = this._sceneExtents / 50.0;
						const saoRadius =
							((properties.distance ?? 1) * this._sceneExtents) /
							4;
						const ssaoEffect = new SSAOEffect(
							this._composer,
							this._renderingEngine.camera,
							this._renderingEngine.scene,
							{
								resolutionScale:
									properties.resolutionScale !== undefined
										? properties.resolutionScale
										: 0.5,
								spp:
									properties.spp !== undefined
										? properties.spp
										: 16,
								distance:
									properties.distance !== undefined
										? properties.distance * sceneSizeFactor
										: sceneSizeFactor,
								distancePower:
									properties.distanceIntensity !== undefined
										? properties.distanceIntensity
										: 1,
								power:
									properties.intensity !== undefined
										? properties.intensity
										: 2.5,
								color:
									properties.color !== undefined
										? new THREE.Color(
												this._converter
													.toHexColor(
														properties.color,
													)
													.substring(0, 7),
											)
										: new THREE.Color("black"),
								iterations:
									properties.iterations !== undefined
										? properties.iterations
										: 1,
								radius:
									properties.radius !== undefined
										? properties.radius
										: 12,
								rings:
									properties.rings !== undefined
										? properties.rings
										: 11,
								lumaPhi:
									properties.lumaPhi !== undefined
										? properties.lumaPhi
										: 10,
								depthPhi:
									properties.depthPhi !== undefined
										? properties.depthPhi
										: 2,
								normalPhi:
									properties.normalPhi !== undefined
										? properties.normalPhi
										: 3.25,
								samples:
									properties.samples !== undefined
										? properties.samples
										: 16,
								algorithm: properties.algorithm ?? "hemisphere",
								// with "sao", distance 1 is a quarter of the scene's bounding-box diagonal,
								// the radius the reference renderer uses for its scene size;
								// the hemisphere SSAO keeps distance * sceneExtents / 50
								saoRadius:
									Number.isFinite(saoRadius) && saoRadius > 0
										? saoRadius
										: 0,
							},
						);

						ssaoEffect.excludeGems =
							properties.excludeGems ?? false;
						this.addAOEffect(
							this._effectDefinitions[i].token,
							ssaoEffect,
							properties.mode,
							properties.specularOcclusion,
						);
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.SCANLINE:
					{
						const definition: IScanlineEffectDefinition = this
							._effectDefinitions[i]
							.definition as IScanlineEffectDefinition;
						const properties = definition.properties || {};
						this._effects.push({
							token: this._effectDefinitions[i].token,
							effect: new ScanlineEffect({
								blendFunction: properties.blendFunction,
								density: properties.density,
							}),
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.SELECTIVE_BLOOM:
					{
						const definition: ISelectiveBloomEffectDefinition = this
							._effectDefinitions[i]
							.definition as ISelectiveBloomEffectDefinition;
						const properties = definition.properties || {};
						const selectiveBloomEffect = new SelectiveBloomEffect(
							this._renderingEngine.scene,
							this._renderingEngine.camera,
							{
								blendFunction: properties.blendFunction,
								mipmapBlur: properties.mipmapBlur,
								luminanceThreshold:
									properties.luminanceThreshold,
								luminanceSmoothing:
									properties.luminanceSmoothing,
								intensity: properties.intensity,
								kernelSize: properties.kernelSize,
							},
						);
						selectiveBloomEffect.ignoreBackground =
							properties.ignoreBackground !== undefined
								? properties.ignoreBackground
								: true;
						this._effects.push({
							token: this._effectDefinitions[i].token,
							effect: selectiveBloomEffect,
						});

						this._selectiveBloomManagers[
							this._effectDefinitions[i].token
						].setEffect(selectiveBloomEffect);
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.SEPIA:
					{
						const definition: ISepiaEffectDefinition = this
							._effectDefinitions[i]
							.definition as ISepiaEffectDefinition;
						const properties = definition.properties || {};
						this._effects.push({
							token: this._effectDefinitions[i].token,
							effect: new SepiaEffect({
								blendFunction: properties.blendFunction,
							}),
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.TILT_SHIFT:
					{
						const definition: ITiltShiftEffectDefinition = this
							._effectDefinitions[i]
							.definition as ITiltShiftEffectDefinition;
						const properties = definition.properties || {};
						this._effects.push({
							token: this._effectDefinitions[i].token,
							effect: new TiltShiftEffect({
								blendFunction: properties.blendFunction,
								offset: properties.offset,
								rotation: properties.rotation,
								focusArea: properties.focusArea,
								feather: properties.feather,
								kernelSize: properties.kernelSize,
							}),
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.VIGNETTE:
					{
						const definition: IVignetteEffectDefinition = this
							._effectDefinitions[i]
							.definition as IVignetteEffectDefinition;
						const properties = definition.properties || {};
						this._effects.push({
							token: this._effectDefinitions[i].token,
							effect: new VignetteEffect({
								blendFunction: properties.blendFunction,
								technique: properties.technique,
								offset: properties.offset,
								darkness: properties.darkness,
							}),
						});
					}
					break;

				default:
			}
		}

		// sort effects by order in effectDefinitions
		this._effects.sort(
			(a, b) =>
				this._effectDefinitions.indexOf(
					this._effectDefinitions.find((e) => e.token === a.token)!,
				) -
				this._effectDefinitions.indexOf(
					this._effectDefinitions.find((e) => e.token === b.token)!,
				),
		);

		// The composer copies the scene depth for effects only after passes with
		// needsDepthBlit. The SSAA pass doesn't set it, so enable it only when the
		// background-masked bloom needs depth (enabling it always would change
		// existing SSAA renders of other depth-based effects).
		const temporalMode = this.temporalMode();
		this._temporalMode = temporalMode;
		this._ssaaRenderPass!.needsDepthBlit = this.wantsDepthBlit();

		this._effectPasses = [];
		/**
		 * For every 3 effects we add another effects pass.
		 * We split it like this to avoid issues with maximum number of textures in one pass.
		 *
		 * Note that this could be refined in the future to count the number of textures used by the effects
		 * instead of just counting the number of effects and compare them to the maximum number of textures
		 * supported by the device, but for now this is a good enough solution.
		 **/
		for (let i = 0; i < this._effects.length; i += 5) {
			const effectsForPass = this._effects.slice(i, i + 5);
			const effectPass = new EffectPass(
				this._renderingEngine.camera,
				...effectsForPass.map((v) => v.effect),
			);
			this._effectPasses?.push(effectPass);
			this.addPassToEffectComposer(effectPass);
		}

		const materialLoader = this._renderingEngine.materialLoader;

		// the reflections read the color and depth of the previous frame: one
		// pass right after the scene keeps them, one before the scene sets the
		// uniforms. The scene's render pass is the first pass at this point.
		const ssrEffect = this._ssrEffect as
			| {token: string; effect: SSREffect}
			| undefined;
		if (ssrEffect) {
			const passes = ssrEffect.effect.createPasses(
				materialLoader.screenSSRUniforms,
			);
			this.addPassToEffectComposer(passes.after, 1);
			this.addPassToEffectComposer(passes.before, 0);
			materialLoader.setScreenSpaceReflections(
				true,
				ssrEffect.effect.options.compositing === "specular",
				ssrEffect.effect.options.refineHits,
				ssrEffect.effect.options.tracer === "screen",
			);
		} else {
			materialLoader.setScreenSpaceReflections(false);
		}

		// the AO of the "shading" mode is rendered before the scene, the materials read it
		// the effect is set while the definitions are processed above
		const shadingAOEffect = this._shadingAOEffect as
			| {token: string; effect: AOEffect; uniformSpecular: boolean}
			| undefined;
		if (shadingAOEffect) {
			this.addPassToEffectComposer(
				new AOShadingPass(
					shadingAOEffect.effect,
					materialLoader.screenAOUniforms,
				),
				0,
			);
			materialLoader.setScreenSpaceAmbientOcclusion(
				true,
				shadingAOEffect.uniformSpecular,
			);
		} else {
			materialLoader.setScreenSpaceAmbientOcclusion(false);
		}

		// accumulationMode "hdr": average the still frames right after the
		// scene (and after the reflections kept the single frame), before the
		// effects and the tone mapping. Only with HDR buffers, otherwise the
		// frames are averaged on the canvas.
		this._hdrAccumulationPass = undefined;
		if (
			this._hdrAccumulation &&
			this._composer.inputBuffer.texture.type === THREE.HalfFloatType
		) {
			const scenePass =
				antiAliasingTechnique === ANTI_ALIASING_TECHNIQUE.SSAA
					? this._ssaaRenderPass!
					: this._renderPass!;
			const sceneIndex = this._composer.passes.indexOf(scenePass);
			if (sceneIndex !== -1) {
				const pass = new HdrAccumulationPass();
				// rebuilt while a frame is drawn (camera change): a new mean
				if (this._hdrAccumulationActive) pass.begin(true);
				this.addPassToEffectComposer(
					pass,
					sceneIndex + (ssrEffect ? 2 : 1),
				);
				this._hdrAccumulationPass = pass;
			}
		}

		// SS-10744: the temporal filter of the frames of a moving camera, after
		// the scene, the reflections' copy of the single frame and the HDR mean
		// (which it cross-fades to after a stop), before the effects. Without
		// the option there is no pass, and every frame is drawn as before.
		// The filter reads the scene depth. With "ssaa" the composer only has
		// it when something else asked for the depth copy above; asking for it
		// here would change the settled image of other depth-based effects.
		// SS-10796: without the option, a render scale below 1 with HDR
		// accumulation of more than 1 frame still gets the pass in fade-only
		// mode, which needs no depth.
		this._temporalAntiAliasingPass = undefined;
		this._gemMaskPass?.dispose();
		this._gemMaskPass = undefined;
		if (temporalMode !== "off") {
			const scenePass =
				antiAliasingTechnique === ANTI_ALIASING_TECHNIQUE.SSAA
					? this._ssaaRenderPass!
					: this._renderPass!;
			const sceneIndex = this._composer.passes.indexOf(scenePass);
			if (sceneIndex !== -1) {
				const pass = new TemporalAntiAliasingPass(
					() =>
						this._hdrAccumulationActive
							? (this._hdrAccumulationPass?.count ?? 0)
							: 0,
					() => this._sceneExtents,
					temporalMode === "fade",
				);
				this.addPassToEffectComposer(
					pass,
					sceneIndex +
						1 +
						(ssrEffect ? 1 : 0) +
						(this._hdrAccumulationPass ? 1 : 0),
				);
				this._temporalAntiAliasingPass = pass;
				if (temporalMode !== "fade")
					pass.setGemMask(
						(renderer, inputBuffer, depthTexture, camera) =>
							this.gemMask(
								renderer,
								inputBuffer,
								depthTexture,
								camera,
							),
					);
			}
		}

		// The only anti-aliasing pass of the composer ("ssaa" renders the scene
		// supersampled instead): after the effects, before the tone mapping.
		// "smaa" and "fxaa" always get it. The AO effects also need it to
		// anti-alias the composited AO, with SMAA unless "fxaa" is chosen, even
		// with "none" or "ssaa". In the "shading" mode the AO is not composited,
		// so there "none" gives no pass.
		const aoShadingOnly =
			!!this._shadingAOEffect &&
			!this._effects.some((e) => e.effect instanceof AOEffect);
		const hasAO = this._effectDefinitions.some(
			(e) =>
				e.definition.type === POST_PROCESSING_EFFECT_TYPE.HBAO ||
				e.definition.type === POST_PROCESSING_EFFECT_TYPE.SSAO,
		);
		if (
			antiAliasingTechnique === ANTI_ALIASING_TECHNIQUE.SMAA ||
			antiAliasingTechnique === ANTI_ALIASING_TECHNIQUE.FXAA ||
			(hasAO &&
				!(
					antiAliasingTechnique === ANTI_ALIASING_TECHNIQUE.NONE &&
					aoShadingOnly
				))
		) {
			// antiAliasingOnAccumulation false: not on a mean of 2 or more
			// frames. A composited AO and an outline are drawn after the mean
			// from the last frame alone, so they keep the pass.
			const aliasedAfterMean = this._effects.some(
				(e) =>
					e.effect instanceof AOEffect ||
					e.effect instanceof OutlineEffect,
			);
			this.addPassToEffectComposer(
				new AntiAliasingPass(
					this._renderingEngine.camera,
					antiAliasingTechnique === ANTI_ALIASING_TECHNIQUE.FXAA
						? this._fxaaEffect!
						: this._smaaEffect!,
					() =>
						!this._antiAliasingOnAccumulation &&
						!aliasedAfterMean &&
						// SS-10744: not while the mean is cross-faded from
						// the filtered image, which is not jittered and
						// needs the pass (SS-10874)
						!this._temporalAntiAliasingPass?.filtered &&
						this._hdrAccumulationActive &&
						(this._hdrAccumulationPass?.count ?? 0) >= 2,
				),
			);
		}

		if (this._renderingEngine.toneMapping !== TONE_MAPPING.NONE) {
			const mode = (() => {
				switch (this._renderingEngine.toneMapping) {
					case TONE_MAPPING.ACES_FILMIC:
						return ToneMappingMode.ACES_FILMIC;
					case TONE_MAPPING.AGX:
						return ToneMappingMode.AGX;
					case TONE_MAPPING.NEUTRAL:
						return ToneMappingMode.NEUTRAL;
					case TONE_MAPPING.CINEON:
						return ToneMappingMode.OPTIMIZED_CINEON;
					case TONE_MAPPING.REINHARD:
						return ToneMappingMode.REINHARD;
					case TONE_MAPPING.LINEAR:
					default:
						return ToneMappingMode.LINEAR;
				}
			})();
			this._toneMappingEffect = new ToneMappingEffect({mode});
			const effectPass = new EffectPass(
				this._renderingEngine.camera,
				this._toneMappingEffect,
			);
			this.addPassToEffectComposer(effectPass);
		}

		// SS-10762: with the bicubic filter, the last pass enlarges the
		// smaller frames of a moving camera. At full size it only copies the
		// image to the canvas. SS-10796: with the "sharp" filter it also runs
		// at full size while the sharpening fades out after a stop. SS-10881:
		// the pass stays while frames can be smaller; at full size without
		// sharpening it is skipped.
		this._hasUpscalePass = this.wantsUpscalePass();
		if (this._hasUpscalePass) {
			const upscale = new BicubicUpscaleEffect();
			this.addPassToEffectComposer(
				new AntiAliasingPass(
					this._renderingEngine.camera,
					upscale,
					() => this._renderScale >= 1 && this.sharpenWeight() <= 0,
					() =>
						(upscale.sharpness = SHARPNESS * this.sharpenWeight()),
				),
			);
		}
		// a pass is added at the size of the drawing buffer
		if (this._renderScale < 1 && this._lastSize)
			this.resize(this._lastSize.width, this._lastSize.height);

		// if there is at least one outline effect, with a pulse speed > 0, we need to enable continuous rendering
		if (
			this._effectDefinitions.find(
				(e) =>
					e.definition.type === POST_PROCESSING_EFFECT_TYPE.OUTLINE &&
					((<IOutlineEffectDefinition>e.definition).properties
						?.pulseSpeed || 0) > 0,
			)
		) {
			if (this._continuousRenderingToken === undefined)
				this._continuousRenderingToken = this._renderingEngine.addFlag(
					FLAG_TYPE.CONTINUOUS_RENDERING,
				);
		} else if (this._continuousRenderingToken !== undefined) {
			this._renderingEngine.removeFlag(this._continuousRenderingToken);
			this._continuousRenderingToken = undefined;
		}

		this.requestCompile();
	}

	/**
	 * SS-10519: the draws of the chain whose programs the rendering manager
	 * compiles before the chain is drawn: every full-screen pass after the
	 * scene (the scene pass is compiled with the scene), and the inner
	 * passes of the ambient occlusion (normal, AO, denoise) and of SMAA.
	 * The inner passes of the other effects link on first use. Null when
	 * nothing of ours is drawn (no composer, manual post-processing).
	 */
	public compileDraws(): IPostProcessingDraws | null {
		const composer = this._composer;
		if (!composer || this._manualPostProcessing) return null;
		const draws: IPostProcessingDraws = {
			passes: [],
			normals: [],
			renderTargets: [],
		};
		const addPass = (pass: Pass, toScreen: boolean) => {
			if (!pass.fullscreenMaterial) return;
			// the scene and camera of the full-screen draw (protected)
			const {scene, camera} = pass as unknown as {
				scene: THREE.Scene;
				camera: THREE.Camera;
			};
			draws.passes.push({
				scene,
				camera,
				toScreen,
				extra:
					pass instanceof TemporalAntiAliasingPass
						? {pass, materials: pass.extraMaterials}
						: undefined,
			});
		};
		const addEffect = (effect: Effect) => {
			if (effect instanceof AOEffect) {
				addPass(effect.aoPass, false);
				addPass(effect.poissionDenoisePass, false);
				draws.renderTargets.push(
					effect.aoPass.renderTarget,
					effect.poissionDenoisePass.renderTargetA,
					effect.poissionDenoisePass.renderTargetB,
				);
				const normalPass = effect.normalPass;
				const normal = normalPass?.compileDraws();
				if (normal) draws.normals.push(normal);
				if (normalPass?.renderTarget)
					draws.renderTargets.push(normalPass.renderTarget);
			} else if (effect instanceof SMAAEffect) {
				// not in the type declarations of the effect
				const smaa = effect as unknown as {
					edgeDetectionPass: Pass;
					weightsPass: Pass;
					renderTargetEdges: THREE.WebGLRenderTarget;
					renderTargetWeights: THREE.WebGLRenderTarget;
				};
				addPass(smaa.edgeDetectionPass, false);
				addPass(smaa.weightsPass, false);
				draws.renderTargets.push(
					smaa.renderTargetEdges,
					smaa.renderTargetWeights,
				);
			}
		};
		for (const pass of composer.passes) {
			if (
				!pass.enabled ||
				pass === this._renderPass ||
				pass === this._ssaaRenderPass
			)
				continue;
			if (pass instanceof AOShadingPass) addEffect(pass.effect);
			if (pass instanceof EffectPass) {
				const effectPass = pass as unknown as {
					effects: Effect[];
					skipRendering: boolean;
				};
				effectPass.effects.forEach(addEffect);
				// a pass without a merged effect draws only onto the canvas
				if (effectPass.skipRendering && !pass.renderToScreen) continue;
			}
			addPass(pass, pass.renderToScreen);
		}
		// The buffers are allocated in the state the composer draws the first
		// pass in: the input buffer holds its depth texture (if any), the
		// output buffer none. The swaps later only rebind that texture.
		const {depthTexture, depthRenderTarget} = composer as unknown as {
			depthTexture: THREE.DepthTexture | null;
			depthRenderTarget: THREE.WebGLRenderTarget | null;
		};
		composer.inputBuffer.depthTexture = depthTexture;
		composer.outputBuffer.depthTexture = null;
		draws.renderTargets.push(composer.inputBuffer, composer.outputBuffer);
		if (depthRenderTarget) draws.renderTargets.push(depthRenderTarget);
		// SS-10872: the gem mask of the temporal filter, only when no AO
		// normal pass with a gem mask serves, or AO is off while moving
		const aoMask = [
			this._shadingAOEffect?.effect,
			...this._effects.map((e) => e.effect),
		].some(
			(effect) =>
				effect instanceof AOEffect &&
				effect.excludeGems &&
				effect.normalPass,
		);
		if (
			this._temporalAntiAliasingPass &&
			this._temporalMode === "taa" &&
			(!aoMask || !this._renderingEngine.ambientOcclusionWhileMoving)
		) {
			this._gemMaskPass ??= new GemMaskPass();
			draws.normals.push(
				this._gemMaskPass.compileDraws(this._renderingEngine.scene),
			);
		}
		return draws;
	}

	/**
	 * SS-10872: the gem mask of the current frame for the temporal filter
	 * (alpha 0 on gems), or null when the scene has no gems. Reuses the
	 * normal target of an ambient occlusion that leaves gems out: the one of
	 * the "shading" mode, which is drawn before the scene and already holds
	 * this frame, then the composited one, which draws it early. Otherwise
	 * draws a gem-only mask.
	 */
	private gemMask(
		renderer: THREE.WebGLRenderer,
		inputBuffer: THREE.WebGLRenderTarget,
		depthTexture: THREE.Texture | null,
		camera: THREE.Camera,
	): THREE.Texture | null {
		const shading = this._shadingAOEffect?.effect;
		if (shading?.excludeGems && shading.normalPass && !shading.suspended)
			return shading.normalPass.texture ?? null;
		for (const e of this._effects) {
			const effect = e.effect;
			if (
				effect instanceof AOEffect &&
				effect.excludeGems &&
				effect.normalPass &&
				!effect.suspended
			)
				return effect.renderNormalsEarly(renderer);
		}
		this._gemMaskPass ??= new GemMaskPass();
		return this._gemMaskPass.render(
			renderer,
			this._renderingEngine.scene,
			camera,
			inputBuffer,
			depthTexture,
		);
	}

	/** Disposes the built effects and forgets them. */
	private disposeEffects(): void {
		this._effects.forEach((e) => {
			// Clear selection layer bits from meshes before disposing,
			// otherwise stale layer bits remain on meshes and get picked up
			// when layers are reused by newly created effects.
			if (e.effect instanceof OutlineEffect) e.effect.selection.clear();
			e.effect.dispose();
		});
		this._effects = [];
		this._shadingAOEffect?.effect.dispose();
		this._shadingAOEffect = undefined;
		this._ssrEffect?.effect.dispose();
		this._ssrEffect = undefined;
	}

	public getDefaultEffectProperties(type: POST_PROCESSING_EFFECT_TYPE) {
		switch (type) {
			case POST_PROCESSING_EFFECT_TYPE.BLOOM:
				return {
					backgroundBloom: true,
					blendFunction: BlendFunction.ADD,
					filter: "mipmap",
					intensity: 1.0,
					kernelSize: KernelSize.LARGE,
					highlightLimit: DEFAULT_HIGHLIGHT_LIMIT,
					highlightsOnly: false,
					luminanceSmoothing: 0.025,
					luminanceThreshold: 0.9,
					mipmapBlur: false,
				};
			case POST_PROCESSING_EFFECT_TYPE.CHROMATIC_ABERRATION:
				return {
					blendFunction: BlendFunction.NORMAL,
					modulationOffset: 0.15,
					offset: {x: 0.001, y: 0.0005},
					radialModulation: false,
				};

			case POST_PROCESSING_EFFECT_TYPE.DEPTH_OF_FIELD:
				return {
					blendFunction: BlendFunction.NORMAL,
					bokehScale: 5.0,
					focusDistance: 0.0,
					focusRange: 0.01,
				};
			case POST_PROCESSING_EFFECT_TYPE.DOT_SCREEN:
				return {
					angle: 1.57,
					blendFunction: BlendFunction.NORMAL,
					scale: 1.0,
				};
			case POST_PROCESSING_EFFECT_TYPE.GOD_RAYS:
				return {
					blendFunction: BlendFunction.SCREEN,
					blur: true,
					clampMax: 1.0,
					decay: 0.9,
					density: 0.96,
					exposure: 0.6,
					kernelSize: KernelSize.SMALL,
					weight: 0.4,
				};
			case POST_PROCESSING_EFFECT_TYPE.GRID:
				return {
					blendFunction: BlendFunction.MULTIPLY,
					scale: 1.0,
				};
			case POST_PROCESSING_EFFECT_TYPE.HBAO:
				return {
					resolutionScale: 1,
					spp: 16,
					distance: 1,
					distanceIntensity: 1,
					intensity: 2.5,
					color: "#000000",
					bias: 10,
					thickness: 0.5,
					excludeGems: false,

					iterations: 1,
					radius: 12,
					rings: 11,
					lumaPhi: 10,
					depthPhi: 2,
					normalPhi: 3.25,
					samples: 16,
				};

			case POST_PROCESSING_EFFECT_TYPE.HUE_SATURATION:
				return {
					blendFunction: BlendFunction.NORMAL,
					hue: 0.0,
					saturation: 0.0,
				};
			case POST_PROCESSING_EFFECT_TYPE.NOISE:
				return {
					blendFunction: BlendFunction.SCREEN,
					premultiply: false,
				};
			case POST_PROCESSING_EFFECT_TYPE.OUTLINE:
				return {
					blendFunction: BlendFunction.SCREEN,
					blur: false,
					edgeStrength: 1.0,
					hiddenEdgeColor: "#22090a",
					kernelSize: KernelSize.VERY_SMALL,
					multisampling: 0,
					pulseSpeed: 0.0,
					resolution: 480,
					visibleEdgeColor: "#ffffff",
					xRay: true,
				};
			case POST_PROCESSING_EFFECT_TYPE.PIXELATION:
				return {
					granularity: 30.0,
				};
			case POST_PROCESSING_EFFECT_TYPE.SSAO:
				return {
					resolutionScale: 0.5,
					spp: 16,
					distance: 1,
					distanceIntensity: 1,
					intensity: 2.5,
					color: "#000000",
					excludeGems: false,

					iterations: 1,
					radius: 12,
					rings: 11,
					lumaPhi: 10,
					depthPhi: 2,
					normalPhi: 3.25,
					samples: 16,
				};
			case POST_PROCESSING_EFFECT_TYPE.SSR:
				return {
					intensity: 1,
					maxRoughness: 0.3,
					steps: 16,
					distance: 2,
					thickness: 0.2,
					compositing: "radiance",
					refineHits: true,
					tracer: "view",
					enableOnMobile: false,
				};
			case POST_PROCESSING_EFFECT_TYPE.SCANLINE:
				return {
					blendFunction: BlendFunction.OVERLAY,
					density: 1.25,
				};
			case POST_PROCESSING_EFFECT_TYPE.SELECTIVE_BLOOM:
				return {
					blendFunction: BlendFunction.ADD,
					intensity: 1.0,
					kernelSize: KernelSize.LARGE,
					luminanceSmoothing: 0.025,
					luminanceThreshold: 0.9,
					mipmapBlur: false,
					ignoreBackground: true,
				};
			case POST_PROCESSING_EFFECT_TYPE.SEPIA:
				return {
					blendFunction: BlendFunction.NORMAL,
				};
			case POST_PROCESSING_EFFECT_TYPE.TILT_SHIFT:
				return {
					blendFunction: BlendFunction.NORMAL,
					feather: 0.3,
					focusArea: 0.4,
					kernelSize: KernelSize.MEDIUM,
					offset: 0.0,
					rotation: 0.0,
				};
			case POST_PROCESSING_EFFECT_TYPE.VIGNETTE:
				return {
					blendFunction: BlendFunction.NORMAL,
					darkness: 0.5,
					offset: 0.5,
					technique: VignetteTechnique.DEFAULT,
				};
			default:
				return {};
		}
	}

	public async initialize(): Promise<void> {
		if (this._initialized) return;

		// wait for the blue noise texture to be loaded before initializing the composer
		await PoissionDenoisePass.loadBlueNoiseTexture();
		await new Promise((resolve) => setTimeout(resolve, 0));
		this._initialized = true;
		return;
	}

	public getEffect(token: string): Effect | undefined {
		// undefined for effects that were not created on this device
		// (e.g. skipped on mobile or WebGL 1) and for unknown tokens
		return this.effects.find((e) => e.token === token)?.effect;
	}

	public getEffectTokens(): {[key: string]: POST_PROCESSING_EFFECT_TYPE} {
		return Object.assign(
			{},
			...this._effectDefinitions.map((e) => ({
				[e.token]: e.definition.type,
			})),
		);
	}

	public getPostProcessingEffectsArray(): IPostProcessingEffectsArray {
		const effects: IPostProcessingEffectsArray = [];

		for (let i = 0; i < this._effectDefinitions.length; i++) {
			switch (this._effectDefinitions[i].definition.type) {
				case POST_PROCESSING_EFFECT_TYPE.BLOOM:
					{
						const definition: IBloomEffectDefinition = this
							._effectDefinitions[i]
							.definition as IBloomEffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.BLOOM,
							token: this._effectDefinitions[i].token,
							properties: {
								backgroundBloom: properties.backgroundBloom,
								blendFunction: properties.blendFunction,
								filter: properties.filter,
								highlightLimit: properties.highlightLimit,
								highlightsOnly: properties.highlightsOnly,
								luminanceThreshold:
									properties.luminanceThreshold,
								luminanceSmoothing:
									properties.luminanceSmoothing,
								mipmapBlur: properties.mipmapBlur,
								intensity: properties.intensity,
								kernelSize: properties.kernelSize,
							},
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.CHROMATIC_ABERRATION:
					{
						const definition: IChromaticAberrationEffectDefinition =
							this._effectDefinitions[i]
								.definition as IChromaticAberrationEffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.CHROMATIC_ABERRATION,
							token: this._effectDefinitions[i].token,
							properties: {
								blendFunction: properties.blendFunction,
								offset: properties.offset
									? Array.isArray(properties.offset)
										? {
												x: properties.offset[0],
												y: properties.offset[1],
											}
										: properties.offset
									: undefined,
								radialModulation: properties.radialModulation,
								modulationOffset: properties.modulationOffset,
							},
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.DEPTH_OF_FIELD:
					{
						const definition: IDepthOfFieldEffectDefinition = this
							._effectDefinitions[i]
							.definition as IDepthOfFieldEffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.DEPTH_OF_FIELD,
							token: this._effectDefinitions[i].token,
							properties: {
								blendFunction: properties.blendFunction,
								focusDistance: properties.focusDistance,
								focusRange: properties.focusRange,
								bokehScale: properties.bokehScale,
							},
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.DOT_SCREEN:
					{
						const definition: IDotScreenEffectDefinition = this
							._effectDefinitions[i]
							.definition as IDotScreenEffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.DOT_SCREEN,
							token: this._effectDefinitions[i].token,
							properties: {
								blendFunction: properties.blendFunction,
								scale: properties.scale,
								angle: properties.angle,
							},
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.GRID:
					{
						const definition: IGridEffectDefinition = this
							._effectDefinitions[i]
							.definition as IGridEffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.GRID,
							token: this._effectDefinitions[i].token,
							properties: {
								blendFunction: properties.blendFunction,
								scale: properties.scale,
							},
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.HBAO:
					{
						const definition: IHBAOEffectDefinition = this
							._effectDefinitions[i]
							.definition as IHBAOEffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.HBAO,
							token: this._effectDefinitions[i].token,
							properties: {
								resolutionScale: properties.resolutionScale,
								spp: properties.spp,
								distance: properties.distance,
								distanceIntensity: properties.distanceIntensity,
								intensity: properties.intensity,
								bias: properties.bias,
								thickness: properties.thickness,
								color:
									properties.color !== undefined
										? this._converter.toHexColor(
												properties.color,
											)
										: undefined,
								iterations: properties.iterations,
								radius: properties.radius,
								rings: properties.rings,
								lumaPhi: properties.lumaPhi,
								mode: properties.mode,
								specularOcclusion: properties.specularOcclusion,
								excludeGems: properties.excludeGems,
								depthPhi: properties.depthPhi,
								normalPhi: properties.normalPhi,
								samples: properties.samples,
							},
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.HUE_SATURATION:
					{
						const definition: IHueSaturationEffectDefinition = this
							._effectDefinitions[i]
							.definition as IHueSaturationEffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.HUE_SATURATION,
							token: this._effectDefinitions[i].token,
							properties: {
								blendFunction: properties.blendFunction,
								hue: properties.hue,
								saturation: properties.saturation,
							},
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.NOISE:
					{
						const definition: INoiseEffectDefinition = this
							._effectDefinitions[i]
							.definition as INoiseEffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.NOISE,
							token: this._effectDefinitions[i].token,
							properties: {
								blendFunction: properties.blendFunction,
								premultiply: properties.premultiply,
							},
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.PIXELATION:
					{
						const definition: IPixelationEffectDefinition = this
							._effectDefinitions[i]
							.definition as IPixelationEffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.PIXELATION,
							token: this._effectDefinitions[i].token,
							properties: {
								granularity: properties.granularity,
							},
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.SSAO:
					{
						const definition: ISSAOEffectDefinition = this
							._effectDefinitions[i]
							.definition as ISSAOEffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.SSAO,
							token: this._effectDefinitions[i].token,
							properties: {
								resolutionScale: properties.resolutionScale,
								spp: properties.spp,
								distance: properties.distance,
								distanceIntensity: properties.distanceIntensity,
								intensity: properties.intensity,
								color:
									properties.color !== undefined
										? this._converter.toHexColor(
												properties.color,
											)
										: undefined,
								iterations: properties.iterations,
								radius: properties.radius,
								rings: properties.rings,
								lumaPhi: properties.lumaPhi,
								mode: properties.mode,
								specularOcclusion: properties.specularOcclusion,
								algorithm: properties.algorithm,
								excludeGems: properties.excludeGems,
								depthPhi: properties.depthPhi,
								normalPhi: properties.normalPhi,
								samples: properties.samples,
							},
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.SSR:
					{
						const definition: ISSREffectDefinition = this
							._effectDefinitions[i]
							.definition as ISSREffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.SSR,
							token: this._effectDefinitions[i].token,
							properties: {
								intensity: properties.intensity,
								maxRoughness: properties.maxRoughness,
								steps: properties.steps,
								distance: properties.distance,
								thickness: properties.thickness,
								compositing: properties.compositing,
								refineHits: properties.refineHits,
								tracer: properties.tracer,
								enableOnMobile: properties.enableOnMobile,
							},
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.SCANLINE:
					{
						const definition: IScanlineEffectDefinition = this
							._effectDefinitions[i]
							.definition as IScanlineEffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.SCANLINE,
							token: this._effectDefinitions[i].token,
							properties: {
								blendFunction: properties.blendFunction,
								density: properties.density,
							},
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.SEPIA:
					{
						const definition: ISepiaEffectDefinition = this
							._effectDefinitions[i]
							.definition as ISepiaEffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.SEPIA,
							token: this._effectDefinitions[i].token,
							properties: {
								blendFunction: properties.blendFunction,
							},
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.TILT_SHIFT:
					{
						const definition: ITiltShiftEffectDefinition = this
							._effectDefinitions[i]
							.definition as ITiltShiftEffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.TILT_SHIFT,
							token: this._effectDefinitions[i].token,
							properties: {
								blendFunction: properties.blendFunction,
								offset: properties.offset,
								rotation: properties.rotation,
								focusArea: properties.focusArea,
								feather: properties.feather,
								kernelSize: properties.kernelSize,
							},
						});
					}
					break;

				case POST_PROCESSING_EFFECT_TYPE.VIGNETTE:
					{
						const definition: IVignetteEffectDefinition = this
							._effectDefinitions[i]
							.definition as IVignetteEffectDefinition;
						const properties = definition.properties || {};
						effects.push({
							type: POST_PROCESSING_EFFECT_TYPE.VIGNETTE,
							token: this._effectDefinitions[i].token,
							properties: {
								blendFunction: properties.blendFunction,
								technique: properties.technique,
								offset: properties.offset,
								darkness: properties.darkness,
							},
						});
					}
					break;

				// these effects have their own managers and are not listed here
				case POST_PROCESSING_EFFECT_TYPE.GOD_RAYS:
				case POST_PROCESSING_EFFECT_TYPE.OUTLINE:
				case POST_PROCESSING_EFFECT_TYPE.SELECTIVE_BLOOM:
				default:
			}
		}

		return effects;
	}

	public init(): void {
		OverrideMaterialManager.workaroundEnabled = true;

		const initComposer = () => {
			this._composer = this.createComposer();
			// EffectComposer disables autoClear, we enable/disable this in the postprocessing render loop
			this._renderingEngine.renderer.autoClear = true;

			// create anti-aliasing effects and passes
			this._fxaaEffect = new FXAAEffect();
			this._smaaEffect = new SMAAEffect({preset: SMAAPreset.ULTRA});
			this._renderPass = new RenderPass(
				this._renderingEngine.scene,
				this._renderingEngine.camera,
			);
			this._ssaaRenderPass = new SSAARenderPass(
				this._renderingEngine.scene,
				this._renderingEngine.camera,
			);
		};

		if (this._sceneExtents === 0) {
			const token = this._eventEngine.addListener(
				EVENTTYPE.SCENE.SCENE_BOUNDING_BOX_CHANGE,
				async (e: IEvent) => {
					const viewerEvent = <ISceneEvent>e;
					if (viewerEvent.viewportId === this._renderingEngine.id) {
						if (
							vec3.distance(
								viewerEvent.boundingBox!.min,
								viewerEvent.boundingBox!.max,
							) > 0
						) {
							initComposer();
							this.changeEffectPass();
							this._eventEngine.removeListener(token);
						}
					}
				},
			);
		} else {
			initComposer();
		}
	}

	public removeEffect(token: string): boolean {
		const effectToRemove = this._effectDefinitions.find(
			(e) => e.token === token,
		);
		if (effectToRemove) {
			this._effectDefinitions.splice(
				this._effectDefinitions.indexOf(effectToRemove),
				1,
			);
			this.recordChange();
		}

		if (this._godRaysManagers[token]) {
			delete this._godRaysManagers[token];
			this._renderingEngine.materialBatchManager.syncLightSources();
		}
		if (this._outlineManagers[token]) {
			this._outlineManagers[token].clearSelection();
			delete this._outlineManagers[token];
		}
		if (this._selectiveBloomManagers[token]) {
			this._selectiveBloomManagers[token].clearSelection();
			delete this._selectiveBloomManagers[token];
		}

		this.changeEffectPass();
		return true;
	}

	/**
	 * Something in the scene changed: the screen-space reflections must not
	 * reflect the frame before the change.
	 */
	public invalidateHistory(): void {
		this._ssrEffect?.effect.invalidate();
	}

	/**
	 * Whether the next frames leave the ambient occlusion out (SS-10553,
	 * set by the rendering manager while the camera moves).
	 */
	public ambientOcclusionSuspended = false;

	/**
	 * SS-10872: whether the reflection noise stays fixed in the next frames
	 * (set by the rendering manager while the camera moves).
	 */
	public set reflectionNoiseFixed(value: boolean) {
		this._reflectionNoiseFixed = value;
		if (this._ssrEffect) this._ssrEffect.effect.fixedNoise = value;
	}

	/**
	 * SS-10762: sets the fraction of the drawing buffer the next frames are
	 * rendered at. The caller then calls {@link resize} when this returns
	 * true. Manual post-processing is never scaled: its passes are not ours.
	 *
	 * @returns whether the scale changed
	 */
	public setRenderScale(scale: number): boolean {
		const next = this._manualPostProcessing || !this._composer ? 1 : scale;
		if (next === this._renderScale) return false;
		this._renderScale = next;
		return true;
	}

	/**
	 * SS-10881: whether the frames after a movement may be sharpened at full
	 * size (set by the rendering manager each frame): the last moving frame
	 * was below full size.
	 */
	public sharpenAtFullSize = true;

	/**
	 * Whether the passes end with the bicubic upscale pass. SS-10881: it stays
	 * in the chain while moving frames can be smaller, so a scale step does not
	 * rebuild the chain.
	 */
	private wantsUpscalePass(): boolean {
		return (
			(this._renderingEngine.renderScaleFilter === "bicubic" ||
				this._renderingEngine.renderScaleFilter === "sharp") &&
			this._renderingEngine.scalesWhileMoving &&
			!this._manualPostProcessing
		);
	}

	/**
	 * SS-10796: which temporal pass the chain wants: the filter ("taa"), only
	 * the cross-fade after a stop ("fade", while the frames render smaller
	 * than the drawing buffer without the filter), or none.
	 */
	private temporalMode(): "off" | "taa" | "fade" {
		if (this._manualPostProcessing) return "off";
		const mobile = this._systemInfo.isMobile === true;
		const filter = mobile
			? this._temporalAntiAliasingMobile
			: this._temporalAntiAliasing;
		// with "ssaa" the filter needs the depth copy of another effect
		const filterBuildable =
			(mobile
				? this._antiAliasingTechniqueMobile
				: this._antiAliasingTechnique) !==
				ANTI_ALIASING_TECHNIQUE.SSAA || this.wantsDepthBlit();
		if (filter && filterBuildable) return "taa";
		// the cross-fade runs in the still frames of the HDR accumulation
		const frames = mobile
			? this._renderingEngine.accumulationFramesMobile
			: this._renderingEngine.accumulationFrames;
		return this._renderingEngine.scalesWhileMoving &&
			this._hdrAccumulation &&
			frames > 1 &&
			this._composer?.inputBuffer.texture.type === THREE.HalfFloatType
			? "fade"
			: "off";
	}

	/** Whether the composer has to copy the scene depth for the effects. */
	private wantsDepthBlit(): boolean {
		return (
			this._ssrEffect !== undefined ||
			this._effects.some(
				(e) => e.effect instanceof BackgroundMaskedBloomEffect,
			)
		);
	}

	/**
	 * SS-10796: the share of the sharpening of the "sharp" filter the next
	 * frame gets (0..1). Full below scale 1; at full size only while the frame
	 * still shows the kept filtered image, fading out with the cross-fade to
	 * the mean. Never for a screenshot. SS-10881: at full size only when the
	 * last moving frame was below full size ({@link sharpenAtFullSize}).
	 */
	private sharpenWeight(): number {
		if (
			this._renderingEngine.renderScaleFilter !== "sharp" ||
			this._singleFrame
		)
			return 0;
		if (this._renderScale < 1) return 1;
		if (!this.sharpenAtFullSize) return 0;
		return this._temporalAntiAliasingPass?.sharpenWeight ?? 0;
	}

	/**
	 * Whether the next frame stays on screen, as a frame of an accumulated
	 * still image does (SS-10767, set by the rendering manager): without a
	 * previous frame, it is then drawn until its reflections have settled.
	 */
	public settleReflections = false;

	/**
	 * Builds the passes again when the camera changed since they were built.
	 * The rendering manager calls it before the frame too (SS-10519), so
	 * the passes are built and compiled before the frame that draws them,
	 * not inside it.
	 */
	/** Builds the passes again for a new camera. Returns whether it did. */
	public updateCamera(camera: THREE.Camera): boolean {
		const cameraId = `${camera.id}_${camera.type}${camera.type === "PerspectiveCamera" ? "" : "_" + camera.up.toArray().toString()}`;
		if (cameraId === this._currentCameraId) return false;
		this._currentCameraId = cameraId;
		this.changeEffectPass();
		return true;
	}

	/**
	 * @param single true when this frame is drawn on its own (a screenshot),
	 * not as one frame of the render loop
	 */
	public render(deltaTime: number, camera: THREE.Camera, single = false) {
		if (!this._composer) return;

		// SS-10762: the bicubic pass is added or removed with the settings
		// (SS-10796: and the temporal pass, which a scale below 1 needs)
		if (
			this.wantsUpscalePass() !== this._hasUpscalePass ||
			this.temporalMode() !== this._temporalMode
		)
			this.changeEffectPass();
		this._singleFrame = single;

		// SS-10553: set on every frame, effects may have been added since
		for (const e of this._effects)
			if (e.effect instanceof AOEffect)
				e.effect.suspended = this.ambientOcclusionSuspended;
		if (this._shadingAOEffect)
			this._shadingAOEffect.effect.suspended =
				this.ambientOcclusionSuspended;

		this.updateCamera(camera);
		const currentToneMapping = this._renderingEngine.renderer.toneMapping;
		const currentClearColor = this._renderingEngine.renderer.getClearColor(
			new THREE.Color(),
		);
		const convertedClearColor = currentClearColor
			.clone()
			.convertSRGBToLinear();

		this._renderingEngine.renderer.toneMapping = THREE.NoToneMapping;
		this._renderingEngine.renderer.setClearColor(convertedClearColor);
		this._renderingEngine.renderer.setClearAlpha(
			this._renderingEngine.rendererClearAlpha,
		);
		this._renderingEngine.renderer.autoClear = false;

		this._composer.setMainCamera(camera);
		GemMaterial.hdrOutputUniform.value =
			this._composer.inputBuffer.texture.type === THREE.HalfFloatType
				? 1
				: 0;
		this._composer.render();
		// The reflections read the previous frame. Draw the frame again when
		// it had none (new effect, resize), and for a single frame such as a
		// screenshot, whose previous frame may show the scene before a change.
		const ssrState = this._ssrEffect?.effect.takeFrameState() ?? "none";
		if (ssrState === "invalid" || (single && ssrState === "valid")) {
			// A frame without a previous frame that stays on screen (a frame of
			// a still image, a screenshot) is drawn several times, so that its
			// reflections do not show an image without reflections (SS-10767).
			// Other frames (moving, resizing) are followed by more frames that
			// settle them. Every drawing uses the noise offset of the frame,
			// and the HDR mean and the temporal filter take the last one only.
			const noise =
				this._renderingEngine.materialLoader.screenSSRUniforms
					.sdvSSRNoise;
			const offset = noise.value;
			const draws =
				ssrState === "invalid" && (this.settleReflections || single)
					? SSR_SETTLE_DRAWS
					: 1;
			for (let i = 0; i < draws; i++) {
				this._hdrAccumulationPass?.discardLastFrame();
				this._temporalAntiAliasingPass?.discardLastFrame();
				noise.value = offset;
				this._composer.render();
				// still nothing to reflect (no depth yet): drawing again
				// would not change the frame
				if (this._ssrEffect!.effect.takeFrameState() === "invalid")
					break;
			}
		}
		GemMaterial.hdrOutputUniform.value = 0;

		this._renderingEngine.renderer.toneMapping = currentToneMapping;
		this._renderingEngine.renderer.autoClear = true;
		this._renderingEngine.renderer.setClearColor(currentClearColor);
	}

	/**
	 * @param scaleOnly only the render scale changed, not the canvas
	 * (SS-10796): the temporal pass keeps its image
	 */
	public resize(width: number, height: number, scaleOnly = false) {
		if (!this._composer) return;

		this._temporalAntiAliasingPass?.keepHistoryOnResize(scaleOnly);

		// SS-10519: no compile is requested here. A shown viewport resizes
		// inside the frame, where a compile would come too late; the
		// rendering manager requests one when it resizes a hidden viewport.
		this._lastSize = {width, height};

		// Effect targets are sized here and are not updated again by the
		// composer. When the pixel ratio is below 1, the drawing buffer is
		// smaller than the CSS size; use that buffer so those targets stay
		// inside maximumRenderingSize. A ratio above 1 keeps the CSS size.
		const drawingBuffer = new THREE.Vector2();
		this._renderingEngine.renderer.getDrawingBufferSize(drawingBuffer);
		// SS-10762: the passes render at a fraction of the drawing buffer
		// (never below one pixel); the canvas stays as it is
		const scale = this._renderScale;
		const scaled = (value: number) =>
			scale < 1 ? Math.max(1, Math.round(value * scale)) : value;
		const effectWidth = scaled(Math.min(width, drawingBuffer.width));
		const effectHeight = scaled(Math.min(height, drawingBuffer.height));

		this.effects.forEach((e) => {
			if (e.effect.setSize) e.effect.setSize(effectWidth, effectHeight);
		});

		this._renderPass!.setSize(effectWidth, effectHeight);
		this._ssaaRenderPass!.setSize(effectWidth, effectHeight);
		this._effectPasses?.forEach((pass) =>
			pass.setSize(effectWidth, effectHeight),
		);
		if (scale >= 1) {
			this._composer.setSize(width, height);
			return;
		}
		// What EffectComposer.setSize does, at the smaller size and without
		// touching the renderer, which keeps the full drawing buffer.
		const bufferWidth = scaled(drawingBuffer.width);
		const bufferHeight = scaled(drawingBuffer.height);
		this._composer.inputBuffer.setSize(bufferWidth, bufferHeight);
		this._composer.outputBuffer.setSize(bufferWidth, bufferHeight);
		// not in the type declarations of the composer
		(
			this._composer as unknown as {
				depthRenderTarget: THREE.WebGLRenderTarget | null;
			}
		).depthRenderTarget?.setSize(bufferWidth, bufferHeight);
		for (const pass of this._composer.passes)
			pass.setSize(bufferWidth, bufferHeight);
	}

	public saveSettings(settingsEngine: SettingsEngine) {
		settingsEngine.settings.postprocessing.antiAliasingTechnique =
			this.antiAliasingTechnique;
		settingsEngine.settings.postprocessing.antiAliasingTechniqueMobile =
			this.antiAliasingTechniqueMobile;
		settingsEngine.settings.postprocessing.enablePostProcessingOnMobile =
			this.enablePostProcessingOnMobile;
		settingsEngine.settings.postprocessing.ssaaSampleLevel =
			this.ssaaSampleLevel;
		// the tokens are not saved, and the effect types and properties that
		// settings 7.1 don't know are left out (copies, the definitions stay)
		const effects = this.getPostProcessingEffectsArray().flatMap((e) => {
			const allowed = SETTINGS_7_1_EFFECT_PROPERTIES[e.type];
			if (!allowed) return [];
			const source = (e.properties ?? {}) as Record<string, unknown>;
			const properties: Record<string, unknown> = {};
			for (const key of allowed)
				if (source[key] !== undefined) properties[key] = source[key];
			return [{type: e.type, properties}];
		});
		settingsEngine.settings.postprocessing.effects =
			effects as typeof settingsEngine.settings.postprocessing.effects;
	}

	public updateEffect(
		token: string,
		definition: IPostProcessingEffectDefinition,
	) {
		const effectDefinition = this._effectDefinitions.find(
			(e) => e.token === token,
		);
		if (!effectDefinition) return;
		this.removeEffect(token);
		this.addEffect(definition, token);
	}

	// #endregion Public Methods (13)

	// #region Private Methods (3)

	/**
	 * SS-10519: the programs of the chain are compiled before the next frame
	 * ({@link compileDraws}).
	 */
	private requestCompile(): void {
		this._renderingEngine.renderingManager?.requestPostProcessingCompile();
	}

	/** Records a change of the post-processing in the scene state. */
	private recordChange(): void {
		this._renderingEngine.sceneTreeManager?.recordChannel("postProcessing");
	}

	private createComposer(): EffectComposer {
		let frameBufferType: THREE.TextureDataType = THREE.UnsignedByteType;
		if (this._hdr) {
			if (this.isHalfFloatRenderingSupported()) {
				frameBufferType = THREE.HalfFloatType;
			} else {
				this._logger.warn(
					"PostProcessingManager.createComposer: HDR post-processing is not supported by this device, falling back to 8-bit buffers.",
				);
			}
		}

		return new EffectComposer(this._renderingEngine.renderer, {
			frameBufferType,
		});
	}

	private isHalfFloatRenderingSupported(): boolean {
		const extensions = this._renderingEngine.renderer.extensions;

		return (
			extensions.has("EXT_color_buffer_float") ||
			extensions.has("EXT_color_buffer_half_float")
		);
	}

	/**
	 * Adds an AO effect. In the "shading" mode the effect is applied by the
	 * materials, only the first such effect can do that. Any further one is
	 * composited like in the "composite" mode.
	 */
	private addAOEffect(
		token: string,
		effect: AOEffect,
		mode: "composite" | "shading" | undefined,
		specularOcclusion: "physical" | "uniform" | undefined,
	) {
		// SS-10519: an option that builds a new program is compiled before
		// the next frame, as a rebuilt chain is
		effect.onProgramChange = () => this.requestCompile();
		if (mode === "shading" && !this._shadingAOEffect) {
			this._shadingAOEffect = {
				token,
				effect,
				uniformSpecular: specularOcclusion === "uniform",
			};
		} else {
			this._effects.push({token, effect});
		}
	}

	private addPassToEffectComposer(pass: Pass, index?: number) {
		if (this._composer) {
			try {
				this._composer.addPass(pass, index);
			} catch {
				// in this case a WebGL error is thrown, when the WebGL context is lost
				// as we already throw an error in the rendering engine, we can ignore this error here
				// https://developer.mozilla.org/en-US/docs/Web/API/WebGLRenderingContext/getContextAttributes
			}
		}
	}

	// #endregion Private Methods (3)
}
