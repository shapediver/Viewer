import {AnimationEngine} from "@shapediver/viewer.rendering-engine.animation-engine";
import {AnimationFrameEngine} from "@shapediver/viewer.rendering-engine.animation-frame-engine";
import {
	CAMERA_TYPE,
	PerspectiveCamera,
	PerspectiveCameraControls,
} from "@shapediver/viewer.rendering-engine.camera-engine";
import {type IManager} from "@shapediver/viewer.rendering-engine.rendering-engine";
import {type ITree, Tree} from "@shapediver/viewer.shared.node-tree";
import {
	Converter,
	EventEngine,
	EVENTTYPE,
	EVENTTYPE_VIEWPORT,
	Logger,
	StateEngine,
	SystemInfo,
} from "@shapediver/viewer.shared.services";
import {
	BUSY_MODE_DISPLAY,
	type ICameraEvent,
	type IViewportSceneStateEvent,
	type IViewportUpdatedEvent,
	LOADING_PHASE,
	RENDERER_TYPE,
	TONE_MAPPING,
} from "@shapediver/viewer.shared.types";
import {RenderPass} from "postprocessing";
import * as Stats from "stats.js";
import * as THREE from "three";
import {
	isSoftwareRendererName,
	registerSoftwareRenderer,
} from "../loaders/SoftwarePrefilter";
import {GemMaterial} from "../materials/GemMaterial";
import {shadowShapeKey} from "../materials/shadowShape";
import {BatchedLines} from "../objects/BatchedLines";
import {renderInScope} from "../objects/SDObject";
import {RenderingEngine} from "../RenderingEngine";
import {
	LoadingOverlay,
	type LoadingProgressUpdate,
	type RenderingBranding,
} from "./LoadingOverlay";
import {
	shaderProgressCounts,
	shaderProgressReport,
} from "./LoadingProgressManager";
import {
	canWaitForParallelCompile,
	dropParallelCompileProbe,
	ParallelCompileWait,
	startParallelCompileProbe,
} from "./ParallelCompileStatus";
import {
	inverseToneMapping,
	toneMapping,
} from "./postprocessing/effects/tone-mapping/inverseToneMapping";
import {ToneMappingEffect} from "./postprocessing/effects/tone-mapping/ToneMappingEffect";
import {SSAARenderPass} from "./postprocessing/SSAARenderPass";
import {SSREffect} from "./postprocessing/ssr/SSREffect";
import {StillFrameAccumulator} from "./postprocessing/StillFrameAccumulator";
import {installSeededRenderListSort} from "./RenderListOrder";
import {updateMorphWeights} from "./sceneTree/SceenTreeManagerUtils";
import {SHADOW_MAP_CHANNEL_INDICES} from "./sceneTree/sceneState";
import {SceneTreeManager} from "./SceneTreeManager";

/** The three.js tone mapping of an engine tone mapping. */
const toThreeToneMapping = (value: TONE_MAPPING): THREE.ToneMapping => {
	switch (value) {
		case TONE_MAPPING.LINEAR:
			return THREE.LinearToneMapping;
		case TONE_MAPPING.REINHARD:
			return THREE.ReinhardToneMapping;
		case TONE_MAPPING.CINEON:
			return THREE.CineonToneMapping;
		case TONE_MAPPING.ACES_FILMIC:
			return THREE.ACESFilmicToneMapping;
		case TONE_MAPPING.AGX:
			return THREE.AgXToneMapping;
		case TONE_MAPPING.NEUTRAL:
			return THREE.NeutralToneMapping;
		case TONE_MAPPING.NONE:
		default:
			return THREE.NoToneMapping;
	}
};

/** Objects waiting for a compile at which the set is first pruned. */
const COMPILE_SET_PRUNE = 1024;

/**
 * SS-10687: the beauty fade is drawn in this many steps, evenly in time.
 * Display frames between two steps are not drawn.
 */
const BEAUTY_FADE_STEPS = 16;

/**
 * SS-10504: how long the first frame after a restored WebGL context waits
 * for the environment maps to be prefiltered again, in milliseconds.
 */
const CONTEXT_RESTORE_MAP_WAIT = 5000;

/**
 * SS-10738: the frames drawn on a still camera with screen space reflections
 * and without accumulation. Each reflects the one before, so the last one
 * shows this many reflections of reflections.
 */
const STILL_REFLECTION_FRAMES = 8;

/**
 * SS-10744: with temporal anti-aliasing, the HDR mean of the still frames is
 * shown alone from this many frames on; before, it is cross-faded from the
 * filtered image of the moving frames.
 */
const TEMPORAL_FADE_FRAMES = 8;

/**
 * SS-10743: with settleReflectionsOverFrames, the first frame of a still
 * image is drawn on this many more frames before the mean goes on. The first
 * frame draws twice (its reflections had no previous frame), so the frame
 * that enters the mean is the sixth drawing, as with the settle drawings of
 * SS-10767 in one frame.
 */
const SETTLE_SPREAD_FRAMES = 4;

/**
 * SS-10743: renderScaleWhileMovingMin. The moving frames' render scale is
 * lowered by one step when the median time between this many moving frames
 * is above ADAPTIVE_SCALE_SLOW ms, and raised by one step when it is below
 * ADAPTIVE_SCALE_FAST ms (60 Hz: 16.7 ms per frame, a missed frame 33 ms).
 * SS-10881: the first decision of a movement, if it lowers the scale, jumps
 * at least one step, to the scale whose pixel count fits
 * ADAPTIVE_SCALE_TARGET ms. The first ADAPTIVE_SCALE_SKIP frames of a
 * movement are not sampled (the shader roll-back frame, start hitches).
 */
const ADAPTIVE_SCALE_SAMPLES = 8;
const ADAPTIVE_SCALE_SKIP = 2;
const ADAPTIVE_SCALE_SLOW = 22;
const ADAPTIVE_SCALE_FAST = 14;
const ADAPTIVE_SCALE_STEP = 0.1;
const ADAPTIVE_SCALE_TARGET = 16;

/** SS-10881: removes the float error of repeated scale steps. */
const roundScale = (scale: number): number => Math.round(scale * 1e6) / 1e6;

/**
 * SS-10805: how many estimated program variants one compile slice holds
 * while the viewport is hidden. A slice is compiled in one frame.
 */
const COMPILE_PROGRAMS_PER_FRAME = 4;

/** SS-10805: the MeshPhysicalMaterial options that change its program. */
const PHYSICAL_FEATURES = [
	"clearcoat",
	"sheen",
	"iridescence",
	"anisotropy",
	"transmission",
	"dispersion",
];

/** The part of a three.js WebGLProgram that the compile gate reads. */
interface IProgramStatus {
	isReady(): boolean;
	/** Finishes the link of the program (three.js runs `onFirstUse`). */
	getUniforms?(): unknown;
}

/** SS-10805: the objects one frame compiles, and their estimated keys. */
interface ICompileSlice {
	objects: Set<THREE.Object3D>;
	keys: Set<string>;
}

/**
 * Where a frame draws the scene. three.js builds a program per material for
 * each: onto the canvas with the renderer's output colour space and tone
 * mapping (`canvas`), through the post-processing without tone mapping onto
 * the canvas (`composerCanvas`, a scene pass that is the last pass) or into
 * the composer's render target in linear colour (`composerTarget`).
 */
type SceneDraw = "canvas" | "composerCanvas" | "composerTarget";

export class RenderingManager implements IManager {
	// #region Properties (31)

	private readonly _animationEngine: AnimationEngine =
		AnimationEngine.instance;
	private readonly _animationFrameEngine: AnimationFrameEngine =
		AnimationFrameEngine.instance;
	private readonly _converter: Converter = Converter.instance;
	private readonly _eventEngine: EventEngine = EventEngine.instance;
	private readonly _logger: Logger = Logger.instance;
	private readonly _stateEngine: StateEngine = StateEngine.instance;
	private readonly _systemInfo: SystemInfo = SystemInfo.instance;
	private readonly _tree: ITree = Tree.instance;

	private _activeRendering: boolean = true;
	private _cameraChanged: boolean = false;
	private _compileSkippedFrame: boolean = false;
	private _compileAll: boolean = false;
	private _firstCompilePending: boolean = true;
	private _compileObjects = new Set<THREE.Object3D>();
	/** An object was requested since the last compile, kept or not. */
	private _compileRequested: boolean = false;
	/** The size of the set at which the objects that left the scene go. */
	private _pruneAt: number = COMPILE_SET_PRUNE;
	/**
	 * The programs the frame waits for, one batch per compile. SS-10836: each
	 * batch has the time limit of its own wait (SS-10786), counted from its
	 * compile.
	 */
	private _compileBatches: {
		programs: Set<IProgramStatus>;
		wait: ParallelCompileWait;
	}[] = [];
	/**
	 * SS-10805: objects still to compile while the viewport is hidden, in
	 * slices of {@link COMPILE_PROGRAMS_PER_FRAME} estimated programs. One
	 * slice per frame.
	 */
	private _compileSlices: ICompileSlice[] = [];
	private readonly _compileSliceOfKey = new Map<string, ICompileSlice>();
	private readonly _compileSliceObjects = new Set<THREE.Object3D>();
	private _compileSliceCamera: THREE.Camera | null = null;
	/** The programs before the first pending slice; the wait starts after the last. */
	private _compileSlicesBefore: Set<IProgramStatus> | null = null;
	/**
	 * SS-10805: the programs the compiles of this loading cycle created while
	 * the viewport was hidden. They give the shaders progress.
	 */
	private _cyclePrograms = new Set<IProgramStatus>();
	/** SS-10805: the programs of the cycle whose link was finished here. */
	private _cycleLinked = new Set<IProgramStatus>();
	/** SS-10805: the shaders counts last reported in this cycle. */
	private _shadersReported: {done: number; total: number} | null = null;
	/** The draw the whole scene was last compiled for. */
	private _compiledFor: SceneDraw | null = null;
	/** The depth materials of {@link compileShadowDepth}, one per side. */
	private readonly _shadowDepthMaterials = new Map<
		THREE.Side,
		THREE.MeshDepthMaterial
	>();
	/** Bound while compiling for a draw into a render target. */
	private readonly _compileRenderTarget = new THREE.WebGLRenderTarget(1, 1, {
		depthBuffer: false,
	});
	/** The post-processing chain changed since its programs were compiled. */
	private _postProcessingCompileRequested: boolean = false;
	/**
	 * The passes were built again for the next show of the viewport, before
	 * the compile (SS-10519).
	 */
	private _rebuiltForShow: boolean = false;
	/**
	 * The canvas or the targets were resized before the frame (while the
	 * viewport was hidden): the next frame counts as resized (SS-10519).
	 */
	private _resizedBeforeFrame: boolean = false;
	/** SS-10796: the last resize changed the render scale only. */
	private _scaleOnlyResize = false;
	/**
	 * SS-10796: a frame that is not a frame of the loop resized the canvas, so
	 * the history of the temporal pass belongs to the old canvas.
	 */
	private _canvasResizedBeforeFrame = false;
	/** Objects hidden at the last switch of the draw, not compiled for it. */
	private _hiddenNotCompiled = new Set<THREE.Object3D>();
	/** The grid and ground plane objects among them, shown without update. */
	private _hiddenEnvironmentNotCompiled = new Set<THREE.Object3D>();
	private _lightSignature: string | null = null;
	/** The lights of the scene, see {@link trackLight}. */
	private readonly _lights = new Set<THREE.Light>();
	/** The canvas whose WebGL context events are handled (SS-10504). */
	private _contextCanvas?: HTMLCanvasElement;
	/**
	 * SS-10504: nothing is drawn from the loss of the WebGL context until
	 * the content three.js cannot restore by itself is drawn again.
	 */
	private _contextUnavailable: boolean = false;
	/** Counts restores, so that a late end of an older one is ignored. */
	private _contextRestoreCount: number = 0;
	private _continuousRendering: boolean = false;
	private _continuousShadowMapUpdate: boolean = false;
	private _height: number = 0;
	private _hasPresentedFrame: boolean = false;
	private _hidden: boolean = true;
	// The viewport was visible once (`VIEWPORT_VISIBLE` was sent).
	private _hasBeenVisible: boolean = false;
	private _hiddenCamera: THREE.PerspectiveCamera =
		new THREE.PerspectiveCamera();
	private _hiddenRenderTarget: THREE.WebGLRenderTarget =
		new THREE.WebGLRenderTarget();
	private _hideLogo: boolean = false;
	/** A hidden viewport waited for environment maps on the last tick. */
	private _waitedForMaps: boolean = false;
	private _lastSize: {
		adjustedWidth: number;
		adjustedHeight: number;
		width: number;
		height: number;
	} = {
		adjustedWidth: 0,
		adjustedHeight: 0,
		width: 0,
		height: 0,
	};
	private _lightSizeUVEnd = 0.15;
	private _lightSizeUVStart = 0.025;
	private _maxTextureUnits: number = 0;
	private _minimalRendering: boolean = false;
	private _noWebGL: boolean = false;
	private _pixelRatioOverride?: number;
	private _restoreInteractiveShaders: boolean = false;
	private _runningAnimation: boolean = false;
	private _sizeChanged: boolean = false;
	private _softShadowRenderingActive: boolean = false;
	private _softShadowRenderingDurationActive: number = 0;
	/** SS-10687: the fade step of the last tick, 0 to BEAUTY_FADE_STEPS. */
	private _beautyFadeLastStep: number = 0;
	private _softShadowRenderingTimeout: ReturnType<typeof setTimeout> | null =
		null;
	/**
	 * SS-10392: nothing fades and the frame on screen is the settled one.
	 * The countdown only sends BEAUTY_RENDERING_FINISHED when it ends.
	 */
	private _settledOnScreen = false;
	/**
	 * SS-10681: the Stats.js panels, created the first time the statistics are
	 * shown. While they are hidden nothing is drawn into their canvases.
	 */
	private _stats?: {
		stats: InstanceType<typeof Stats.default>[];
		begin: () => void;
		end: () => void;
	};
	private _statsDisplayed = false;
	private _loadingOverlay?: LoadingOverlay;
	private _usingSwiftShader: boolean = false;
	private _width: number = 0;
	private _accumulator?: StillFrameAccumulator;
	/** The programs of the accumulator were compiled (and waited for). */
	private _accumulatorCompiled = false;
	private _backgroundInHdr?: {
		key: string;
		color: THREE.Color;
		/** the value in the buffer: linear, premultiplied with the alpha */
		stored: [number, number, number];
		/**
		 * per channel, what the tone-mapped background is multiplied by to
		 * show the clear colour: 1, or above 1 where `stored` is capped
		 */
		scale: [number, number, number];
	};
	// whether the current mean is averaged by the post-processing in HDR
	private _accumulatedInHdr = false;
	/** SS-10610: the frame drawn last was the first frame of a mean. */
	private _previousFrameStartedMean = false;
	/** SS-10743: frames that still draw the first frame of the mean again. */
	private _settleFramesLeft = 0;
	/**
	 * SS-10743: the render scale of moving frames chosen from their frame
	 * times, between renderScaleWhileMovingMin and renderScaleWhileMoving.
	 * Each movement starts again at renderScaleWhileMoving.
	 */
	private _adaptiveScale?: number;
	private _adaptiveScaleSamples: number[] = [];
	/**
	 * SS-10881: the scale was decided once in the current movement. The first
	 * decision may jump several steps, the later ones take one step.
	 */
	private _adaptiveScaleDecided = false;
	/**
	 * SS-10881: the first frames of a movement still to skip (the roll-back
	 * of the interactive shaders and start hitches are not samples).
	 */
	private _adaptiveScaleSkip = ADAPTIVE_SCALE_SKIP;
	/**
	 * SS-10881: the last moving frame was drawn below full size. Only then
	 * the frames after the stop are sharpened (no jump at the stop).
	 */
	private _lastMovingFrameSmall = false;
	/**
	 * SS-10738: the still frames with reflections drawn without a mean since
	 * the last change, -1 right after a change, undefined when the frame drawn
	 * last was not one.
	 */
	private _stillReflectionFrames?: number;
	/** SS-10738: the reflections those still frames were drawn with. */
	private _stillReflectionEffect?: SSREffect;
	/** SS-10738: the still frame drawn last updated the shadow map. */
	private _stillShadowMapUpdated = false;
	/** lightSizeUV and blending of the last fade frame */
	private _beautyShadowState?: [number, number];
	private _updateShadowMapInNextRender: boolean = false;
	/**
	 * SS-10566: the largest revision of a shadow map channel
	 * (SHADOW_MAP_CHANNELS) that a shadow map redraw was requested for.
	 */
	private _shadowMapRevision = 0;
	/** SS-10566: rises on every redraw of the shadow map. */
	private _shadowMapVersion = 0;
	/**
	 * SS-10553: "moving" from CAMERA_START, "stopping" after CAMERA_END until
	 * the beauty rendering starts. Both count as a moving camera.
	 */
	private _cameraMotion: "none" | "moving" | "stopping" = "none";
	/** The camera whose CAMERA_START began the moving phase. */
	private _movingCameraId?: string;
	/** The soft-shadow blend of the interactive frames last applied. */
	private _interactiveBlend?: number;

	// #endregion Properties (31)

	// #region Constructors (1)

	constructor(private readonly _renderingEngine: RenderingEngine) {}

	// #endregion Constructors (1)

	// #region Public Getters And Setters (7)

	/** Whether the viewport was visible at least once (first load is over). */
	public get hasBeenVisible(): boolean {
		return this._hasBeenVisible;
	}

	public get continuousRendering(): boolean {
		return this._continuousRendering;
	}

	public set continuousRendering(value: boolean) {
		this._continuousRendering = value;
	}

	public get continuousShadowMapUpdate(): boolean {
		return this._continuousShadowMapUpdate;
	}

	public set continuousShadowMapUpdate(value: boolean) {
		this._continuousShadowMapUpdate = value;
	}

	public get minimalRendering(): boolean {
		return this._minimalRendering;
	}

	public get pixelRatioOverride(): number | undefined {
		return this._pixelRatioOverride;
	}

	public set pixelRatioOverride(value: number | undefined) {
		this._pixelRatioOverride = value;
	}

	public get usingSwiftShader(): boolean {
		return this._usingSwiftShader;
	}

	// #endregion Public Getters And Setters (7)

	// #region Public Methods (10)

	public addLogo(
		canvas: HTMLCanvasElement,
		branding: RenderingBranding,
	): HTMLDivElement {
		const logoDivElement = document.createElement("div");
		logoDivElement.style.backgroundColor = branding.backgroundColor;
		logoDivElement.classList.add("sdv-logo-container");
		canvas.parentElement?.insertBefore(
			logoDivElement,
			canvas.parentElement?.firstChild,
		);

		this._loadingOverlay = new LoadingOverlay(logoDivElement, branding);

		return logoDivElement;
	}

	public addSpinner(
		canvas: HTMLCanvasElement,
		branding: RenderingBranding,
	): HTMLDivElement {
		const spinnerDivElement = document.createElement("div");
		spinnerDivElement.classList.add("sdv-spinner-container");

		spinnerDivElement.style.visibility = "hidden";
		canvas.parentElement?.insertBefore(
			spinnerDivElement,
			canvas.parentElement?.firstChild,
		);

		if (branding.busyModeSpinner) {
			const img = new Image();
			img.src = branding.busyModeSpinner;
			img.classList.add("sdv-spinner");
			img.classList.add(
				"sdv-spinner-" +
					branding.spinnerPositioning.replace("_", "-").toLowerCase(),
			);
			spinnerDivElement.appendChild(img);
		}

		return spinnerDivElement;
	}

	/**
	 * Update the progress and the status line of the logo overlay.
	 * Does nothing if neither a progress display nor the status text is enabled.
	 */
	public updateLoadingProgress(value: LoadingProgressUpdate): void {
		this._loadingOverlay?.update(value);
	}

	public createRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer {
		const renderingProperties = {
			alpha: true,
			depth: true,
			antialias: true,
			preserveDrawingBuffer: false,
			stencil: true,
			premultipliedAlpha: true,
			canvas,
		};
		const renderer = new THREE.WebGLRenderer(renderingProperties);
		renderer.setPixelRatio(window.devicePixelRatio);
		// Every render of this renderer (the main pass, the postprocessing
		// passes, contact shadows, accumulation) runs in the render scope,
		// so fully batched branches are cut from its walk (SS-10606).
		// `compile` is not wrapped: it sees the real visibility.
		const render = renderer.render;
		const renderingEngine = this._renderingEngine;
		renderer.render = function (
			this: THREE.WebGLRenderer,
			scene: THREE.Object3D,
			camera: THREE.Camera,
		) {
			return renderInScope(renderingEngine.renderListCut, () =>
				render.call(this, scene, camera),
			);
		};

		const context = renderer.getContext();

		if (renderer.extensions.has("WEBGL_debug_renderer_info")) {
			const debugInfo = renderer.extensions.get(
				"WEBGL_debug_renderer_info",
			) as {
				UNMASKED_RENDERER_WEBGL: number;
				UNMASKED_VENDOR_WEBGL: number;
			} | null;
			if (debugInfo) {
				// const vendor = context.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL);
				const rendererInfo = context.getParameter(
					debugInfo.UNMASKED_RENDERER_WEBGL,
				);
				// Register before any PMREM generator links its GGX program: a program linked earlier keeps 256 samples (SS-10892).
				if (isSoftwareRendererName(rendererInfo))
					registerSoftwareRenderer(renderer);
				if (rendererInfo === "Google SwiftShader") {
					this._usingSwiftShader = true;
					this._logger.warn(
						"RenderingLogic.createWebGLContext: The current device is using Google SwiftShader, a CPU-based renderer. To achieve better rendering results, please enable GPU-rendering in your settings.",
					);
				}
			}
		}

		if (!renderer.extensions.has("EXT_shader_texture_lod"))
			this._minimalRendering = true;

		renderer.outputColorSpace = THREE.SRGBColorSpace;
		renderer.toneMapping = toThreeToneMapping(
			this._renderingEngine.toneMapping,
		);
		renderer.shadowMap.enabled = true;
		renderer.shadowMap.needsUpdate = true;
		renderer.shadowMap.type = THREE.BasicShadowMap;
		renderer.shadowMap.autoUpdate = false;
		renderer.localClippingEnabled = true;
		// SS-10489: three.js sorts the draws by renderOrder, then (opaque
		// only) material, then depth (opaque near to far, transparent far
		// to near). Off, the
		// draws followed the scene tree: renderOrder had no effect, separate
		// transparent objects blended in tree order and the GPU shaded hidden
		// surfaces. Batches and instanced meshes are one draw each here.
		renderer.sortObjects = true;
		// SS-10835: sort each list starting from its previous order
		installSeededRenderListSort(renderer);
		renderer.setSize(canvas.width, canvas.height);
		renderer.setClearColor(
			new THREE.Color(
				this._converter.toThreeJsColorInput(
					this._renderingEngine.clearColor,
				),
			),
			1,
		);
		this._maxTextureUnits = renderer
			.getContext()
			.getParameter(renderer.getContext().MAX_TEXTURE_IMAGE_UNITS);
		// three.js registered its own handlers in the constructor: they run
		// first, so the renderer has its new GL state when ours run
		canvas.addEventListener("webglcontextlost", this.onContextLost);
		canvas.addEventListener("webglcontextrestored", this.onContextRestored);
		this._contextCanvas = canvas;
		// SS-10786: links while the model downloads; read by the first wait
		startParallelCompileProbe(renderer, (message) =>
			this._logger.warn(`RenderingManager: ${message}`),
		);
		return renderer;
	}

	/**
	 * SS-10504: three.js prevents the default (so the browser may restore
	 * the context) and skips its draws while the context is lost. The
	 * viewer stops drawing until the context is back and its content redrawn.
	 */
	private readonly onContextLost = (): void => {
		if (this._renderingEngine.closed) return;
		this._contextUnavailable = true;
		// its programs are gone with the context
		this._accumulatorCompiled = false;
		// a restore that is still running finishes without drawing
		this._contextRestoreCount++;
		this.forgetPendingCompile();
		this._logger.warn(
			"RenderingManager: The WebGL context was lost. Rendering pauses until the browser restores it.",
		);
	};

	/**
	 * SS-10504: three.js uploads textures and geometry again and creates
	 * render targets on their next use, but their content is gone. Draw
	 * again what the viewer renders only once: the gem normal maps, the
	 * prefiltered environment maps, the shadow map and the contact shadow.
	 * Frames drawn on every render refill themselves.
	 */
	private readonly onContextRestored = (): void => {
		if (this._renderingEngine.closed) return;
		// SS-10835: three.js made a new renderLists object
		installSeededRenderListSort(this._renderingEngine.renderer);
		const restore = ++this._contextRestoreCount;
		// the probe went with the lost context: link it again for the waits
		startParallelCompileProbe(this._renderingEngine.renderer, (message) =>
			this._logger.warn(`RenderingManager: ${message}`),
		);
		// every program went with the context: the first frame after the
		// restore waits for the background compile instead of linking in the
		// frame (a first compile that is still pending covers it already)
		this.requestFullCompile();
		this.requestPostProcessingCompile();
		this._logger.info(
			"RenderingManager: The WebGL context was restored. Restoring the scene.",
		);
		const failed = (part: string) => (e: unknown) =>
			this._logger.warn(
				`RenderingManager: Could not restore the ${part} after the WebGL context was restored: ${e instanceof Error ? e.message : String(e)}`,
			);
		try {
			this._renderingEngine.geometryLoader.restoreGemNormalMaps();
		} catch (e) {
			failed("gem normal maps")(e);
		}
		// lost again meanwhile, or the viewport closed
		const current = () =>
			restore === this._contextRestoreCount &&
			!this._renderingEngine.closed;
		const maps = this._renderingEngine.environmentMapLoader
			.restorePrefilteredMaps()
			.catch(failed("environment maps"));
		// A map whose file is no longer cached is downloaded again. Do not
		// wait for a slow network longer than this; draw again when it is in.
		let timedOut = false;
		const limit = new Promise<void>((resolve) =>
			setTimeout(() => {
				timedOut = true;
				resolve();
			}, CONTEXT_RESTORE_MAP_WAIT),
		);
		maps.then(() => {
			if (timedOut && current() && !this._contextUnavailable)
				this.render();
		});
		Promise.race([maps, limit]).then(() => {
			if (!current()) return;
			this._contextUnavailable = false;
			this.updateShadowMap();
			this.render();
			this._logger.info(
				"RenderingManager: The scene was restored after the loss of the WebGL context.",
			);
		});
	};

	public evaluateTextureUnitCount(value: number) {
		if (value > this._maxTextureUnits) {
			this._logger.warn(
				"RenderingManager.evaluateTextureUnitCount: Maximum number of texture units exceeded. Disabling shadows.",
			);
			const alreadyDisabled =
				this._renderingEngine.lightLoader.forceDisabledShadows;
			this._renderingEngine.lightLoader.forceDisabledShadows = true;
			this._renderingEngine.update(
				"RenderingManager.evaluateTextureUnitCount",
			);
			// Only the transition rebuilds programs. Later scene updates that
			// are still over the limit must not dirty every cached material.
			if (!alreadyDisabled) {
				this._renderingEngine.materialLoader.updateMaterials();
				this.requestFullCompile();
			}
		} else {
			if (this._renderingEngine.lightLoader.forceDisabledShadows)
				this.requestFullCompile();
			this._renderingEngine.lightLoader.forceDisabledShadows = false;
		}
	}

	/**
	 * Mark an object whose programs the next {@link compileShaders} must
	 * prepare: a mesh the scene update created or gave a new material, a
	 * batch or instanced mesh, a source mesh that left its batch.
	 */
	public requestCompile(object: THREE.Object3D): void {
		this._compileRequested = true;
		// The next compile takes the whole scene, so there is nothing to
		// remember. A load adds thousands of objects this way.
		if (this._compileAll || this._firstCompilePending) return;
		// Interactions create effect meshes between scene updates. Drop what
		// left the scene so a session without updates does not keep it. The
		// walk is paid when the set has doubled since the last one, not on
		// every call.
		if (this._compileObjects.size >= this._pruneAt) {
			const scene = this._renderingEngine.scene;
			for (const candidate of this._compileObjects) {
				let parent: THREE.Object3D | null = candidate;
				while (parent && parent !== scene) parent = parent.parent;
				if (parent !== scene) this._compileObjects.delete(candidate);
			}
			this._pruneAt = Math.max(
				COMPILE_SET_PRUNE,
				this._compileObjects.size * 2,
			);
		}
		this._compileObjects.add(object);
	}

	/**
	 * The next {@link compileShaders} prepares every object of the scene.
	 * For a change of something all programs depend on. Without a scene
	 * update in between, the animation loop consumes it, so a setting
	 * switched on its own (a preset) does not link its programs inside the
	 * frame.
	 */
	public requestFullCompile(): void {
		this._compileAll = true;
	}

	/**
	 * Counts a light the scene update converted (a light of the tree, or one
	 * inside a three.js object) in the light signature while it is in the
	 * scene.
	 */
	public trackLight(light: THREE.Light): void {
		this._lights.add(light);
	}

	/**
	 * The program key of every lit material depends on the number of lights
	 * per type and on which of them cast shadows.
	 */
	private lightSignature(scene: THREE.Object3D): string {
		// Per type: lights, and lights that cast shadows. Of the lights the
		// scene update converted, those that are visible in the scene: the
		// lights times the tree depth, not a walk over the scene (SS-10564).
		const counts: Record<string, number> = {};
		// the frame draws without the light scene while the lights are off:
		// only the lights below it drop out, not those of a glTF or three.js
		// object
		const lightsOff = this._renderingEngine.lights === false;
		const lightSceneObject = lightsOff
			? (this._renderingEngine.lightEngine.lightScene?.node
					.convertedObject[this._renderingEngine.id] as
					| THREE.Object3D
					| undefined)
			: undefined;
		for (const light of this._lights) {
			let visible = light.visible;
			let parent = light.parent;
			let belowLightScene = false;
			while (parent !== null && parent !== scene) {
				visible &&= parent.visible;
				if (parent === lightSceneObject) belowLightScene = true;
				parent = parent.parent;
			}
			if (parent !== scene) {
				// Removed. A scene update that converts it again adds it.
				this._lights.delete(light);
				continue;
			}
			if (!visible || !scene.visible || belowLightScene) continue;
			const type = (light as THREE.Light & {type: string}).type;
			counts[type] = (counts[type] ?? 0) + 1;
			if (light.castShadow)
				counts[type + "Shadow"] = (counts[type + "Shadow"] ?? 0) + 1;
		}
		return (
			Object.keys(counts)
				.sort()
				.map((key) => key + ":" + counts[key])
				.join("|") +
			"|" +
			this._renderingEngine.lightLoader.forceDisabledShadows
		);
	}

	/**
	 * The objects to compile: the visible ones of the scene when something
	 * all programs depend on changed (the light set, shadows forced off or
	 * on, a renderer type or instancing switch (`newRendererType`), the first
	 * update), otherwise the ones the update touched.
	 * Objects that are no longer in the scene, hidden objects, and source
	 * meshes hidden behind a batch, are left out.
	 */
	private compileTargets(
		scene: THREE.Object3D,
		fullCompile: boolean,
	): THREE.Object3D[] {
		const objects = [...this._compileObjects];
		const requested = this._compileRequested;
		this._compileObjects.clear();
		this._compileRequested = false;
		this._pruneAt = COMPILE_SET_PRUNE;
		const signature = this.lightSignature(scene);
		const full =
			fullCompile ||
			this._compileAll ||
			this._firstCompilePending ||
			signature !== this._lightSignature;
		// An update of a scene without objects, such as the one that creates
		// the viewport, is not yet the first update that needs programs.
		if (requested) this._firstCompilePending = false;
		this._compileAll = false;
		this._lightSignature = signature;
		if (full) {
			// Compile what the next frame draws, not the hidden objects
			// `renderer.compile` would walk into as well.
			this._compiledFor = this.sceneDraw();
			return this.visibleCompileTargets(scene);
		}
		// Hidden objects the last switch of the draw left out, once an
		// update shows them.
		objects.push(...this.takeShown(this._hiddenNotCompiled, scene));
		return objects.filter((object) => {
			if (object.userData.batchedMesh) return false;
			let parent: THREE.Object3D | null = object;
			while (parent && parent !== scene) parent = parent.parent;
			return parent === scene;
		});
	}

	/**
	 * Start compiling the programs of the scene without waiting for them.
	 *
	 * With KHR_parallel_shader_compile the driver compiles in the background
	 * and the animation loop does not draw until {@link shadersCompiled}.
	 * This is what `WebGLRenderer.compileAsync` does (r184), without its
	 * timer: that one throws when a material is disposed while it waits.
	 * Without the extension the first draw compiles, as it always did.
	 */
	public compileShaders(
		scene: THREE.Scene,
		camera: THREE.Camera,
		fullCompile: boolean = false,
	): void {
		// Objects compiled for another draw than the next one would keep
		// programs no frame uses: compile the whole scene for the new draw.
		const targets = this.compileTargets(
			scene,
			fullCompile || this.drawChanged(),
		);
		this.startCompile(scene, camera, targets);
	}

	/**
	 * Compiles the objects (null: the whole scene) for the next draw and
	 * lets the animation loop wait for the new programs.
	 */
	private startCompile(
		scene: THREE.Scene,
		camera: THREE.Camera,
		targets: THREE.Object3D[] | null,
	): void {
		// SS-10805: while hidden, the animation loop compiles one slice per
		// frame, so the page can repaint between slices. A scene update in
		// the loop gets its first slice in the same frame.
		if (this._hidden && targets !== null && targets.length > 0) {
			this.addCompileSlices(targets);
			this._compileSliceCamera = camera;
			return;
		}
		const before = new Set(this.livePrograms());
		const draw = this.sceneDraw();
		// with the lights off, the frame draws without the light scene (and
		// its shadow map draws nothing): compile the same variants
		this.withLightsOff(() => {
			if (targets === null) {
				this.compileForDraw(scene, camera, null, draw);
				this.compileScreenLineDepth(scene, camera, null, draw);
				this.compileShadowDepth(scene, camera, scene);
				this._compiledFor = draw;
			} else if (targets.length > 0) {
				// One call for all objects: every call collects the lights of
				// the scene again. The group only lists the objects, they keep
				// their parents.
				const group = new THREE.Group();
				group.children = targets;
				this.compileForDraw(group, camera, scene, draw);
				this.compileScreenLineDepth(group, camera, scene, draw);
				this.compileShadowDepth(group, camera, scene);
			}
		});
		// The contact shadow draws its own passes in the same frame. Its
		// depth programs vary only with what the scene programs vary with
		// (batching, instancing, skinning, morphs, attributes), so it needs a
		// compile only when the scene got a new program. Otherwise every
		// update would traverse and compile the scene a second time.
		if (this.livePrograms().some((program) => !before.has(program))) {
			this.withLightsOff(() =>
				this._renderingEngine.environmentGeometryManager.contactShadow?.compile(),
			);
			// The ambient occlusion normal pass draws the objects with its
			// own material. Its programs vary with what the scene programs
			// vary with, as above (SS-10519).
			if (this.renderPostProcessing())
				this._postProcessingCompileRequested = true;
		}
		this.waitForNewPrograms(before);
	}

	/**
	 * SS-10805: sorts the objects into the pending slices. Objects with the
	 * same estimated program key share a slice, a slice holds at most
	 * {@link COMPILE_PROGRAMS_PER_FRAME} keys. The key only sizes the slices:
	 * every object is compiled whatever it says.
	 */
	private addCompileSlices(targets: THREE.Object3D[]): void {
		const keyOfMaterial = new Map<THREE.Material, string>();
		for (const object of targets) {
			if (this._compileSliceObjects.has(object)) continue;
			const key = this.programSliceKey(object, keyOfMaterial);
			let slice = this._compileSliceOfKey.get(key);
			if (!slice) {
				slice = this._compileSlices[this._compileSlices.length - 1];
				if (!slice || slice.keys.size >= COMPILE_PROGRAMS_PER_FRAME) {
					slice = {objects: new Set(), keys: new Set()};
					this._compileSlices.push(slice);
				}
				slice.keys.add(key);
				this._compileSliceOfKey.set(key, slice);
			}
			slice.objects.add(object);
			this._compileSliceObjects.add(object);
		}
	}

	/**
	 * SS-10805: an estimate of the program an object needs, from what the
	 * program key of three.js is made of: the material type and program
	 * cache key, its textures, a few flags, and the object kind and geometry.
	 */
	private programSliceKey(
		object: THREE.Object3D,
		keyOfMaterial: Map<THREE.Material, string>,
	): string {
		const mesh = object as THREE.Mesh;
		const materials = (
			Array.isArray(mesh.material) ? mesh.material : [mesh.material]
		) as (THREE.Material | undefined)[];
		const parts = materials.map((material) => {
			if (!material) return "";
			let key = keyOfMaterial.get(material);
			if (key !== undefined) return key;
			const item = material as THREE.Material &
				Partial<{
					flatShading: boolean;
					vertexColors: boolean;
					defines: Record<string, unknown>;
				}>;
			const textures: string[] = [];
			for (const property of Object.keys(item))
				if (
					(item as unknown as Record<string, {isTexture?: boolean}>)[
						property
					]?.isTexture
				)
					textures.push(property);
			// the features of MeshPhysicalMaterial that are on
			const features = PHYSICAL_FEATURES.filter(
				(name) =>
					((item as unknown as Record<string, number>)[name] ?? 0) >
					0,
			);
			key = [
				features.join(","),
				item.type,
				item.customProgramCacheKey(),
				textures.sort().join(","),
				item.transparent ? "t" : "",
				item.side === THREE.DoubleSide ? "d" : "",
				item.flatShading ? "f" : "",
				item.vertexColors ? "v" : "",
				item.alphaTest > 0 ? "a" : "",
				item.defines ? Object.keys(item.defines).sort().join(",") : "",
			].join("/");
			keyOfMaterial.set(material, key);
			return key;
		});
		return [parts.join(","), ...this.variantParts(mesh)].join("|");
	}

	/**
	 * SS-10805: compiles the next pending slice: the objects that are still
	 * in the scene. After the last slice, the contact shadow and the
	 * post-processing follow, and the animation loop starts to wait for the
	 * programs of all slices.
	 */
	private compileNextSlice(scene: THREE.Scene): void {
		const slice = this._compileSlices.shift();
		if (!slice) return;
		for (const key of slice.keys) this._compileSliceOfKey.delete(key);
		const targets: THREE.Object3D[] = [];
		for (const object of slice.objects) {
			this._compileSliceObjects.delete(object);
			let parent: THREE.Object3D | null = object;
			while (parent && parent !== scene) parent = parent.parent;
			// a later update may have put it into a batch meanwhile
			if (parent === scene && !object.userData.batchedMesh)
				targets.push(object);
		}
		const before = new Set(this.livePrograms());
		this._compileSlicesBefore ??= before;
		if (targets.length > 0) {
			const camera = this._compileSliceCamera ?? this._hiddenCamera;
			const draw = this.sceneDraw();
			const group = this.listGroup(targets);
			// SS-10836: the same variants as the frame, see startCompile
			this.withLightsOff(() => {
				this.compileForDraw(group, camera, scene, draw);
				this.compileScreenLineDepth(group, camera, scene, draw);
				this.compileShadowDepth(group, camera, scene);
			});
		}
		const last = this._compileSlices.length === 0;
		const first = this._compileSlicesBefore;
		if (last) {
			this._compileSlicesBefore = null;
			this._compileSliceCamera = null;
			if (this.livePrograms().some((program) => !first.has(program))) {
				this.withLightsOff(() =>
					this._renderingEngine.environmentGeometryManager.contactShadow?.compile(),
				);
				if (this.renderPostProcessing())
					this._postProcessingCompileRequested = true;
			}
		}
		this.collectCyclePrograms(last ? first : before);
		// SS-10805: also covers the programs of the contact shadow. The last
		// slice covers those of every slice: the parallel compile can turn
		// unreliable (SS-10786) after earlier slices relied on it.
		this.finishLinks(last ? first : before);
		if (last) this.waitForNewPrograms(first);
	}

	/**
	 * SS-10805: without the parallel compile, finishes the link of the
	 * programs created since `before` in this frame. Else three.js links them
	 * lazily, in the first draw (`onFirstUse`), which is the visible one.
	 */
	private finishLinks(before: Set<IProgramStatus>): void {
		if (canWaitForParallelCompile(this._renderingEngine.renderer)) return;
		for (const program of this.livePrograms())
			if (!before.has(program)) {
				program.getUniforms?.();
				this._cycleLinked.add(program);
			}
	}

	/**
	 * SS-10805: adds the programs created since `before` to the programs of
	 * the loading cycle, if the viewport is hidden.
	 */
	private collectCyclePrograms(before: Set<IProgramStatus>): void {
		if (!this._hidden) return;
		for (const program of this.livePrograms())
			if (!before.has(program)) this._cyclePrograms.add(program);
	}

	/** SS-10805: starts the shaders counts of a new loading cycle. */
	private resetCyclePrograms(): void {
		this._cyclePrograms.clear();
		this._cycleLinked.clear();
		this._shadersReported = null;
	}

	/**
	 * SS-10805: reports the programs of the cycle that are ready (linked,
	 * without the parallel compile) and the programs expected in total.
	 * Called once per frame, while the viewport is hidden.
	 */
	private reportShaderProgress(): void {
		const manager = this._renderingEngine.loadingProgressManager;
		if (!this._hidden || !manager.active) return;
		let pendingKeys = 0;
		for (const slice of this._compileSlices) pendingKeys += slice.keys.size;
		const last = this._shadersReported;
		const live = new Set(this.livePrograms());
		// Linked here (no parallel compile), released by a wait that ended,
		// or finished by the driver. The SS-10786 probe is not read: only a
		// real wait ages it.
		const report = shaderProgressReport(
			shaderProgressCounts(
				this._cyclePrograms,
				pendingKeys,
				(program) =>
					!live.has(program) ||
					this._cycleLinked.has(program) ||
					program.isReady(),
			),
			last,
		);
		if (!report) return;
		this._shadersReported = report;
		manager.set(LOADING_PHASE.SHADERS, report.done, report.total);
	}

	/**
	 * Lets the animation loop wait for the programs created since `before`
	 * was taken, with the time limit of SS-10786. Those of an earlier
	 * compile that are still compiling keep waiting with their own time.
	 * SS-10836: the new programs get a wait of their own and do not inherit
	 * the time a running wait has used (this supersedes the shared clock of
	 * SS-10786). Without KHR_parallel_shader_compile the compile linked them
	 * already.
	 */
	private waitForNewPrograms(before: Set<IProgramStatus>): void {
		const renderer = this._renderingEngine.renderer;
		// SS-10805: the compile created no program and none is pending: the
		// phase has no work (a skip has no effect once the phase has a total)
		if (this._cyclePrograms.size === 0 && this._compileSlices.length === 0)
			this._renderingEngine.loadingProgressManager.skip(
				LOADING_PHASE.SHADERS,
			);
		// SS-10786: also false when the driver does not report finished programs
		if (!canWaitForParallelCompile(renderer)) return;
		const programs = new Set<IProgramStatus>();
		for (const program of this.livePrograms())
			if (!before.has(program)) programs.add(program);
		if (programs.size === 0) return;
		this._compileBatches.push({
			programs,
			wait: new ParallelCompileWait(renderer),
		});
	}

	/**
	 * The post-processing chain was built again, resized, or one of its
	 * programs changed (SS-10519). The animation loop compiles its programs
	 * before the next frame and waits for them like for the scene programs.
	 */
	public requestPostProcessingCompile(): void {
		this._postProcessingCompileRequested = true;
	}

	/**
	 * The programs of the still-frame accumulator changed (the output color
	 * space): the animation loop compiles them again before its next frame.
	 */
	public requestAccumulatorCompile(): void {
		this._accumulatorCompiled = false;
	}

	/**
	 * Runs `action` with the light scene hidden when the lights are switched
	 * off, as the frame draws: a program compiled with the lights visible has
	 * another key than the one the frame asks for.
	 */
	private withLightsOff<T>(action: () => T): T {
		const hidden = this.hideLights();
		try {
			return action();
		} finally {
			hidden?.restore();
		}
	}

	/**
	 * Hides the converted light scene while the lights are switched off.
	 * Returns what is needed to show it again, or null when nothing was hidden.
	 */
	private hideLights(): {restore: () => void} | null {
		if (this._renderingEngine.lights !== false) return null;
		const lightScene = this._renderingEngine.lightEngine.lightScene;
		const object = lightScene?.node.convertedObject[
			this._renderingEngine.id
		] as THREE.Object3D | undefined;
		if (!object) return null;
		const visible = object.visible;
		object.visible = false;
		return {
			restore: () => {
				object.visible = visible;
			},
		};
	}

	/**
	 * Compiles the programs of the post-processing chain without waiting for
	 * them (SS-10519): every full-screen pass in the state the composer draws
	 * it in (no tone mapping, a render target or the canvas), and the normal
	 * pass of the ambient occlusion with the materials it swaps in. Then
	 * allocates the render targets of the chain, which the first frame
	 * would otherwise create.
	 */
	private compilePostProcessing(): void {
		this._postProcessingCompileRequested = false;
		if (!this.renderPostProcessing()) return;
		const draws =
			this._renderingEngine.postProcessingManager.compileDraws();
		if (!draws) return;

		const renderer = this._renderingEngine.renderer;
		const before = new Set(this.livePrograms());
		const toneMapping = renderer.toneMapping;
		const previous = renderer.getRenderTarget();
		const face = renderer.getActiveCubeFace();
		const level = renderer.getActiveMipmapLevel();
		renderer.toneMapping = THREE.NoToneMapping;
		try {
			// The program of a full-screen material depends on its target
			// only through "canvas or render target": any target will do.
			for (const pass of draws.passes) {
				renderer.setRenderTarget(
					pass.toScreen ? null : this._compileRenderTarget,
				);
				renderer.compile(pass.scene, pass.camera);
				// the other materials of the pass, one after the other
				if (pass.extra) {
					const own = pass.extra.pass.fullscreenMaterial;
					for (const material of pass.extra.materials) {
						pass.extra.pass.fullscreenMaterial = material;
						renderer.compile(pass.scene, pass.camera);
					}
					pass.extra.pass.fullscreenMaterial = own;
				}
			}
		} finally {
			renderer.toneMapping = toneMapping;
			renderer.setRenderTarget(previous, face, level);
			this._compileRenderTarget.dispose();
		}

		const scene = this._renderingEngine.scene;
		// the frame draws the normal pass without the light scene while the
		// lights are off
		this.withLightsOff(() => {
			for (const normal of draws.normals) {
				// The normal draw turns the shadow map off, the gem mask does not.
				this.compileWithMaterials(
					this.listGroup(normal.meshes),
					(object) => normal.meshes.get(object as THREE.Mesh) ?? null,
					this._hiddenCamera,
					scene,
					false,
				);
				if (normal.gems.size > 0)
					this.compileWithMaterials(
						this.listGroup(normal.gems),
						(object) =>
							normal.gems.has(object as THREE.Mesh)
								? normal.gemMaterial
								: null,
						this._hiddenCamera,
						scene,
						renderer.shadowMap.enabled,
					);
			}
		});

		for (const target of draws.renderTargets)
			renderer.initRenderTarget(target);

		// SS-10805: the programs link before the viewport shows
		this.collectCyclePrograms(before);
		if (this._hidden) this.finishLinks(before);
		this.waitForNewPrograms(before);
	}

	/**
	 * A group that only lists the objects for `renderer.compile`; they keep
	 * their parents.
	 */
	private listGroup(
		objects: Iterable<THREE.Object3D> | Map<THREE.Object3D, unknown>,
	): THREE.Group {
		const group = new THREE.Group();
		group.children =
			objects instanceof Map ? [...objects.keys()] : [...objects];
		return group;
	}

	/**
	 * Builds the shadow depth programs of the objects (SS-10683).
	 * `renderer.compile` only builds the programs of the object materials;
	 * three.js links the depth programs on the main thread in the first
	 * shadow-map draw. Here every shadow-casting object is compiled with the
	 * depth material the shadow map would pick, in the same state as the
	 * shadow-map pass (a render target, no tone mapping), so the programs
	 * join the parallel compile and have the same keys as the ones the first
	 * frame asks for. Materials the shadow map gives their own depth material
	 * (a map, an alpha map, displacement, clipping) are left to the first
	 * frame, and so are point lights (distance material).
	 */
	private compileShadowDepth(
		root: THREE.Object3D,
		camera: THREE.Camera,
		scene: THREE.Scene,
	): void {
		const renderer = this._renderingEngine.renderer;
		if (!renderer.shadowMap.enabled) return;
		let casting = false;
		scene.traverseVisible((object) => {
			const light = object as THREE.Light;
			if (
				light.isLight &&
				light.castShadow &&
				!(light as THREE.PointLight).isPointLight
			)
				casting = true;
		});
		if (!casting) return;

		this.compileWithMaterials(
			root,
			(object) => {
				if (
					!object.castShadow ||
					!object.visible ||
					(object as THREE.Sprite).isSprite
				)
					return null;
				const material = (object as THREE.Mesh).material;
				const list = Array.isArray(material)
					? material
							.map((item) => this.shadowDepthMaterial(item))
							.filter(
								(item): item is THREE.MeshDepthMaterial =>
									!!item,
							)
					: this.shadowDepthMaterial(material);
				return list && !(Array.isArray(list) && list.length === 0)
					? list
					: null;
			},
			camera,
			scene,
			true,
		);
	}

	/**
	 * Compiles the drawables under the root with the material `materialFor`
	 * gives each of them (null: none), in the state of a draw into a render
	 * target without tone mapping, and puts their materials back. For a draw
	 * that swaps the materials, which `renderer.compile` does not see: the
	 * shadow map (SS-10683) and the ambient occlusion normal pass (SS-10519).
	 * `renderer.compile` builds every material under the root, so objects
	 * that get none are left out. One object per program variant.
	 *
	 * @param shadowMap whether the shadow map is on in that draw
	 */
	private compileWithMaterials(
		root: THREE.Object3D,
		materialFor: (
			object: THREE.Object3D,
		) => THREE.Material | THREE.Material[] | null,
		camera: THREE.Camera,
		scene: THREE.Scene,
		shadowMap: boolean,
	): void {
		const renderer = this._renderingEngine.renderer;
		const swapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = [];
		const visited = new Set<THREE.Object3D>();
		const seen = new Set<string>();
		let count = 0;
		root.traverse((object) => {
			const mesh = object as THREE.Mesh;
			if (
				!(
					mesh.isMesh ||
					(object as THREE.Line).isLine ||
					(object as THREE.Points).isPoints ||
					(object as THREE.Sprite).isSprite
				)
			)
				return;
			// an object listed below another listed one is met twice
			if (visited.has(object)) return;
			visited.add(object);
			let material = materialFor(object);
			// One object per program variant: besides the material, the
			// program depends on the kind of object and the geometry.
			if (material) {
				const key = this.drawVariantKey(mesh, material);
				if (seen.has(key)) material = null;
				else seen.add(key);
			}
			swapped.push([mesh, mesh.material]);
			(mesh as {material: unknown}).material = material;
			if (material) count++;
		});
		const restore = () => {
			for (const [mesh, material] of swapped) mesh.material = material;
		};
		if (count === 0) {
			restore();
			return;
		}

		const toneMapping = renderer.toneMapping;
		const shadowMapEnabled = renderer.shadowMap.enabled;
		const previous = renderer.getRenderTarget();
		const face = renderer.getActiveCubeFace();
		const level = renderer.getActiveMipmapLevel();
		renderer.toneMapping = THREE.NoToneMapping;
		renderer.shadowMap.enabled = shadowMap;
		renderer.setRenderTarget(this._compileRenderTarget);
		try {
			renderer.compile(root, camera, scene);
		} finally {
			renderer.toneMapping = toneMapping;
			renderer.shadowMap.enabled = shadowMapEnabled;
			renderer.setRenderTarget(previous, face, level);
			this._compileRenderTarget.dispose();
			restore();
		}
	}

	/**
	 * What the program of a swapped-in material depends on, besides the
	 * material: the kind of object and the geometry attributes.
	 */
	private drawVariantKey(
		mesh: THREE.Mesh,
		material: THREE.Material | THREE.Material[],
	): string {
		return [
			// the depth materials are one per side, the normal materials one
			// per side and flat shading
			(Array.isArray(material) ? material : [material])
				.map((item) => item.uuid)
				.join(","),
			...this.variantParts(mesh),
		].join("|");
	}

	/** The kind of object and the geometry attributes of {@link drawVariantKey}. */
	private variantParts(mesh: THREE.Mesh): (string | number)[] {
		const object = mesh as THREE.Mesh &
			Partial<{
				isBatchedMesh: boolean;
				isInstancedMesh: boolean;
				isSkinnedMesh: boolean;
				isLine: boolean;
				isPoints: boolean;
				instanceColor: unknown;
				_colorsTexture: unknown;
				morphTargetInfluences: unknown[];
			}>;
		const geometry = mesh.geometry as THREE.BufferGeometry | undefined;
		return [
			object.isBatchedMesh ? "b" : "",
			object.isInstancedMesh ? "i" : "",
			object.isSkinnedMesh ? "s" : "",
			object.isLine ? "l" : "",
			object.isPoints ? "p" : "",
			object.instanceColor ? "ic" : "",
			object._colorsTexture ? "bc" : "",
			object.morphTargetInfluences?.length ?? 0,
			geometry ? Object.keys(geometry.attributes).sort().join(",") : "",
			geometry
				? Object.keys(geometry.morphAttributes).sort().join(",")
				: "",
		];
	}

	/**
	 * The depth material the shadow map draws the material with, when that
	 * is the plain one (null: the first frame builds the program, or the
	 * material does not draw into the shadow map). Kept for the life of the
	 * manager: disposing it would release the programs it holds.
	 */
	private shadowDepthMaterial(
		material: THREE.Material,
	): THREE.MeshDepthMaterial | null {
		const candidate = material as THREE.Material &
			Partial<{
				map: THREE.Texture | null;
				alphaMap: THREE.Texture | null;
				displacementMap: THREE.Texture | null;
			}>;
		if (
			!material.visible ||
			candidate.map ||
			candidate.alphaMap ||
			candidate.displacementMap ||
			material.alphaTest > 0 ||
			material.alphaToCoverage ||
			material.clipShadows ||
			(material.clippingPlanes?.length ?? 0) > 0
		)
			return null;
		// the side the shadow map picks (WebGLShadowMap)
		const side =
			material.shadowSide ??
			(material.side === THREE.FrontSide
				? THREE.BackSide
				: material.side === THREE.BackSide
					? THREE.FrontSide
					: THREE.DoubleSide);
		let depth = this._shadowDepthMaterials.get(side);
		if (!depth) {
			depth = new THREE.MeshDepthMaterial();
			depth.side = side;
			this._shadowDepthMaterials.set(side, depth);
		}
		return depth;
	}

	/**
	 * `renderer.compile` for the draw the next frame makes. The program of a
	 * material depends on where the scene is drawn: onto the canvas with the
	 * output colour space and tone mapping of the renderer, or into the
	 * render target of the post-processing in linear colour without tone
	 * mapping. Compiling for the canvas while the post-processing draws
	 * builds programs no frame uses, and the first frame links its own.
	 */
	private compileForDraw(
		scene: THREE.Object3D,
		camera: THREE.Camera,
		targetScene: THREE.Scene | null,
		draw: SceneDraw,
	): void {
		const renderer = this._renderingEngine.renderer;
		if (draw === "canvas") {
			renderer.compile(scene, camera, targetScene);
			return;
		}
		// The same state as PostProcessingManager.render: no tone mapping,
		// and for the scene pass a render target. Any render target gives
		// the programs of the composer's input buffer. Binding that buffer
		// itself would allocate its depth buffer before the composer
		// attaches its depth texture, so a 1x1 target without depth is
		// bound, and its GPU resources are released right after.
		const toneMapping = renderer.toneMapping;
		const previous = renderer.getRenderTarget();
		const face = renderer.getActiveCubeFace();
		const level = renderer.getActiveMipmapLevel();
		renderer.toneMapping = THREE.NoToneMapping;
		if (draw === "composerTarget")
			renderer.setRenderTarget(this._compileRenderTarget);
		try {
			renderer.compile(scene, camera, targetScene);
		} finally {
			renderer.toneMapping = toneMapping;
			if (draw === "composerTarget") {
				renderer.setRenderTarget(previous, face, level);
				this._compileRenderTarget.dispose();
			}
		}
	}

	/**
	 * SS-10875: a smooth line batch draws once more into depth only, with a
	 * material of its own that `renderer.compile` does not see. Compile that
	 * one in the state of the colour draw, so the first frame does not link it.
	 */
	private compileScreenLineDepth(
		root: THREE.Object3D,
		camera: THREE.Camera,
		targetScene: THREE.Scene | null,
		draw: SceneDraw,
	): void {
		const batches: BatchedLines[] = [];
		root.traverse((object) => {
			if (
				object instanceof BatchedLines &&
				object.smooth &&
				object.depthPrePass
			)
				batches.push(object);
		});
		if (batches.length === 0) return;
		const materials = batches.map((batch) => batch.material);
		for (const batch of batches)
			(batch as {material: unknown}).material = batch.depthMaterial();
		try {
			const group = new THREE.Group();
			group.children = batches;
			// The scene is the target: its lights and shadows are part of the
			// program key. A whole-scene compile has no target, the root is it.
			this.compileForDraw(
				group,
				camera,
				targetScene ?? (root as THREE.Scene),
				draw,
			);
		} finally {
			batches.forEach((batch, i) => {
				(batch as {material: unknown}).material = materials[i];
			});
		}
	}

	/**
	 * The post-processing was switched on or off, or its scene pass moved
	 * between the canvas and a render target, since the whole scene was
	 * last compiled.
	 */
	private drawChanged(): boolean {
		return (
			this._compiledFor !== null && this._compiledFor !== this.sceneDraw()
		);
	}

	/**
	 * After {@link drawChanged}, compiles what the next frame draws: the
	 * visible objects, without the source meshes hidden behind a batch.
	 * A hidden object is compiled by the scene update that shows it. The
	 * grid and the ground plane are shown without one: the animation loop
	 * compiles them when they are shown ({@link compileShownEnvironment}).
	 */
	private compileVisibleForDraw(scene: THREE.Scene): void {
		this.startCompile(
			scene,
			this._hiddenCamera,
			this.visibleCompileTargets(scene),
		);
		this._compiledFor = this.sceneDraw();
	}

	/**
	 * The visible objects the next frame draws, without the source meshes
	 * hidden behind a batch. The hidden ones are remembered and compiled when
	 * they are shown.
	 */
	private visibleCompileTargets(scene: THREE.Object3D): THREE.Object3D[] {
		const drawable = (object: THREE.Object3D) => {
			const candidate = object as THREE.Mesh &
				Partial<{
					isLine: boolean;
					isPoints: boolean;
					isSprite: boolean;
				}>;
			return (
				(candidate.isMesh ||
					candidate.isLine ||
					candidate.isPoints ||
					candidate.isSprite) &&
				!object.userData.batchedMesh
			);
		};
		const objects = new Set<THREE.Object3D>();
		scene.traverseVisible((object) => {
			if (drawable(object)) objects.add(object);
		});
		this._hiddenNotCompiled.clear();
		this._hiddenEnvironmentNotCompiled.clear();
		scene.traverse((object) => {
			if (drawable(object) && !objects.has(object))
				this._hiddenNotCompiled.add(object);
		});
		this._renderingEngine.environmentGeometryManager.environmentGeometryObject?.traverse(
			(object) => {
				if (!this._hiddenNotCompiled.delete(object)) return;
				this._hiddenEnvironmentNotCompiled.add(object);
			},
		);
		return [...objects];
	}

	/**
	 * Remembers the drawables of an environment helper that was created
	 * hidden. They are compiled without blocking when the helper is shown,
	 * as for the helpers that {@link visibleCompileTargets} found hidden.
	 */
	public addHiddenEnvironment(root: THREE.Object3D): void {
		root.traverse((object) => {
			const candidate = object as THREE.Mesh &
				Partial<{isLine: boolean; isPoints: boolean}>;
			if (candidate.isMesh || candidate.isLine || candidate.isPoints)
				this._hiddenEnvironmentNotCompiled.add(object);
		});
	}

	/**
	 * SS-10805: an environment helper got a new drawable while the viewport is
	 * hidden (the grid is rebuilt for the scene extents). The one that was
	 * queued for a slice may have left the scene by then, so the new one is
	 * compiled in the next frame, still before the viewport shows. A shown
	 * viewport reuses the program of the old one.
	 */
	public replaceHiddenEnvironment(root: THREE.Object3D): void {
		if (this._hidden) this.addHiddenEnvironment(root);
	}

	/**
	 * Compiles the objects that {@link visibleCompileTargets} left out once
	 * they are shown: the grid and ground plane, whose setters only change
	 * the visibility, and scene objects an animation shows. Neither goes
	 * through a scene update.
	 */
	private compileShownEnvironment(
		scene: THREE.Scene,
		includeScene: boolean,
	): void {
		const shown = [
			...this.takeShown(this._hiddenEnvironmentNotCompiled, scene),
			...(includeScene
				? this.takeShown(this._hiddenNotCompiled, scene)
				: []),
		];
		if (shown.length > 0)
			this.startCompile(scene, this._hiddenCamera, shown);
	}

	/**
	 * Removes the objects of the set that are shown, and returns them.
	 * Objects that left the scene are removed as well.
	 */
	private takeShown(
		objects: Set<THREE.Object3D>,
		scene: THREE.Object3D,
	): THREE.Object3D[] {
		const shown: THREE.Object3D[] = [];
		for (const object of objects) {
			let visible = object.visible;
			let parent = object.parent;
			while (parent && parent !== scene) {
				visible &&= parent.visible;
				parent = parent.parent;
			}
			if (parent !== scene) objects.delete(object);
			else if (visible) {
				shown.push(object);
				objects.delete(object);
			}
		}
		return shown;
	}

	/** Whether the frame is drawn through the post-processing. */
	private renderPostProcessing(): boolean {
		const postProcessingManager =
			this._renderingEngine.postProcessingManager;
		return (
			(postProcessingManager.effects.length > 0 ||
				postProcessingManager.manualPostProcessing) &&
			!(
				postProcessingManager.enablePostProcessingOnMobile === false &&
				this._systemInfo.isMobile === true
			)
		);
	}

	/**
	 * accumulationMode "hdr": whether the background is stored as an HDR
	 * colour and tone-mapped like the scene. The averaged frames then mix
	 * object and background in HDR at the silhouette, as inside the object.
	 * A clear colour lighter than about the tone-mapped 1.0 is capped, see
	 * {@link backgroundInHdr}.
	 * Otherwise the tone mapping leaves the background untouched, and a pixel
	 * that holds both is tone-mapped as a whole or not at all, depending on
	 * the depth of the last frame.
	 */
	private toneMapsBackground(): boolean {
		const engine = this._renderingEngine;
		return (
			engine.accumulationMode === "hdr" &&
			engine.postProcessingManager.hdrAccumulationAvailable &&
			engine.toneMapping !== TONE_MAPPING.NONE &&
			!engine.environmentMapAsBackground
		);
	}

	/**
	 * The clear colour for {@link toneMapsBackground}. The post-processing
	 * reads the clear colour as sRGB and stores it in linear colour; the
	 * returned colour is stored as the HDR value that the tone mapping turns
	 * back into that linear colour, so the background looks as before.
	 *
	 * The HDR value is capped at 1.0 per channel (the reference viewer stores
	 * its white background as 1.0 too). A light clear colour would otherwise be
	 * stored far above 1 (white: about 15 with ACES) and the effects before the
	 * tone mapping (bloom, vignette) would see it, e.g. bloom glowing around
	 * silhouettes, and the HDR mean would turn an edge pixel that is half
	 * object, half background almost into background. ACES makes about #e2e2e2
	 * of 1.0, so for a lighter clear colour the tone mapping multiplies the
	 * background (depth 1) by `scale` afterwards
	 * (`ToneMappingEffect.backgroundScaleUniform`): every clear colour shows
	 * exactly, white included.
	 *
	 * three.js multiplies the clear colour by the clear alpha
	 * (premultiplied alpha), so the buffer holds `B * a`. For `0 < a < 1` the
	 * inverse therefore targets `linear * a` and its result is divided by `a`.
	 * With `a <= 0` the pixel is transparent and the colour stays as it is.
	 */
	private backgroundInHdr(color: THREE.Color): THREE.Color {
		const engine = this._renderingEngine;
		const alpha = engine.clearAlpha;
		const key = `${color.r},${color.g},${color.b},${alpha},${engine.toneMapping},${engine.toneMappingExposure}`;
		if (this._backgroundInHdr?.key !== key) {
			const linear = color.clone().convertSRGBToLinear();
			let rgb: [number, number, number] = [linear.r, linear.g, linear.b];
			if (alpha > 0) {
				const a = Math.min(alpha, 1);
				rgb = inverseToneMapping(
					[linear.r * a, linear.g * a, linear.b * a],
					engine.toneMapping,
					engine.toneMappingExposure,
				).map((v) => Math.min(v / a, 1)) as [number, number, number];
			}
			const storedAlpha = Math.max(0, Math.min(alpha, 1));
			const stored = rgb.map((v) => v * storedAlpha) as [
				number,
				number,
				number,
			];
			const target = [linear.r, linear.g, linear.b].map(
				(v) => v * storedAlpha,
			);
			const shown = toneMapping(
				stored,
				engine.toneMapping,
				engine.toneMappingExposure,
			);
			this._backgroundInHdr = {
				key,
				stored,
				scale: shown.map((v, k) =>
					v > 1e-6 ? Math.max(1, target[k] / v) : 1,
				) as [number, number, number],
				color: new THREE.Color()
					.setRGB(rgb[0], rgb[1], rgb[2], THREE.LinearSRGBColorSpace)
					.convertLinearToSRGB(),
			};
		}
		return this._backgroundInHdr.color;
	}

	/** How the next frame draws the scene, see {@link SceneDraw}. */
	private sceneDraw(): SceneDraw {
		if (!this.renderPostProcessing()) return "canvas";
		const composer =
			this._renderingEngine.postProcessingManager.effectComposer;
		// Without a composer the post-processing draws nothing yet.
		if (!composer) return "canvas";
		// A scene pass that is the last pass draws onto the canvas.
		const scenePass = composer.passes.find(
			(pass) =>
				pass instanceof RenderPass || pass instanceof SSAARenderPass,
		);
		return scenePass?.renderToScreen ? "composerCanvas" : "composerTarget";
	}

	public getScreenshot(
		type: string = "image/png",
		encoderOptions: number = 1,
	): string {
		// The context swaps the drawing buffer. Read it in this same turn,
		// after drawing the scene that is on screen.
		this.renderSceneForScreenshot();
		return this._renderingEngine.renderer.domElement.toDataURL(
			type,
			encoderOptions,
		);
	}

	/**
	 * Waits until the viewport stopped rendering (the soft-shadow fade and
	 * the frame accumulation are done), then takes a screenshot of what is
	 * on screen. Gives up waiting after the fade duration plus 10 seconds,
	 * for example while continuous rendering is on.
	 */
	public async getSettledScreenshot(
		type: string = "image/png",
		encoderOptions: number = 1,
	): Promise<string> {
		const deadline =
			performance.now() +
			this._renderingEngine.beautyRenderDelay +
			this._renderingEngine.beautyRenderBlendingDuration +
			10000;
		while (
			(this._activeRendering || this._softShadowRenderingTimeout) &&
			!this._renderingEngine.closed &&
			performance.now() < deadline
		)
			await new Promise<void>((resolve) =>
				requestAnimationFrame(() => resolve()),
			);
		return this.getScreenshot(type, encoderOptions);
	}

	public async getScreenshotWithHtml(
		type: string = "image/png",
		encoderOptions: number = 1,
		canvasDataUrl?: string,
	): Promise<string> {
		const canvasScreenshot =
			canvasDataUrl || this.getScreenshot("image/png", 1);

		try {
			return await this.rasterizeCanvasParent(
				canvasScreenshot,
				type,
				encoderOptions,
			);
		} catch (e) {
			this._logger.warn(
				`RenderingManager.getScreenshotWithHtml: Could not include HTML elements in the screenshot. Returning the canvas screenshot instead. ${e instanceof Error ? e.message : String(e)}`,
			);
			return this.getScreenshot(type, encoderOptions);
		}
	}

	/** Releases the GPU resources of the frame accumulation. */
	public dispose(): void {
		this._compileSlices = [];
		this._compileSliceOfKey.clear();
		this._compileSliceObjects.clear();
		this._compileSlicesBefore = null;
		this._compileSliceCamera = null;
		this.resetCyclePrograms();
		for (const depth of this._shadowDepthMaterials.values())
			depth.dispose();
		this._shadowDepthMaterials.clear();
		this._contextCanvas?.removeEventListener(
			"webglcontextlost",
			this.onContextLost,
		);
		this._contextCanvas?.removeEventListener(
			"webglcontextrestored",
			this.onContextRestored,
		);
		this._contextCanvas = undefined;
		this._accumulator?.dispose();
		this._accumulator = undefined;
		this._stats?.stats.forEach((stats) => stats.dom.remove());
		this._stats = undefined;
		this._statsDisplayed = false;
	}

	public init(): void {
		try {
			this._renderingEngine.materialLoader.updateSoftShadow(
				this._lightSizeUVEnd,
				1.0,
			);

			this._renderingEngine.renderer.shadowMap.type =
				THREE.BasicShadowMap;
			this._renderingEngine.renderer.shadowMap.needsUpdate = true;
			this._shadowMapVersion++;
			this._renderingEngine.materialLoader.updateMaterials();

			this._eventEngine.addListener(
				EVENTTYPE.CAMERA.CAMERA_START,
				(e) => {
					const viewerEvent = <ICameraEvent>e;
					if (viewerEvent.viewportId !== this._renderingEngine.id)
						return;
					this.onCameraStart(viewerEvent.cameraId);
				},
			);
			this._eventEngine.addListener(EVENTTYPE.CAMERA.CAMERA_END, (e) => {
				const viewerEvent = <ICameraEvent>e;
				if (viewerEvent.viewportId !== this._renderingEngine.id) return;
				// still moving until the beauty rendering starts
				if (this._cameraMotion === "moving")
					this._cameraMotion = "stopping";
				this.stopRendering();
			});

			window.onresize = () => {
				this.render();
			};
			this._renderingEngine.canvas.onresize = () => {
				this.render();
			};
			this._renderingEngine.canvas.parentElement!.onresize = () => {
				this.render();
			};
		} catch (e) {
			this._noWebGL = true;
			throw e;
		}
	}

	/**
	 * SS-10681: creates the three Stats.js panels (hidden until shown). Called
	 * the first time the statistics are shown, so a viewport that never shows
	 * them creates no panels and draws nothing into their 2D canvases.
	 */
	private createStats() {
		const parent = this._renderingEngine.canvas.parentElement!;
		const create = (panel: number, left: number) => {
			const stats = new Stats.default();
			stats.showPanel(panel);
			stats.dom.style.cssText = `position:absolute;top:0px;left:${left}px;display:none;`;
			parent.appendChild(stats.dom);
			return stats;
		};
		const stats1 = create(0, 0); // Panel 0 = fps
		const stats2 = create(1, 80); // Panel 1 = ms
		const stats3 = create(2, 160); // Panel 2 = mb
		this._stats = {
			stats: [stats1, stats2, stats3],
			begin: () => {
				stats1.begin();
				stats2.begin();
				stats3.begin();
			},
			end: () => {
				stats1.end();
				stats2.end();
				stats3.end();
			},
		};
	}

	public render() {
		this.onRenderRequest();
		this.startAndStopRendering();
	}

	/**
	 * SS-10881: autorotation is a movement (CAMERA_START ... CAMERA_END). A
	 * redraw request during it (a scene or settings change) starts the
	 * adaptive scale again at renderScaleWhileMoving; a drag does not call
	 * render(), so it keeps the scale.
	 */
	private onRenderRequest(): void {
		if (this.autoRotating()) this.resetAdaptiveScale();
	}

	/**
	 * CAMERA_START of this viewport. A restart during "stopping" continues
	 * the same movement. SS-10881: a drag during autorotation sends no new
	 * CAMERA_START, so it keeps the scale.
	 */
	private onCameraStart(cameraId: string): void {
		if (this._cameraMotion === "none") this.resetAdaptiveScale();
		this._cameraMotion = "moving";
		this._movingCameraId = cameraId;
		this.startRendering();
	}

	/** SS-10881: the next movement starts again at renderScaleWhileMoving. */
	private resetAdaptiveScale(): void {
		this._lastMovingFrameSmall = false;
		this._adaptiveScale = undefined;
		this._adaptiveScaleDecided = false;
		this._adaptiveScaleSamples = [];
		this._adaptiveScaleSkip = ADAPTIVE_SCALE_SKIP;
	}

	public resize(width: number, height: number) {
		this._width = width;
		this._height = height;
		this._renderingEngine.materialLoader.assignPointSize(
			this._renderingEngine.pointSize,
		);
	}

	/**
	 * Must only be called once by the RenderingEngine!
	 */
	public start() {
		this._animationFrameEngine.addAnimationFrameCallback(
			this.animate.bind(this),
		);
		this.startAndStopRendering();
	}

	public updateShadowMap() {
		this._updateShadowMapInNextRender = true;
	}

	/**
	 * SS-10566: rises on every redraw of the shadow map, for example to
	 * restart an accumulation that depends on it.
	 *
	 * @internal
	 */
	public get shadowMapVersion(): number {
		return this._shadowMapVersion;
	}

	/**
	 * SS-10566: an object now draws `after` instead of `before`. The shadow
	 * map is drawn again if the object casts a shadow and the swap changes
	 * the shadow's shape (not for a color change).
	 */
	public noteMaterialSwap(
		castShadow: boolean,
		before: THREE.Material | THREE.Material[] | null | undefined,
		after: THREE.Material | THREE.Material[] | null | undefined,
	): void {
		if (
			castShadow &&
			before !== after &&
			shadowShapeKey(before) !== shadowShapeKey(after)
		)
			this.updateShadowMap();
	}

	/**
	 * Rebuild materials only when the shadow map is actually switched on or off.
	 * Camera start/stop and the beauty fade keep BasicShadowMap and must not
	 * come through here.
	 */
	public applyShadowMapEnabled(): void {
		const shadowMap = this._renderingEngine.renderer.shadowMap;
		const enabled = shadowMap.enabled;
		shadowMap.enabled =
			this._renderingEngine.usingSwiftShader ||
			this._renderingEngine.type === RENDERER_TYPE.ATTRIBUTES
				? false
				: this._renderingEngine.shadows;
		if (enabled !== shadowMap.enabled) {
			this._renderingEngine.materialLoader.updateMaterials();
			// Every program depends on it.
			this.requestFullCompile();
		}
		// SS-10683: the PCSS kernel is in the programs only while softShadows
		// is on. Only the switch rebuilds them.
		if (this._renderingEngine.materialLoader.applySoftShadows())
			this.requestFullCompile();
	}

	// #endregion Public Methods (10)

	// #region Private Methods (14)

	/**
	 * The scene state of this frame: why the scene changes from frame to
	 * frame by itself (bits in the order of SCENE_DYNAMIC_REASONS). Sends
	 * SCENE_STATE_CHANGED when they changed since the last frame.
	 */
	private updateSceneState(): void {
		const controls = this._renderingEngine.cameraEngine.camera?.controls;
		const reasons =
			(this._runningAnimation ? 1 : 0) |
			(controls?.enableTurntableControls || controls?.enableObjectControls
				? 2
				: 0) |
			(this._continuousRendering ? 4 : 0) |
			(this._continuousShadowMapUpdate ? 8 : 0);
		const sceneTreeManager = this._renderingEngine.sceneTreeManager;
		if (!sceneTreeManager.setDynamicReasons(reasons)) return;
		this._eventEngine.emitEvent(EVENTTYPE_VIEWPORT.SCENE_STATE_CHANGED, {
			viewportId: this._renderingEngine.id,
			sceneState: sceneTreeManager.sceneState,
		} as IViewportSceneStateEvent);
	}

	/**
	 * SS-10566: requests a shadow map redraw when a change that can move a
	 * shadow (SHADOW_MAP_CHANNELS) was applied since the last request. The
	 * request stays until a frame is painted.
	 */
	private checkShadowMapRevisions(): void {
		const revisions = this._renderingEngine.sceneTreeManager.revisionValues;
		let revision = this._shadowMapRevision;
		for (let i = 0; i < SHADOW_MAP_CHANNEL_INDICES.length; i++)
			if (revisions[SHADOW_MAP_CHANNEL_INDICES[i]] > revision)
				revision = revisions[SHADOW_MAP_CHANNEL_INDICES[i]];
		if (revision === this._shadowMapRevision) return;
		this._shadowMapRevision = revision;
		this._updateShadowMapInNextRender = true;
	}

	private activateBeautyRenderShaders() {
		// SS-10566: the shadow map does not depend on the camera or the fade
		this._renderingEngine.renderer.shadowMap.type = THREE.BasicShadowMap;
		// Fade starts at the hard-shadow end of the blend. setShaderProperties
		// advances the same uniforms; new materials read the stored weight.
		this._renderingEngine.materialLoader.updateSoftShadow(
			this._lightSizeUVStart,
			0,
		);
		// the fade owns the blend until the next interactive frame
		this._interactiveBlend = undefined;
	}

	private animate(
		time: number,
		deltaTime: number,
		runningAnimation: boolean,
	): void {
		// animation loop - part 1: initial discarding
		// SS-10504: scene updates wait for the WebGL context too, so that
		// nothing is captured into a lost one
		if (
			this._renderingEngine.closed ||
			this._noWebGL ||
			this._contextUnavailable
		)
			return;

		this._renderingEngine.evaluateFlagState();

		// The shadow map switch (a renderer type change) changes every lit
		// program: apply it before the scene update compiles, so that the
		// update does not compile with the old state and a second compile
		// follows.
		this.applyShadowMapEnabled();

		// Scene updates are suspended while a sliced pass is pending: the
		// pass is not finished and nothing is drawn, as a half-converted
		// scene must not show. The release of the suspension finishes the
		// pass (`update`) and starts the rendering again.
		if (
			this._renderingEngine.show === true &&
			this._renderingEngine.sceneTreeManager.suspendSceneUpdates &&
			this._renderingEngine.sceneTreeManager.slicedPassPending
		)
			return;

		// a shown viewport never draws a half-converted scene: the pass is
		// finished here, and this frame takes its changes like an update.
		// The update below then only applies what changed in the gaps of
		// the pass (it does nothing when the root version is the same).
		const drained =
			this._renderingEngine.show === true &&
			this._renderingEngine.sceneTreeManager.slicedPassPending;
		if (drained) this._renderingEngine.sceneTreeManager.finishSlicedPass();

		// update if needed
		if (
			this._renderingEngine.show === true &&
			(drained ||
				(this._tree.root.version !==
					this._renderingEngine.sceneTreeManager.lastRootVersion &&
					this._renderingEngine.sceneTreeManager
						.suspendSceneUpdates === false))
		) {
			this._renderingEngine.sceneTreeManager.updateSceneTree(
				this._tree.root,
			);
			const sceneChanges =
				this._renderingEngine.sceneTreeManager.takeSceneChanges();
			this._animationEngine.updateAnimationData(sceneChanges);
			this.render();
			this._eventEngine.emitEvent(EVENTTYPE_VIEWPORT.VIEWPORT_UPDATED, {
				viewportId: this._renderingEngine.id,
				sceneChanges,
			} as IViewportUpdatedEvent);
		}

		// Overlays copy the material of their source mesh (SS-10798),
		// after the scene update and before this frame is drawn.
		if (this._renderingEngine.materialBatchManager.hasOverlays)
			this._renderingEngine.materialBatchManager.syncOverlayMaterials();

		if (this._renderingEngine.preRenderingCallback)
			this._renderingEngine.preRenderingCallback(
				this._renderingEngine.renderer,
			);

		if (runningAnimation !== this._runningAnimation) this.render();
		this._runningAnimation = runningAnimation;
		this.updateSceneState();
		if (this._runningAnimation)
			this._renderingEngine.sceneTreeManager.updateTransformations();
		if (this._runningAnimation)
			updateMorphWeights(
				this._tree.root,
				this._renderingEngine.sceneTreeManager.mainNode,
			);

		// get the current size
		const {
			width,
			height,
			adjustedWidth,
			adjustedHeight,
			pixelRatioChanged,
		} = this.calculateSize();
		const aspect = width / height;
		this._sizeChanged =
			pixelRatioChanged ||
			this._lastSize.adjustedHeight !== adjustedHeight ||
			this._lastSize.adjustedWidth !== adjustedWidth ||
			this._lastSize.height !== height ||
			this._lastSize.width !== width;
		this._lastSize = {width, height, adjustedWidth, adjustedHeight};
		if (this._sizeChanged)
			this._renderingEngine.sceneTreeManager.recordChannel("size");

		// animation loop - part 3: update the camera, if there are new movements, they will start / continue the rendering
		this._cameraChanged = this._renderingEngine.cameraEngine.camera
			? this._renderingEngine.cameraManager.updateCamera(
					deltaTime,
					aspect,
				)
			: false;

		// SS-10742: a hidden viewport is not shown while an environment map
		// (of the viewport or of a material) is still loading. Its first
		// frames would show the previous map, and the programs of the new
		// one compile while that frame is on screen.
		const mapsLoading =
			this._hidden && this._renderingEngine.environmentMapLoader.loading;
		if (mapsLoading) {
			// the frame the viewport is shown with is drawn after the wait
			this._hideLogo = false;
			this._waitedForMaps = true;
		} else if (this._waitedForMaps) {
			// The rendering may have stopped during the wait, and a map of
			// a material does not start it.
			this._waitedForMaps = false;
			this.render();
		}

		// animation loop - part 4: evaluating state
		this.checkShadowMapRevisions();
		const states = this.evaluateRenderingState();

		// SS-10519: the post-processing chain changed (built, resized, an
		// option that changes a program, a new camera): compile it before it
		// is drawn. The passes are built again for a new camera here, not in
		// the frame, where that would release the compiled programs.
		let sizeApplied = false;
		if (this.renderPostProcessing()) {
			// While the viewport is hidden, the targets are allocated here
			// at the size of the next frame, not again inside it (the
			// renderer starts at 300x150).
			// (not at size 0, a parent with display: none)
			if (this._hidden && width > 0 && height > 0) {
				if (
					this.applySize(
						{
							width,
							height,
							adjustedWidth,
							adjustedHeight,
							pixelRatioChanged,
						},
						true,
					)
				) {
					// the new targets are allocated by the compile
					this._resizedBeforeFrame = true;
					this._postProcessingCompileRequested = true;
				}
				sizeApplied = true;
			}
			const camera = this._renderingEngine.cameraManager.resolveCamera();
			const rebuilt =
				camera !== undefined &&
				this._renderingEngine.postProcessingManager.updateCamera(
					camera,
				);
			// The viewport is about to be shown: its passes are built again
			// for the first frame (see part 5), here, so that their programs
			// are compiled and waited for like the others.
			if (
				this._hidden &&
				!this._rebuiltForShow &&
				states.showScene !== false &&
				!mapsLoading
			) {
				this._rebuiltForShow = true;
				// built for the new camera just above already
				if (!rebuilt)
					this._renderingEngine.postProcessingManager.changeEffectPass();
			}
		}

		// SS-10836: after the post-processing block above, whose new camera or
		// passes can switch screen-space defines (programsChanged), and before
		// the post-processing compile, which a compile here may request.
		// The post-processing was switched on or off since the last compile,
		// for example by effects added after the scene update. Every program
		// depends on it: compile the scene for the draw it now gets.
		// A full compile requested outside a scene update (a setting that
		// changes the program keys, such as a preset) is taken here too:
		// the scene update above consumed it if it ran. The light signature
		// is refreshed so the next scene update does not compile all again.
		const fullCompilePending =
			this._compileAll && !this._firstCompilePending;
		if (fullCompilePending) {
			this._compileAll = false;
			this._lightSignature = this.lightSignature(
				this._renderingEngine.scene,
			);
		}
		if (fullCompilePending || this.drawChanged())
			this.compileVisibleForDraw(this._renderingEngine.scene);
		else if (
			this._hiddenEnvironmentNotCompiled.size > 0 ||
			(this._runningAnimation && this._hiddenNotCompiled.size > 0)
		)
			// Scene objects are shown without a scene update only by an
			// animation: skip the walk over the hidden ones on other frames.
			this.compileShownEnvironment(
				this._renderingEngine.scene,
				this._runningAnimation,
			);

		// SS-10805: one slice of objects per frame. The post-processing is
		// compiled in the frame after the last slice, before the first visible
		// frame.
		// A viewport that is shown compiles all pending slices at once (a
		// scene update just before the show can queue some): it draws as
		// before, after one compile step.
		const slicesPending = this._compileSlices.length > 0;
		if (slicesPending) {
			this.compileNextSlice(this._renderingEngine.scene);
			while (!this._hidden && this._compileSlices.length > 0)
				this.compileNextSlice(this._renderingEngine.scene);
		}
		const slicesBusy = slicesPending && this._hidden;
		if (!slicesBusy && this._postProcessingCompileRequested)
			this.compilePostProcessing();

		// The programs of the still-frame accumulator, before its first frame
		if (!this._accumulatorCompiled && this.accumulationFrames() > 1) {
			this._accumulatorCompiled = true;
			const before = new Set(this.livePrograms());
			this.accumulator().compile();
			this.waitForNewPrograms(before);
		}

		// A draw would wait for programs that are still compiling. Keep the
		// frame that is on screen (or the logo) until they are ready. The
		// wait of SS-10786 starts to count after the last slice, so the frame
		// of the last slice does not check it.
		const compiling = slicesBusy || !this.shadersCompiled();
		// SS-10805: at most once per frame, and only when the counts changed
		this.reportShaderProgress();

		// toggle the blurring
		this.toggleBusyMode(states.busyMode);

		// animation loop - part 5: the scene is not even shown
		if (
			states.showScene === false ||
			(compiling && this._hidden) ||
			mapsLoading
		) {
			// toggle on logo
			this.toggleLogo(true);

			if (this._hidden === false) {
				// SS-10802: hiding again starts a new loading cycle
				this._renderingEngine.loadingProgressManager.start();
				this.resetCyclePrograms();
				this._eventEngine.emitEvent(
					EVENTTYPE.VIEWPORT.VIEWPORT_HIDDEN,
					{viewportId: this._renderingEngine.id},
				);
				// the passes are built again for the next show
				this._rebuiltForShow = false;
			}

			this._hidden = true;
			return;
		} else {
			// we delay for one render call as some of the postprocessing effects have artefacts in the first call
			if (this._hideLogo === true && this._hidden === true) {
				this.toggleLogo(false);
				this._hideLogo = false;
				// SS-10687: the first visible frame must be drawn
				this._beautyFadeLastStep = -1;

				if (this._hidden === true) {
					this._hasBeenVisible = true;
					// SS-10802: progress 1 arrives before VIEWPORT_VISIBLE
					this._renderingEngine.loadingProgressManager.finish();
					// the counts are done: drop the program references
					this.resetCyclePrograms();
					this._eventEngine.emitEvent(
						EVENTTYPE.VIEWPORT.VIEWPORT_VISIBLE,
						{viewportId: this._renderingEngine.id},
					);
				}

				this._hidden = false;
			} else {
				this._hideLogo = true;
				if (this._hidden === true) {
					// SS-10519: built before the compile when the frame is
					// drawn through the post-processing
					if (!this._rebuiltForShow)
						this._renderingEngine.postProcessingManager.changeEffectPass();
					this._beautyFadeLastStep = -1;
				}
			}
		}

		// animation loop - part 6: the scene is shown, but there is no active rendering happening
		if (
			states.rendering === false ||
			this._renderingEngine.pause === true ||
			compiling
		)
			return;

		// SS-10687: the fade advances by elapsed time on every tick, drawn or
		// not, and is drawn only when it reaches a new step. The first step
		// is the look on screen. A camera, size, shadow map or pixel ratio
		// change draws as usual, and the last step (and the frames that
		// accumulate on it) is never skipped.
		if (states.softShadowRendering) {
			this._softShadowRenderingDurationActive += deltaTime;
			const step = this.beautyFadeStep();
			const lastStep = this._beautyFadeLastStep;
			this._beautyFadeLastStep = step;
			if (
				step === lastStep &&
				step < BEAUTY_FADE_STEPS &&
				!states.updateShadowMap &&
				!pixelRatioChanged &&
				!this._sizeChanged &&
				!this._cameraChanged
			)
				return;
		}

		// animation loop - part 7: there is actual rendering happening
		// do the things that have to be done for standard and beauty rendering in the same way
		const statsShown = this.showStatistics();
		if (statsShown) this._stats!.begin();
		// Roll the beauty shaders back on the next interactive frame, not
		// while the finished beauty frame is still the one on screen.
		this.applyInteractiveShaders();
		this.adaptRenderScale(deltaTime);

		// SS-10566: a request waits for a frame that draws the map. One made
		// after evaluateRenderingState read it waits for the next frame.
		if (states.updateShadowMap) this._updateShadowMapInNextRender = false;
		this.paintFrame(
			deltaTime,
			{
				width,
				height,
				adjustedWidth,
				adjustedHeight,
				// applied above in this tick already
				pixelRatioChanged: pixelRatioChanged && !sizeApplied,
				aspect,
			},
			{
				updateShadowMap: states.updateShadowMap,
				softShadowRendering: states.softShadowRendering,
				compileShaders: false,
				trackBeauty: true,
				notify: true,
			},
		);
		this._hasPresentedFrame = true;

		if (statsShown) this._stats!.end();
	}

	private renderSceneForScreenshot(): void {
		if (
			this._noWebGL ||
			this._renderingEngine.closed ||
			this._contextUnavailable
		)
			return;
		if (!this._renderingEngine.cameraEngine.camera) return;
		if (this._renderingEngine.materialBatchManager.hasOverlays)
			this._renderingEngine.materialBatchManager.syncOverlayMaterials();

		// Before the first presented frame, the interactive shaders are the
		// ones that frame will use. After that, keep whatever is on screen,
		// including a finished beauty pass whose uniforms are restored later.
		if (!this._hasPresentedFrame) this.applyInteractiveShaders();

		const {
			width,
			height,
			adjustedWidth,
			adjustedHeight,
			pixelRatioChanged,
		} = this.calculateSize();
		if (!(width > 0) || !(height > 0)) return;

		this.checkShadowMapRevisions();
		const updateShadowMap =
			this._runningAnimation === true ||
			this._continuousShadowMapUpdate === true ||
			this._updateShadowMapInNextRender === true;

		// The canvas shows the mean of the accumulated frames. Draw that
		// mean again instead of a single frame, unless something changed.
		const rendererSize = this._renderingEngine.renderer.getSize(
			new THREE.Vector2(),
		);
		if (
			!updateShadowMap &&
			!pixelRatioChanged &&
			rendererSize.width === adjustedWidth &&
			rendererSize.height === adjustedHeight &&
			this._accumulator?.present()
		) {
			this._hasPresentedFrame = true;
			return;
		}
		this._updateShadowMapInNextRender = false;

		this.paintFrame(
			0,
			{
				width,
				height,
				adjustedWidth,
				adjustedHeight,
				pixelRatioChanged,
				aspect: width / height,
			},
			{
				updateShadowMap,
				// Draw the shaders already on screen. Advancing the beauty
				// blend here would show a different frame than the canvas.
				softShadowRendering: false,
				compileShaders: true,
				trackBeauty: false,
				notify: false,
			},
		);
		this._hasPresentedFrame = true;
	}

	/**
	 * Brings the canvas and the post-processing targets to the size of the
	 * frame. Before the viewport is shown, the animation loop also calls it
	 * ahead of the post-processing compile (SS-10519), so the targets are
	 * allocated at the size of the first frame, not again inside it.
	 * Returns whether the canvas or the targets were resized.
	 */
	private applySize(
		size: {
			width: number;
			height: number;
			adjustedWidth: number;
			adjustedHeight: number;
			pixelRatioChanged: boolean;
		},
		trackBeauty: boolean,
	): boolean {
		const {
			width,
			height,
			adjustedWidth,
			adjustedHeight,
			pixelRatioChanged,
		} = size;
		const currentSize = new THREE.Vector2();
		this._renderingEngine.renderer.getSize(currentSize);
		// Performance: Direct property comparison instead of Vector2.equals()
		const canvasResized =
			pixelRatioChanged ||
			currentSize.width !== adjustedWidth ||
			currentSize.height !== adjustedHeight;
		// SS-10762: frames of a moving camera may be rendered at a fraction of
		// the drawing buffer. Only the render targets of the post-processing
		// change; the canvas keeps its size.
		const frameScale = this.renderPostProcessing()
			? this.renderScale(trackBeauty)
			: 1;
		this.updateSharpenAtFullSize(trackBeauty, frameScale);
		const scaleChanged =
			this._renderingEngine.postProcessingManager.setRenderScale(
				frameScale,
			);
		const resized = canvasResized || scaleChanged;
		// SS-10796: a scale switch keeps the filtered image of the temporal pass
		// (not after a canvas resize by a screenshot: it left the pass idle)
		if (canvasResized && !trackBeauty)
			this._canvasResizedBeforeFrame = true;
		this._scaleOnlyResize =
			scaleChanged &&
			!canvasResized &&
			!(trackBeauty && this._canvasResizedBeforeFrame);
		if (trackBeauty) this._canvasResizedBeforeFrame = false;
		if (canvasResized)
			this._renderingEngine.renderer.setSize(
				adjustedWidth,
				adjustedHeight,
			);
		if (resized) {
			this._renderingEngine.postProcessingManager.resize(
				adjustedWidth,
				adjustedHeight,
				this._scaleOnlyResize,
			);
		}
		if (canvasResized) {
			this._renderingEngine.renderer.domElement.style.width =
				width + "px";
			this._renderingEngine.renderer.domElement.style.height =
				height + "px";
		}
		// SS-10785: points keep their size on screen while the frames render
		// smaller than the drawing buffer
		if (resized)
			this._renderingEngine.materialLoader.assignPointSize(
				this._renderingEngine.pointSize,
			);
		return resized;
	}

	private paintFrame(
		deltaTime: number,
		size: {
			width: number;
			height: number;
			adjustedWidth: number;
			adjustedHeight: number;
			pixelRatioChanged: boolean;
			aspect: number;
		},
		options: {
			updateShadowMap: boolean;
			softShadowRendering: boolean;
			compileShaders: boolean;
			trackBeauty: boolean;
			notify: boolean;
		},
	): void {
		const {width, height, adjustedWidth, adjustedHeight, aspect} = size;
		let updateShadowMap = options.updateShadowMap;

		// animation loop - part 8: calculate the current size
		let resized = this.applySize(size, options.trackBeauty);
		// SS-10796: only the render scale changed
		let scaleOnly = this._scaleOnlyResize;
		// only a frame of the loop takes it: a screenshot in between does
		// not restart the accumulation of the next shown frame
		if (options.trackBeauty) {
			if (this._resizedBeforeFrame) scaleOnly = false;
			resized ||= this._resizedBeforeFrame;
			this._resizedBeforeFrame = false;
		}

		// animation loop - part 9: adjust the camera (the rendering state would be false if we didn't have a camera)
		const {camera, matrix} =
			this._renderingEngine.cameraManager.adjustCamera(aspect);

		// if a matrix is provided after a camera adjustment
		// that means that the turntable controls or the object controls are activated
		if (matrix) {
			for (let i = 0; i < this._tree.root.children.length; i++) {
				if (
					!(<any>this._tree.root.children[i]).sessionNode ||
					this._tree.root.children[i].excludeViewports.includes(
						this._renderingEngine.id,
					)
				)
					continue;
				const transform = this._tree.root.children[
					i
				].transformations.find((t) => t.id === "objectRotation");
				if (transform) {
					transform.matrix = matrix;
				} else {
					this._tree.root.children[i].addTransformation({
						id: "objectRotation",
						matrix,
					});
				}
			}
			updateShadowMap = true;
			this._renderingEngine.sceneTreeManager.updateTransformations();
			// SS-10566: this frame draws the map with the rotation it just
			// recorded; the next frame does not need to draw it for that
			this.checkShadowMapRevisions();
			this._updateShadowMapInNextRender = false;
		}

		// animation loop - part 10: adjust the anchor elements
		this._renderingEngine.htmlElementAnchorLoader.adjustPositions(
			adjustedWidth / width,
			adjustedHeight / height,
		);

		// animation loop - part 11: adjust some scene settings
		// enable / disable the shadow map
		this.applyShadowMapEnabled();
		// enable / disable lights
		const hiddenLights = this.hideLights();

		// update shadowMap if need
		if (updateShadowMap) {
			if (this._renderingEngine.renderer.shadowMap.enabled) {
				this._renderingEngine.renderer.shadowMap.needsUpdate = true;
				this._shadowMapVersion++;
			}
			this._renderingEngine.environmentGeometryManager.contactShadow?.render();
		}

		// enable / disable the background
		this._renderingEngine.sceneTreeManager.scene.background = this
			._renderingEngine.environmentMapAsBackground
			? this._renderingEngine.environmentMapLoader.environmentMap
			: null;
		// check if we should render with post-processing
		const renderPostProcessing = this.renderPostProcessing();
		// SS-10553: no ambient occlusion while the camera moves, if set
		this._renderingEngine.postProcessingManager.ambientOcclusionSuspended =
			!this._renderingEngine.ambientOcclusionWhileMoving &&
			this.cameraMoving();
		// SS-10872: the reflection noise stays fixed while the camera moves;
		// still frames step it themselves (see SSREffect.setNoiseFrame)
		this._renderingEngine.postProcessingManager.reflectionNoiseFixed =
			options.softShadowRendering !== true && this.cameraMoving();
		const toneMapBackground =
			renderPostProcessing && this.toneMapsBackground();

		// set the background color / alpha
		const clearColor = new THREE.Color(
			this._converter.toThreeJsColorInput(
				this._renderingEngine.clearColor,
			),
		);
		this._renderingEngine.renderer.setClearColor(
			toneMapBackground ? this.backgroundInHdr(clearColor) : clearColor,
			this._renderingEngine.rendererClearAlpha,
		);
		// the shadow planes darken the HDR background as much as the clear
		// colour without it
		this._renderingEngine.environmentGeometryManager.updateHdrBackground(
			toneMapBackground ? this._backgroundInHdr : undefined,
			this._renderingEngine.toneMapping,
			this._renderingEngine.toneMappingExposure,
		);

		const scene = (<SceneTreeManager>this._renderingEngine.sceneTreeManager)
			.scene;
		// A screenshot cannot read the buffer after this call returns.
		// Compile here so the draw waits for programs that an in-flight
		// asynchronous compile has not finished yet.
		if (options.compileShaders) {
			const sceneDraw = this.sceneDraw();
			this.compileForDraw(scene, camera, null, sceneDraw);
			this._compiledFor = sceneDraw;
		}
		// SS-10489: instances nearest first for this frame's camera, once
		// per frame (the passes drawn after this, such as the shadow map
		// and the effects, reuse the order)
		this._renderingEngine.instanceGroupManager.updateDepthOrder(camera);

		const draw = () => {
			// the uniforms are shared by all viewports, so set them for each draw
			GemMaterial.clampColorUniform.value = this._renderingEngine
				.gemClampColor
				? 1
				: 0;
			ToneMappingEffect.toneMapBackgroundUniform.value = toneMapBackground
				? 1
				: 0;
			const scale = toneMapBackground
				? this._backgroundInHdr!.scale
				: [1, 1, 1];
			ToneMappingEffect.backgroundScaleUniform.value.set(
				scale[0],
				scale[1],
				scale[2],
			);
			if (renderPostProcessing) {
				// a frame outside the render loop (screenshot) is drawn on its own
				this._renderingEngine.postProcessingManager.render(
					deltaTime,
					camera,
					!options.trackBeauty,
				);
			} else {
				this._renderingEngine.renderer.render(scene, camera);
			}
		};

		// SS-10744: whether this frame may be filtered over time. Only frames
		// of the render loop, and only while nothing but the camera moves: the
		// previous image is found through the depth and the camera alone.
		const postProcessing = this._renderingEngine.postProcessingManager;
		const temporal =
			options.trackBeauty &&
			renderPostProcessing &&
			postProcessing.temporalAntiAliasingAvailable &&
			!matrix &&
			!updateShadowMap &&
			// SS-10796: a switch of the render scale keeps the filtered image
			(!resized || scaleOnly) &&
			!this._runningAnimation;

		// animation loop - part 12: actual rendering separation
		if (options.softShadowRendering === true) {
			const shadowStateChanged = this.setShaderProperties();
			const accumulationFrames = options.trackBeauty
				? this.accumulationFrames()
				: 0;
			let accumulationConverged = true;
			if (accumulationFrames > 1) {
				const accumulator = this.accumulator();
				const frames = Math.min(
					accumulationFrames,
					accumulator.maxFrames,
				);
				// Averaging frames whose shadows still fade would mix the
				// harder shadows into the still image. A resize clears the
				// canvas, and a new shadow map changes the image.
				// accumulationMode "hdr": the post-processing averages the
				// frames before bloom and tone mapping, the canvas shows the mean
				const postProcessingManager =
					this._renderingEngine.postProcessingManager;
				const hdr =
					renderPostProcessing &&
					this._renderingEngine.accumulationMode === "hdr" &&
					postProcessingManager.hdrAccumulationAvailable;
				if (
					shadowStateChanged ||
					resized ||
					updateShadowMap ||
					hdr !== this._accumulatedInHdr
				) {
					accumulator.restart();
					// SS-10743: a change during the spread settle frames
					// starts their count again (not a shadow map that
					// updates on every frame: the spread would never end)
					if (
						this._settleFramesLeft > 0 &&
						(shadowStateChanged || resized)
					)
						this._settleFramesLeft = SETTLE_SPREAD_FRAMES;
				}
				this._accumulatedInHdr = hdr;
				if (accumulator.count < frames) {
					// SS-10610: the reflection noise follows the frame's place
					// in the mean, so the mean is the same on every load
					SSREffect.setNoiseFrame(
						this._renderingEngine.materialLoader.screenSSRUniforms,
						accumulator.count,
					);
					// and the first frame must not reflect a frame drawn
					// before the mean, whose noise differs from load to load.
					// Not when the frame before started a mean too (a shadow
					// map that updates on every frame restarts it each time).
					const startsMean = accumulator.count === 0;
					// SS-10743: the settle drawings spread over frames, only
					// when there are reflections to settle
					const spread =
						this._renderingEngine.settleReflectionsOverFrames &&
						renderPostProcessing &&
						this.reflectionsEffect() !== undefined;
					// SS-10845: the mean that stays on screen after the fade
					// forgets the fade frames too, however many were drawn
					const fadeEnded =
						shadowStateChanged &&
						this.beautyFadeStep() === BEAUTY_FADE_STEPS;
					if (
						startsMean &&
						(!this._previousFrameStartedMean || fadeEnded)
					) {
						postProcessingManager.invalidateHistory();
						this._settleFramesLeft = spread
							? SETTLE_SPREAD_FRAMES
							: 0;
					}
					this._previousFrameStartedMean = startsMean;
					this._stillReflectionFrames = undefined;
					// SS-10744: the first frames of the HDR mean are shown as
					// a cross-fade from the filtered image of the moving
					// frames; the mean itself is not touched. A mean on the
					// canvas would average the filtered frames: not filtered.
					const still = hdr && temporal;
					if (still)
						postProcessingManager.beginTemporalFrame(
							camera,
							"still",
							Math.min(TEMPORAL_FADE_FRAMES, frames),
						);
					else postProcessingManager.resetTemporalHistory();
					accumulator.beginFrame(camera);
					if (hdr)
						postProcessingManager.beginHdrAccumulation(
							accumulator.count === 0,
						);
					// SS-10767: a frame of the mean stays on screen, so its
					// reflections settle before it is drawn. SS-10743: with
					// settleReflectionsOverFrames the first frame of the mean
					// is drawn again on the next frames instead, each one
					// reflecting the one before, so no frame is drawn six times.
					postProcessingManager.settleReflections = !spread;
					try {
						draw();
					} finally {
						postProcessingManager.settleReflections = false;
						accumulator.endJitter(camera);
						if (hdr) postProcessingManager.endHdrAccumulation();
						if (still)
							postProcessingManager.endTemporalFrame(camera);
					}
					accumulator.endFrame(camera, hdr);
					// a rebuild of the passes restarts the HDR mean: count
					// only the frames it holds, so the averaging goes on
					if (hdr)
						accumulator.setCount(
							postProcessingManager.hdrAccumulationCount,
						);
					// SS-10743: the next frame starts the mean again from the
					// reflections of this one (no new invalidation: this frame
					// started a mean too)
					if (!spread) this._settleFramesLeft = 0;
					else if (this._settleFramesLeft > 0) {
						this._settleFramesLeft--;
						accumulator.restart();
					}
				}
				// otherwise the converged mean is already on the canvas
				accumulationConverged = accumulator.count >= frames;
			} else {
				this._accumulator?.reset();
				this._previousFrameStartedMean = false;
				this._settleFramesLeft = 0;
				// SS-10744: without a mean to fade to, the still image is
				// drawn on its own
				postProcessing.resetTemporalHistory();
				const reflections = renderPostProcessing
					? this.reflectionsEffect()
					: undefined;
				if (reflections) {
					// SS-10738: each frame reflects the one before. After
					// the last change of the image (the still phase starts,
					// the soft shadows fade, a resize, a new shadow map, new
					// reflection passes), the first frame reflects nothing
					// drawn before (drawn with a noise that differs from load
					// to load). A fixed number of frames with the same noise
					// follows, then the last one stays: the image does not
					// depend on how many frames the device draws.
					// A shadow map that updates on every frame (continuous
					// updates, turntable or object controls) counts as a
					// change only once, or the still phase would never end.
					const changed =
						this._stillReflectionFrames === undefined ||
						reflections !== this._stillReflectionEffect ||
						shadowStateChanged ||
						resized ||
						(updateShadowMap && !this._stillShadowMapUpdated);
					this._stillReflectionEffect = reflections;
					this._stillShadowMapUpdated = updateShadowMap;
					if (changed) {
						this._stillReflectionFrames = -1;
					} else if (this._stillReflectionFrames! < 0) {
						this._renderingEngine.postProcessingManager.invalidateHistory();
						this._stillReflectionFrames = 0;
					}
					const count = this._stillReflectionFrames!;
					if (count < STILL_REFLECTION_FRAMES) {
						SSREffect.setNoiseFrame(
							this._renderingEngine.materialLoader
								.screenSSRUniforms,
							0,
						);
						draw();
						if (count >= 0) this._stillReflectionFrames = count + 1;
					}
					// otherwise the last still frame is already on the canvas
					accumulationConverged =
						this._stillReflectionFrames! >= STILL_REFLECTION_FRAMES;
				} else {
					this._stillReflectionFrames = undefined;
					this._stillReflectionEffect = undefined;
					draw();
				}
			}

			// if the duration was long enough and the frames are accumulated, disable the beauty rendering
			// (SS-10392: without a fade the first beauty frame is the final one)
			if (
				options.trackBeauty &&
				accumulationConverged &&
				this._softShadowRenderingTimeout &&
				!this.stillFramesChange()
			) {
				// SS-10392: settled, the countdown sends the event
				this._settledOnScreen = true;
				this._activeRendering = false;
			} else if (
				options.trackBeauty &&
				accumulationConverged &&
				(this.beautyFadeStep() === BEAUTY_FADE_STEPS ||
					!this.stillFramesChange())
			) {
				// stop first: a listener that calls render() starts again
				this.deactivateBeautyRenderShaders();
				this._activeRendering = false;
				this._eventEngine.emitEvent(
					EVENTTYPE.RENDERING.BEAUTY_RENDERING_FINISHED,
					{viewportId: this._renderingEngine.id},
				);
			}
		} else {
			// SS-10744: a frame of a moving camera is blended
			// with the filtered image of the frames before it
			if (temporal && this.cameraMoving()) {
				postProcessing.beginTemporalFrame(camera, "moving");
				try {
					draw();
				} finally {
					postProcessing.endTemporalFrame(camera);
				}
			} else {
				if (options.trackBeauty) postProcessing.resetTemporalHistory();
				draw();
			}
			if (options.trackBeauty) {
				this._previousFrameStartedMean = false;
				this._stillReflectionFrames = undefined;
			}
			// the canvas no longer shows the accumulated frames
			if (options.trackBeauty) this._accumulator?.restart();

			// if the beauty rendering was active, disable it
			if (
				options.trackBeauty &&
				this._softShadowRenderingActive &&
				this._softShadowRenderingTimeout &&
				!this.stillFramesChange()
			) {
				// SS-10392: the beauty frame cannot run here (busy, an
				// animation, no shadow map), this frame is the settled one
				// and the countdown sends the event
				this._settledOnScreen = true;
				this._activeRendering = false;
			} else if (options.trackBeauty && this._softShadowRenderingActive) {
				// stop first: a listener that calls render() starts again
				this.deactivateBeautyRenderShaders();
				this._activeRendering = false;
				this._eventEngine.emitEvent(
					EVENTTYPE.RENDERING.BEAUTY_RENDERING_FINISHED,
					{viewportId: this._renderingEngine.id},
				);
			} else if (
				options.trackBeauty &&
				this._softShadowRenderingTimeout &&
				!this.stillFramesChange()
			) {
				// SS-10392: waiting for the beauty frame after a camera stop.
				// Nothing fades, so the frames until then would all be this
				// one: draw again when the countdown ends.
				this._activeRendering = false;
			}
		}

		// reset the visibility of the threeJs light object
		hiddenLights?.restore();

		if (options.notify && this._renderingEngine.postRenderingCallback)
			this._renderingEngine.postRenderingCallback(
				this._renderingEngine.renderer,
				this._renderingEngine.scene,
				this._renderingEngine.camera,
			);
	}

	private async rasterizeCanvasParent(
		canvasDataUrl: string,
		type: string,
		encoderOptions: number,
	): Promise<string> {
		const canvas = this._renderingEngine.renderer.domElement;
		const anchorContainer =
			this._renderingEngine.htmlElementAnchorLoader.parentDiv;

		await new Promise<void>((resolve) =>
			requestAnimationFrame(() => resolve()),
		);

		const canvasRect = canvas.getBoundingClientRect();
		// the output has the size of the rendered image, which can differ from the
		// displayed size (device pixel ratio, maximum rendering size)
		const outputCanvas = document.createElement("canvas");
		outputCanvas.width = Math.max(1, canvas.width);
		outputCanvas.height = Math.max(1, canvas.height);

		const context = outputCanvas.getContext("2d");
		if (!context) return this.getScreenshot(type, encoderOptions);

		const image = await this.loadImage(canvasDataUrl);
		context.drawImage(image, 0, 0, outputCanvas.width, outputCanvas.height);
		// the HTML elements are positioned in the displayed size
		context.scale(
			outputCanvas.width / Math.max(1, canvasRect.width),
			outputCanvas.height / Math.max(1, canvasRect.height),
		);
		this.drawTextAnchorsToCanvas(context, canvasRect, anchorContainer);

		return outputCanvas.toDataURL(type, encoderOptions);
	}

	private drawTextAnchorsToCanvas(
		context: CanvasRenderingContext2D,
		canvasRect: DOMRect,
		anchorContainer: HTMLDivElement,
	): void {
		const textAnchors = Array.from(
			anchorContainer.querySelectorAll(".sdv-anchor-text"),
		) as HTMLElement[];

		for (const textAnchor of textAnchors) {
			const computedStyle = window.getComputedStyle(textAnchor);
			if (
				computedStyle.display === "none" ||
				computedStyle.visibility === "hidden" ||
				computedStyle.opacity === "0"
			)
				continue;

			const text = textAnchor.innerText || textAnchor.textContent || "";
			if (!text.trim()) continue;

			const textRect = textAnchor.getBoundingClientRect();
			let x = textRect.left - canvasRect.left;
			const y = textRect.top - canvasRect.top;
			let textAlign: CanvasTextAlign;

			switch (computedStyle.textAlign) {
				case "center":
					x += textRect.width / 2;
					textAlign = "center";
					break;
				case "right":
				case "end":
					x += textRect.width;
					textAlign = "right";
					break;
				case "left":
				case "start":
				default:
					textAlign = "left";
			}

			const lineHeight = this.getCanvasLineHeight(
				computedStyle,
				textRect,
			);
			const font =
				computedStyle.font && computedStyle.font !== ""
					? computedStyle.font
					: `${computedStyle.fontStyle} ${computedStyle.fontVariant} ${computedStyle.fontWeight} ${computedStyle.fontSize} ${computedStyle.fontFamily}`;

			context.save();
			context.font = font;
			context.fillStyle = computedStyle.color || "#000000";
			context.textAlign = textAlign;
			context.textBaseline = "top";
			context.globalAlpha = parseFloat(computedStyle.opacity || "1");

			const lines = text.split(/\r?\n/);
			for (let i = 0; i < lines.length; i++) {
				context.fillText(lines[i], x, y + i * lineHeight);
			}

			context.restore();
		}
	}

	private getCanvasLineHeight(
		computedStyle: CSSStyleDeclaration,
		textRect: DOMRect,
	): number {
		const parsedLineHeight = parseFloat(computedStyle.lineHeight);
		if (Number.isFinite(parsedLineHeight)) return parsedLineHeight;

		const parsedFontSize = parseFloat(computedStyle.fontSize);
		if (Number.isFinite(parsedFontSize)) return parsedFontSize * 1.2;

		return Math.max(textRect.height, 1);
	}

	private loadImage(src: string): Promise<HTMLImageElement> {
		return new Promise((resolve, reject) => {
			const image = new Image();
			image.onload = () => resolve(image);
			image.onerror = () =>
				reject(
					new Error(
						"RenderingManager.loadImage: Failed to load image.",
					),
				);
			image.src = src;
		});
	}

	private calculateSize(): {
		adjustedWidth: number;
		adjustedHeight: number;
		pixelRatioChanged: boolean;
		width: number;
		height: number;
	} {
		const deviceRatio = this.pixelRatioOverride ?? window.devicePixelRatio;

		let width = this._width,
			height = this._height;
		if (this._renderingEngine.automaticResizing) {
			width = (<HTMLDivElement>this._renderingEngine.canvas.parentNode)
				.clientWidth;
			height = (<HTMLDivElement>this._renderingEngine.canvas.parentNode)
				.clientHeight;
		}

		// Cap the drawing buffer in physical pixels. setSize multiplies the CSS
		// size by the pixel ratio, so the ratio is physical / css.
		const aspect = width / height;
		let physicalWidth = width * deviceRatio;
		let physicalHeight = height * deviceRatio;
		// The cap is turned to the view: its long side limits the long side of
		// the view, so a portrait view gets the same pixel budget as landscape.
		const cap = this._renderingEngine.maximumRenderingSize;
		const capLong = Math.max(cap.width, cap.height);
		const capShort = Math.min(cap.width, cap.height);
		const maximumRenderingSize =
			height > width
				? {width: capShort, height: capLong}
				: {width: capLong, height: capShort};
		if (
			physicalWidth > maximumRenderingSize.width ||
			physicalHeight > maximumRenderingSize.height
		) {
			if (
				(physicalWidth - maximumRenderingSize.width) / aspect >
				physicalHeight - maximumRenderingSize.height
			) {
				physicalWidth = maximumRenderingSize.width;
				physicalHeight = maximumRenderingSize.width / aspect;
			} else {
				physicalWidth = maximumRenderingSize.height * aspect;
				physicalHeight = maximumRenderingSize.height;
			}
		}

		const widthRatio = width > 0 ? physicalWidth / width : deviceRatio;
		const heightRatio = height > 0 ? physicalHeight / height : widthRatio;
		const pixelRatio = Math.min(widthRatio, heightRatio);
		const pixelRatioChanged =
			this._renderingEngine.renderer.getPixelRatio() !== pixelRatio;
		if (pixelRatioChanged) {
			this._renderingEngine.renderer.setPixelRatio(pixelRatio);
		}

		return {
			width,
			adjustedWidth: width,
			height,
			adjustedHeight: height,
			pixelRatioChanged,
		};
	}

	private deactivateBeautyRenderShaders() {
		// a countdown still pending would start another beauty frame
		if (this._softShadowRenderingTimeout)
			clearTimeout(this._softShadowRenderingTimeout);
		this._softShadowRenderingTimeout = null;
		this._settledOnScreen = false;
		this._beautyShadowState = undefined;
		this._softShadowRenderingActive = false;
		this._softShadowRenderingDurationActive = 0;
		this._beautyFadeLastStep = 0;
		// Keep the shaders that produced the frame now on screen. The next
		// interactive draw applies the cheaper shadow settings.
		this._restoreInteractiveShaders = true;
	}

	private applyInteractiveShaders() {
		const blend = this.interactiveBlend();
		if (!this._restoreInteractiveShaders) {
			// SS-10553: the camera started or stopped moving, or the setting
			// changed, after the interactive look was applied. Uniforms only.
			if (
				this._interactiveBlend === undefined ||
				this._softShadowRenderingActive ||
				this._interactiveBlend === blend
			)
				return;
			this._interactiveBlend = blend;
			this._renderingEngine.materialLoader.updateSoftShadow(
				this._lightSizeUVStart,
				blend,
			);
			return;
		}
		this._restoreInteractiveShaders = false;
		this._renderingEngine.renderer.shadowMap.type = THREE.BasicShadowMap;
		this._interactiveBlend = blend;
		this._renderingEngine.materialLoader.updateSoftShadow(
			this._lightSizeUVStart,
			blend,
		);
	}

	/**
	 * The fraction of the drawing buffer's size the next frame is rendered at
	 * (SS-10762): the adaptive scale (between renderScaleWhileMovingMin and
	 * renderScaleWhileMoving) while the camera moves, otherwise 1.
	 * A frame outside the render loop (a screenshot) is always full size.
	 * SS-10873: the frames after CAMERA_END are full size already, while the
	 * countdown to the beauty rendering runs (they keep the moving look). Not
	 * with a fade-only temporal pass: it has no filtered image to carry over,
	 * so the full size would show at once instead of in the cross-fade.
	 * SS-10881: also with renderScaleWhileMoving 1 when the min is lower.
	 */
	private renderScale(trackBeauty: boolean): number {
		const scale = this._renderingEngine.renderScaleWhileMoving;
		if (!trackBeauty || !this._renderingEngine.scalesWhileMoving) return 1;
		if (!this.cameraMoving()) return 1;
		if (
			this._cameraMotion === "stopping" &&
			!this.autoRotating() &&
			!this._renderingEngine.postProcessingManager.temporalFadeOnly
		)
			return 1;
		return this._adaptiveScale ?? scale;
	}

	/**
	 * SS-10743: with renderScaleWhileMovingMin below renderScaleWhileMoving,
	 * lowers the scale of the moving frames while they come slower than the
	 * display refreshes, and raises it again while they are fast. Only the
	 * times between two moving frames count; a change of the scale resizes
	 * the render targets, so the samples start over after it.
	 * SS-10881: renderScaleWhileMoving 1 is a valid top of the range, and the
	 * first decision of a movement, if it lowers the scale, jumps at least one
	 * step, to the scale whose pixel count fits ADAPTIVE_SCALE_TARGET ms.
	 * Autorotation is a movement (CAMERA_START ... CAMERA_END); the scale
	 * resets to the maximum when the movement ended (motion none, no
	 * autorotation), and on render()
	 * during autorotation (a scene or settings change).
	 */
	private adaptRenderScale(deltaTime: number): void {
		const max = this._renderingEngine.renderScaleWhileMoving;
		const min = Math.max(
			0.25,
			Math.min(max, this._renderingEngine.renderScaleWhileMovingMin),
		);
		if (!(min < max)) {
			this._adaptiveScale = undefined;
			this._adaptiveScaleSamples = [];
			return;
		}
		const current = Math.min(
			max,
			Math.max(min, this._adaptiveScale ?? max),
		);
		this._adaptiveScale = current;
		if (this._cameraMotion !== "moving" && !this.autoRotating()) {
			this._adaptiveScaleSamples = [];
			// each movement starts again at renderScaleWhileMoving: on a
			// 60 Hz screen the frames never come faster than 14 ms, so a
			// slow phase (the first drag after a load) would otherwise lower
			// the scale for good
			if (this._cameraMotion === "none") {
				this._adaptiveScale = max;
				this._adaptiveScaleDecided = false;
				this._adaptiveScaleSkip = ADAPTIVE_SCALE_SKIP;
			}
			return;
		}
		if (this._adaptiveScaleSkip > 0) {
			this._adaptiveScaleSkip--;
			return;
		}
		const samples = this._adaptiveScaleSamples;
		samples.push(deltaTime);
		if (samples.length < ADAPTIVE_SCALE_SAMPLES) return;
		const median = samples.slice().sort((a, b) => a - b)[
			Math.floor(samples.length / 2)
		];
		this._adaptiveScaleSamples = [];
		if (median > ADAPTIVE_SCALE_SLOW) {
			// rounded: repeated steps of 0.1 drift (0.7999999999999999) and
			// would never reach full size again
			let next = roundScale(current - ADAPTIVE_SCALE_STEP);
			if (!this._adaptiveScaleDecided) {
				const fit =
					Math.floor(
						current *
							Math.sqrt(ADAPTIVE_SCALE_TARGET / median) *
							10 +
							1e-6,
					) / 10;
				next = Math.min(next, fit);
			}
			this._adaptiveScale = Math.max(min, next);
		} else if (median < ADAPTIVE_SCALE_FAST)
			this._adaptiveScale = Math.min(
				max,
				roundScale(current + ADAPTIVE_SCALE_STEP),
			);
		this._adaptiveScaleDecided = true;
	}

	/**
	 * SS-10881: full-size moving frames are neither resampled nor sharpened;
	 * the stop frames (SS-10873) and the fade-out after the stop (SS-10796)
	 * are sharpened only when the last moving frame was below full size, so
	 * the sharpening does not jump at the stop.
	 */
	private updateSharpenAtFullSize(
		trackBeauty: boolean,
		frameScale: number,
	): void {
		if (
			trackBeauty &&
			(this._cameraMotion === "moving" || this.autoRotating())
		)
			this._lastMovingFrameSmall = frameScale < 1;
		this._renderingEngine.postProcessingManager.sharpenAtFullSize =
			this._lastMovingFrameSmall;
	}

	/**
	 * The soft-shadow blend of interactive frames: 0 (no PCSS kernel) while
	 * softShadows is off (SS-10683) and while the camera moves with
	 * softShadowsWhileMoving off (SS-10553), otherwise 0.1.
	 */
	private interactiveBlend(): number {
		if (!this._renderingEngine.pcssShadows) return 0;
		return !this._renderingEngine.softShadowsWhileMoving &&
			this.cameraMoving()
			? 0
			: 0.1;
	}

	/**
	 * Whether the camera moves (SS-10553): from CAMERA_START until the
	 * beauty rendering starts after CAMERA_END, and while it autorotates.
	 */
	private cameraMoving(startCountdown = true): boolean {
		const camera = this._renderingEngine.cameraEngine.camera;
		if (
			this._cameraMotion !== "none" &&
			(!camera ||
				camera.id !== this._movingCameraId ||
				camera.controls?.enabled === false)
		) {
			// SS-10553: a switched camera or disabled controls send no
			// CAMERA_END, so end the phase as CAMERA_END would.
			this._cameraMotion = "none";
			if (startCountdown) this.startBeautyRenderCountdown();
		}
		return this._cameraMotion !== "none" || this.autoRotating();
	}

	/** Whether the camera autorotates (SS-10553). */
	private autoRotating(): boolean {
		const camera = this._renderingEngine.cameraEngine.camera;
		if (camera?.type !== CAMERA_TYPE.PERSPECTIVE) return false;
		const controls = <PerspectiveCameraControls>(
			(<PerspectiveCamera>camera).controls
		);
		return (
			controls.enabled !== false &&
			controls.enableAutoRotation === true &&
			controls.autoRotationSpeed !== 0
		);
	}

	private evaluateRenderingState(): {
		showScene: boolean;
		rendering: boolean;
		busyMode: boolean;
		updateShadowMap: boolean;
		softShadowRendering: boolean;
	} {
		// If there is a camera to show the scene and the setting for it is set to true, we show the scene
		let showScene = false;
		if (
			this._renderingEngine.cameraEngine.camera &&
			this._renderingEngine.show === true
		)
			showScene = true;

		// If we should render at all
		let rendering = false;
		if (
			this._activeRendering === true ||
			this._cameraChanged === true ||
			this._sizeChanged === true ||
			this._runningAnimation === true ||
			this._continuousRendering === true
		)
			rendering = true;

		let updateShadowMap = false;
		if (
			this._runningAnimation === true ||
			this._continuousShadowMapUpdate === true ||
			this._updateShadowMapInNextRender === true
		)
			// cleared when the frame is painted
			updateShadowMap = true;

		// special case, autorotation
		if (this._renderingEngine.cameraEngine.camera) {
			const camera = this._renderingEngine.cameraEngine.camera!;
			if (camera.type === CAMERA_TYPE.PERSPECTIVE) {
				const controls = <PerspectiveCameraControls>(
					(<PerspectiveCamera>camera).controls
				);
				if (
					controls.enableAutoRotation === true &&
					controls.autoRotationSpeed !== 0
				)
					return {
						showScene,
						rendering: true,
						updateShadowMap,
						busyMode: this._renderingEngine.busy,
						softShadowRendering: false,
					};
			}
		} else {
			rendering = false;
		}

		// If the scene should be blurred
		let busyMode = false;
		if (this._renderingEngine.busy) busyMode = true;

		// If we should render in beauty mode
		let softShadowRendering = false;
		if (
			this._softShadowRenderingActive === true &&
			busyMode === false &&
			this._continuousRendering === false &&
			(this._renderingEngine.shadows || !this._systemInfo.isIOS) &&
			this._renderingEngine.usingSwiftShader === false &&
			this._runningAnimation === false &&
			this._renderingEngine.type !== RENDERER_TYPE.ATTRIBUTES
		)
			softShadowRendering = true;

		return {
			showScene,
			rendering,
			updateShadowMap,
			busyMode,
			softShadowRendering,
		};
	}

	/** The programs three.js currently keeps; released ones are gone. */
	private livePrograms(): IProgramStatus[] {
		return (this._renderingEngine.renderer.info.programs ??
			[]) as unknown as IProgramStatus[];
	}

	/**
	 * SS-10786: programs of a lost WebGL context never report ready, and the
	 * probe of {@link ParallelCompileWait} is gone with it. The restored
	 * context compiles new programs, with a wait of their own.
	 */
	private forgetPendingCompile(): void {
		// SS-10805: the programs that are left count as done
		this.countProgramsDone(this._compileBatches);
		this._compileBatches = [];
		dropParallelCompileProbe(this._renderingEngine.renderer);
	}

	/**
	 * SS-10805: the programs these batches still wait for count as done in
	 * the shaders progress.
	 */
	private countProgramsDone(batches: typeof this._compileBatches): void {
		for (const batch of batches)
			for (const program of batch.programs)
				this._cycleLinked.add(program);
	}

	/**
	 * Whether the programs started by {@link compileShaders} can be used
	 * without waiting for the driver. Restarts the rendering once they can.
	 */
	private shadersCompiled(): boolean {
		if (this._compileBatches.length === 0) return true;

		const live = this.livePrograms();
		const waiting: typeof this._compileBatches = [];
		for (const batch of this._compileBatches) {
			for (const program of batch.programs) {
				// a released program has nothing left to wait for
				if (!live.includes(program) || program.isReady())
					batch.programs.delete(program);
			}
			if (batch.programs.size === 0) continue;
			// SS-10836: a program keeps the frame while the wait of its own
			// compile runs. After that (SS-10786: the driver does not report
			// it as ready) the frame draws and three.js links what is left on
			// first use.
			if (!batch.wait.expired()) waiting.push(batch);
			// SS-10805: the programs that are left (the wait ended) count as
			// done
			else this.countProgramsDone([batch]);
		}
		if (waiting.length > 0) {
			this._compileBatches = waiting;
			this._compileSkippedFrame = true;
			return false;
		}

		this._compileBatches = [];
		// Frames were skipped. Draw the next one; render() would also restart
		// the beauty countdown that may already have run out meanwhile.
		if (this._compileSkippedFrame) {
			this._activeRendering = true;
			// SS-10687: draw it even when the fade is still at its last step
			this._beautyFadeLastStep = -1;
		}
		this._compileSkippedFrame = false;
		return true;
	}

	/**
	 * Advances the soft-shadow fade.
	 * Returns whether the shadow uniforms differ from the previous fade frame.
	 */
	private setShaderProperties(): boolean {
		const previous = this._beautyShadowState;
		this.applyBeautyShadowState();
		const current = this._beautyShadowState!;
		return (
			!previous ||
			!Object.is(previous[0], current[0]) ||
			!Object.is(previous[1], current[1])
		);
	}

	private applyBeautyShadowState(): void {
		if (!this._renderingEngine.pcssShadows) {
			this.updateBeautySoftShadow(this._lightSizeUVStart, 0);
			return;
		}

		// SS-10687: the look of the step, not of the raw time
		const percentage = this.beautyFadeStep() / BEAUTY_FADE_STEPS;

		if (percentage < 0.25) {
			const percentageMapped = percentage / 0.25;
			this.updateBeautySoftShadow(
				this._lightSizeUVStart,
				percentageMapped,
			);
		} else {
			const percentageMapped = (percentage - 0.25) / (1 - 0.25);
			// this._lightSizeUVStart -> this._lightSizeUVEnd
			this.updateBeautySoftShadow(
				this._lightSizeUVStart +
					(this._lightSizeUVEnd - this._lightSizeUVStart) *
						percentageMapped,
				1.0,
			);
		}
	}

	/**
	 * The fade step the elapsed time has reached, 0 to
	 * {@link BEAUTY_FADE_STEPS}. Step k shows the look of time
	 * k * duration / BEAUTY_FADE_STEPS. A duration of 0 is the last step
	 * (the settled look).
	 */
	private beautyFadeStep(): number {
		const duration = this._renderingEngine.beautyRenderBlendingDuration;
		// SS-10849: without a shadow map the fade changes nothing visible
		if (
			!(duration > 0) ||
			!this._renderingEngine.renderer.shadowMap.enabled
		)
			return BEAUTY_FADE_STEPS;
		return Math.min(
			BEAUTY_FADE_STEPS,
			Math.floor(
				(this._softShadowRenderingDurationActive * BEAUTY_FADE_STEPS) /
					duration,
			),
		);
	}

	private updateBeautySoftShadow(lightSizeUV: number, blending: number) {
		this._renderingEngine.materialLoader.updateSoftShadow(
			lightSizeUV,
			blending,
		);
		this._beautyShadowState = [lightSizeUV, blending];
	}

	/**
	 * The screen space reflections of the post-processing, undefined without
	 * them or with manual post-processing (its passes may change per frame).
	 */
	private reflectionsEffect(): SSREffect | undefined {
		const postProcessingManager =
			this._renderingEngine.postProcessingManager;
		if (postProcessingManager.manualPostProcessing) return undefined;
		return postProcessingManager.effects.find(
			(e) => e.effect instanceof SSREffect,
		)?.effect as SSREffect | undefined;
	}

	/** The number of frames to accumulate on this device, 0 when off. */
	private accumulationFrames(): number {
		const frames = this._systemInfo.isMobile
			? this._renderingEngine.accumulationFramesMobile
			: this._renderingEngine.accumulationFrames;
		return frames > 1 ? frames : 0;
	}

	private accumulator(): StillFrameAccumulator {
		if (!this._accumulator)
			this._accumulator = new StillFrameAccumulator(
				this._renderingEngine.renderer,
			);
		return this._accumulator;
	}

	/**
	 * SS-10681: shows or hides the Stats.js panels, creating them on the first
	 * show, and writes their style only when the setting changed.
	 * @returns whether the panels are shown, and so have to be updated.
	 */
	private showStatistics(): boolean {
		const show = this._renderingEngine.showStatistics;
		if (show && !this._stats) this.createStats();
		if (show !== this._statsDisplayed && this._stats) {
			this._statsDisplayed = show;
			for (const stats of this._stats.stats)
				stats.dom.style.display = show ? "" : "none";
		}
		return show;
	}

	private startAndStopRendering() {
		const environmentMapLoaded =
			this._stateEngine.viewportEngines[this._renderingEngine.id]
				?.environmentMapLoaded;
		const environmentMap = this._renderingEngine.environmentMap;
		if (
			environmentMap !== "null" &&
			environmentMap !== "none" &&
			this._renderingEngine.environmentMapLoader.environmentMap ===
				null &&
			environmentMapLoaded &&
			environmentMapLoaded.resolved === false
		) {
			environmentMapLoaded.then(() => this.startAndStopRendering());
			return;
		}

		this._activeRendering = true;
		// something changed, the accumulated frames are outdated
		this._accumulator?.restart();
		this._stillReflectionFrames = undefined;
		// and so is the previous frame the reflections read
		this._renderingEngine.postProcessingManager.invalidateHistory();
		// and the filtered image of the frames before (SS-10744)
		this._renderingEngine.postProcessingManager.resetTemporalHistory();
		this.stopBeautyRenderCountdown();
		// SS-10392: when nothing fades, the next frame is drawn in the
		// settled look, and the countdown only sends the event. Changes in a
		// row (a drag) restart it, so the event comes once at their end.
		if (!this.stillFramesChange()) this.startBeautyRendering();
		// SS-10687: this call asks for a frame. When nothing fades, the beauty
		// rendering has started above, and its first tick must draw (the
		// settled look); the first tick of a real fade does not.
		this._beautyFadeLastStep = -1;
		this.startBeautyRenderCountdown();
	}

	private startBeautyRenderCountdown() {
		// a countdown still pending (a change during a drag) is replaced
		if (this._softShadowRenderingTimeout)
			clearTimeout(this._softShadowRenderingTimeout);
		const timeout = setTimeout(() => {
			if (this._softShadowRenderingTimeout !== timeout) return;
			this._softShadowRenderingTimeout = null;
			// the viewport was closed while the countdown ran
			if (this._renderingEngine.closed) return;
			if (this._settledOnScreen && !this.stillFramesChange()) {
				// the settled frame is on screen already
				this.deactivateBeautyRenderShaders();
				this._eventEngine.emitEvent(
					EVENTTYPE.RENDERING.BEAUTY_RENDERING_FINISHED,
					{viewportId: this._renderingEngine.id},
				);
				return;
			}
			this.startBeautyRendering();
		}, this._renderingEngine.beautyRenderDelay);
		this._softShadowRenderingTimeout = timeout;
	}

	private startBeautyRendering() {
		// SS-10553: a change during a drag (a hide, a setting) does not end
		// the moving phase; CAMERA_END starts the countdown again. With both
		// settings on, the beauty rendering starts as before.
		// drops a stale moving phase; the beauty rendering starts right here
		this.cameraMoving(false);
		if (
			this._cameraMotion === "moving" &&
			(!this._renderingEngine.ambientOcclusionWhileMoving ||
				!this._renderingEngine.softShadowsWhileMoving ||
				// SS-10762, SS-10881: the frames may be small until the camera
				// stopped
				this._renderingEngine.scalesWhileMoving)
		)
			return;
		// the moving phase ends with the beauty rendering
		if (this._cameraMotion === "stopping") this._cameraMotion = "none";
		this._softShadowRenderingActive = true;
		this._softShadowRenderingDurationActive = 0;
		this._beautyFadeLastStep = 0;
		// the frames while the countdown ran may have stopped the rendering
		this._activeRendering = true;
		this.activateBeautyRenderShaders();
	}

	/**
	 * Whether the frames after a change differ from each other on a still
	 * camera (SS-10392): the soft-shadow fade, the frame accumulation, or a
	 * post-processing effect that changes between frames (SS-10688: ambient
	 * occlusion varies its noise per frame, reflections read the previous
	 * frame; bloom, outline or vignette do not). Otherwise one frame shows the
	 * settled look. The fade never runs where the shadow map is off
	 * (SwiftShader, the attributes renderer).
	 */
	private stillFramesChange(): boolean {
		return (
			(this._renderingEngine.shadows &&
				this._renderingEngine.pcssShadows &&
				this._renderingEngine.usingSwiftShader === false &&
				this._renderingEngine.type !== RENDERER_TYPE.ATTRIBUTES) ||
			this.accumulationFrames() > 1 ||
			(this.renderPostProcessing() &&
				this._renderingEngine.postProcessingManager
					.effectsChangeBetweenFrames)
		);
	}

	private startRendering() {
		this._activeRendering = true;
		this._accumulator?.restart();
		this._stillReflectionFrames = undefined;
		this.stopBeautyRenderCountdown();
	}

	private stopBeautyRenderCountdown() {
		if (this._softShadowRenderingTimeout)
			clearTimeout(this._softShadowRenderingTimeout);
		this.deactivateBeautyRenderShaders();
	}

	private stopRendering() {
		this.startBeautyRenderCountdown();
	}

	private toggleBusyMode(toggle: boolean) {
		if (
			this._renderingEngine.branding.busyModeDisplay ===
			BUSY_MODE_DISPLAY.BLUR
		) {
			this._renderingEngine.htmlElementAnchorLoader.toggleBusyMode(
				toggle,
			);
			if (toggle) {
				if (
					navigator.userAgent.toLowerCase().indexOf("firefox") > -1 &&
					navigator.userAgent.toLowerCase().indexOf("android") > -1
				)
					return;
				this._renderingEngine.renderer.domElement.style.filter =
					"blur(3px)";
			} else {
				this._renderingEngine.renderer.domElement.style.filter = "";
			}
		} else if (
			this._renderingEngine.branding.busyModeDisplay ===
			BUSY_MODE_DISPLAY.SPINNER
		) {
			if (toggle) {
				this._renderingEngine.spinnerDivElement.style.visibility =
					"visible";
			} else {
				this._renderingEngine.spinnerDivElement.style.visibility =
					"hidden";
			}
		}
	}

	private toggleLogo(toggle: boolean) {
		if (this._renderingEngine.logoDivElement)
			this._renderingEngine.logoDivElement.style.display = toggle
				? "inherit"
				: "none";
		if (this._renderingEngine.canvas)
			this._renderingEngine.canvas.style.display = !toggle
				? "inherit"
				: "none";
	}

	// #endregion Private Methods (14)
}
