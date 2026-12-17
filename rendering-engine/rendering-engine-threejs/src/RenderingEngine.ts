import * as THREE from "three";

import {AnimationEngine} from "@shapediver/viewer.rendering-engine.animation-engine";
import {
	CameraEngine,
	type ICamera,
	type OrthographicCameraProperties,
	type PerspectiveCameraProperties,
} from "@shapediver/viewer.rendering-engine.camera-engine";
import {
	CanvasEngine,
	type ICanvas,
} from "@shapediver/viewer.rendering-engine.canvas-engine";
import {LightEngine} from "@shapediver/viewer.rendering-engine.light-engine";
import {type IConvert3Dto2DResult} from "@shapediver/viewer.rendering-engine.rendering-engine";
import {
	type ITree,
	type ITreeNode,
	MaterialBasicLineData,
	MaterialPointData,
	MaterialStandardData,
	Tree,
} from "@shapediver/viewer.shared.node-tree";
import {
	Converter,
	DomEventEngine,
	EventEngine,
	EVENTTYPE_RENDERING,
	EVENTTYPE_VIEWPORT,
	Logger,
	SESSION_SETTINGS_MODE,
	SettingsEngine,
	ShapeDiverViewerEnvironmentMapError,
	StateEngine,
	SystemInfo,
	UuidGenerator,
} from "@shapediver/viewer.shared.services";
import {
	BUSY_MODE_DISPLAY,
	type Color,
	ENVIRONMENT_MAP_FILTERING,
	ENVIRONMENT_MAP_ORIENTATION,
	ENVIRONMENT_MAP_PBR_MODE,
	FLAG_TYPE,
	type IGeometryData,
	type IIntersectionFilter,
	type ILoadingProgress,
	type ISceneState,
	type ISDTFAttributeVisualizationData,
	type ISDTFItemData,
	type ISDTFOverview,
	type IViewportLoadingProgressEvent,
	type IViewportSettingsSections,
	type IViewportUpdatedEvent,
	LOADING_PHASE,
	LOADING_PROGRESS_DISPLAY,
	MATERIAL_TYPE,
	RENDERER_TYPE,
	type SceneChangeChannel,
	SPINNER_POSITIONING,
	TEXTURE_ENCODING,
	TONE_MAPPING,
	type ViewportCreationDefinition,
	VISIBILITY_MODE,
} from "@shapediver/viewer.shared.types";
import {quat, vec2, vec3} from "gl-matrix";
import {type IRenderingEngineThreeJS} from "./interfaces/IRenderingEngine";
import {
	ENVIRONMENT_MAP_TYPE,
	EnvironmentMapLoader,
} from "./loaders/EnvironmentMapLoader";
import {GeometryLoader} from "./loaders/GeometryLoader";
import {HTMLElementAnchorLoader} from "./loaders/HTMLElementAnchorLoader";
import {LightLoader} from "./loaders/LightLoader";
import {adaptShaders, MaterialLoader} from "./loaders/MaterialLoader";
import {ARManager} from "./managers/ARManager";
import {CameraManager} from "./managers/CameraManager";
import {EnvironmentGeometryManager} from "./managers/EnvironmentGeometryManager";
import {FlagManager} from "./managers/FlagManager";
import {InstanceGroupManager} from "./managers/InstanceGroupManager";
import {
	type LoadingProgressUpdate,
	type RenderingBranding,
} from "./managers/LoadingOverlay";
import {
	LoadingProgressManager,
	sessionCountsForViewport,
} from "./managers/LoadingProgressManager";
import {MaterialBatchManager} from "./managers/MaterialBatchManager";
import {PostProcessingManager} from "./managers/PostProcessingManager";
import {PulseEffectManager} from "./managers/PulseEffectManager";
import {RenderingManager} from "./managers/RenderingManager";
import {SceneTracingManager} from "./managers/SceneTracingManager";
import {createSDTFOverview} from "./managers/sceneTree/SDTFUtils";
import {assignEnvironmentMapForThreeJsData} from "./managers/sceneTree/ThreeJsDataUtils";
import {SceneTreeManager} from "./managers/SceneTreeManager";
import {
	DEFAULT_MAXIMUM_RENDERING_SIZE,
	SettingsManager,
} from "./managers/SettingsManager";
import {SDColor} from "./objects/SDColor";
import {css} from "./styling/viewport-css";

/**
 * A quarter turn around the vertical axis that moves custom .hdr maps from the
 * legacy Viewer orientation to the three.js orientation (SS-10522).
 */
const THREEJS_ORIENTATION_CORRECTION = quat.fromValues(
	0,
	-Math.SQRT1_2,
	0,
	Math.SQRT1_2,
);

export class RenderingEngine implements IRenderingEngineThreeJS {
	private readonly _animationEngine: AnimationEngine =
		AnimationEngine.instance;
	private readonly _arManager: ARManager;

	// constructor properties
	private readonly _branding: RenderingBranding;

	// engines
	private readonly _cameraEngine: CameraEngine;
	private readonly _cameraManager: CameraManager;

	// viewer essentials
	private readonly _canvas: ICanvas;
	private readonly _canvasEngine: CanvasEngine = CanvasEngine.instance;
	// Every color made by createThreeJsColor, for a change of the automatic
	// color adjustment. Weak: a color of a removed material must not stay
	// alive for good, and every computation makes new ones.
	private _colorCache: WeakRef<SDColor>[] = [];
	// The first color made from each value, held strongly. A material copies
	// the value into a color of its own (three's setValues), so nothing else
	// holds that SDColor, and MaterialLoader.assignColorCorrection finds it by
	// value. Bounded by the number of distinct colors, not by computations.
	private readonly _colorByValue = new Map<string, SDColor>();
	// the length at which the next createThreeJsColor drops the dead entries
	private _colorCachePruneAt = 256;

	// utils
	private readonly _converter: Converter = Converter.instance;
	private readonly _domEventEngine: DomEventEngine;
	private readonly _environmentGeometryManager: EnvironmentGeometryManager;
	private readonly _logger: Logger = Logger.instance;

	// loaders
	private readonly _environmentMapLoader: EnvironmentMapLoader;
	private readonly _eventEngine: EventEngine = EventEngine.instance;
	private readonly _flagManager: FlagManager;
	private readonly _geometryLoader: GeometryLoader;
	private readonly _instanceGroupManager: InstanceGroupManager;
	private readonly _loadingProgress: LoadingProgressManager;
	private readonly _materialBatchManager: MaterialBatchManager;
	private readonly _htmlElementAnchorLoader: HTMLElementAnchorLoader;
	private readonly _id: string;
	private readonly _lightEngine: LightEngine;
	private readonly _lightLoader: LightLoader;
	private readonly _materialLoader: MaterialLoader;
	private readonly _postProcessingManager: PostProcessingManager;
	private readonly _pulseEffectManager: PulseEffectManager;
	private readonly _renderingManager: RenderingManager;
	private readonly _sceneTracingManager: SceneTracingManager;
	private readonly _sceneTreeManager: SceneTreeManager;
	private readonly _settingsManager: SettingsManager;
	private readonly _stateEngine: StateEngine = StateEngine.instance;
	private readonly _systemInfo: SystemInfo = SystemInfo.instance;
	private readonly _tree: ITree = Tree.instance;
	private readonly _visibility: VISIBILITY_MODE;
	private readonly _visibilitySessionIds?: string[];
	readonly #defaultLogo: string =
		"https://viewer.shapediver.com/v3/graphics/logo_animated_breath.svg";
	readonly #defaultLogoStatic: string =
		"https://viewer.shapediver.com/v3/graphics/logo.png";
	readonly #defaultSpinner: string =
		"https://viewer.shapediver.com/v3/graphics/spinner_ripple.svg";

	// settings
	private _accumulationFrames: number = 0;
	private _accumulationFramesMobile: number = 0;
	private _accumulationMode: "display" | "hdr" = "display";
	private _ambientOcclusionWhileMoving: boolean = true;
	private _renderScaleWhileMoving: number = 1;
	private _renderScaleFilter: "bilinear" | "bicubic" | "sharp" = "bilinear";
	private _renderScaleWhileMovingMin: number = 1;
	private _settleReflectionsOverFrames: boolean = false;
	private _arRotation: vec3 = vec3.create();
	private _arScale: vec3 = vec3.fromValues(1, 1, 1);
	private _arTranslation: vec3 = vec3.create();
	private _automaticColorAdjustment: boolean = true;
	private _automaticResizing: boolean = true;
	private _beautyRenderBlendingDuration: number = 1500;
	private _beautyRenderDelay: number = 50;
	private _busy: boolean = false;
	private _busyModeDisplay: BUSY_MODE_DISPLAY = BUSY_MODE_DISPLAY.SPINNER;
	private _clearAlpha: number = 1.0;
	private _clearColor: Color = "#e2e2e2ff";

	// viewer global vars
	private _closed: boolean = false;
	private _loadingOverlayToken?: string;
	private _enableAR: boolean = true;
	private _environmentMap: string | string[] = "null";
	private _environmentMapAnalyticDfg: boolean = false;
	private _environmentMapAsBackground: boolean = false;
	private _environmentMapBlurriness: number = 0;
	private _environmentMapFiltering: ENVIRONMENT_MAP_FILTERING =
		ENVIRONMENT_MAP_FILTERING.GGX;
	private _environmentMapForUnlitMaterials: boolean = false;
	private _environmentMapIntensity: number = 1;
	private _environmentMapOrientation: ENVIRONMENT_MAP_ORIENTATION =
		ENVIRONMENT_MAP_ORIENTATION.THREEJS;
	private _environmentMapPbrMode: ENVIRONMENT_MAP_PBR_MODE =
		ENVIRONMENT_MAP_PBR_MODE.MODERN;
	private _environmentMapResolution: string = "1024";
	private _environmentMapSquaredRoughnessBend: boolean = false;
	private _environmentMapRotation: quat = quat.create();
	private _gemNormalMapResolution: number = 512;
	private _gemTracing: "sphere" | "facets" = "facets";
	private _gridVisibility: boolean = false;
	private _groundPlaneShadowVisibility: boolean = false;
	private _groundPlaneVisibility: boolean = false;
	// held here until the helper exists, see changeSceneExtents
	private _contactShadowVisibility: boolean = true;
	private _lights: boolean = true;
	private _logoDivElement: HTMLDivElement;
	private _maximumRenderingSize: {width: number; height: number} = this
		._systemInfo.isMobile
		? {...DEFAULT_MAXIMUM_RENDERING_SIZE.mobile}
		: {...DEFAULT_MAXIMUM_RENDERING_SIZE.desktop};
	private _maximumRenderingSizeBeforeScreenshot?: {
		width: number;
		height: number;
	};
	/**
	 * CSS height of the canvas before an explicit-resolution screenshot resized
	 * it (SS-10875). Smooth lines scale their width with image height over this
	 * height, so they keep their on-screen thickness relative to the image.
	 */
	private _lineReferenceCssHeight?: number;
	private _pause: boolean = false;
	private _physicalGemDispersion: boolean = true;
	private _physicalGemFresnel: boolean = true;
	private _gemExitRefraction: "legacy" | "physical" = "legacy";
	private _gemEnvironmentMapLookup: "metal" | "mirrored" = "metal";
	private _gemExitPointSearch: "legacy" | "reference" | "exact" = "legacy";
	private _gemDispersionMode: "path" | "exit" = "path";
	private _gemInternalLight: "legacy" | "lossy" = "legacy";
	private _gemLighting: "all" | "firstSurface" | "environment" =
		"environment";
	private _gemSceneRefraction: boolean = false;
	private _gemEnvironmentMapIntensity: number = 1.2;
	// separate environment map of the gems, undefined = not set (SS-10784)
	private _gemEnvironmentMap: string | string[] | undefined = undefined;
	// the gem map whose texture is on the gems; differs from _gemEnvironmentMap only while a load runs
	private _gemEnvironmentMapApplied: string | string[] | undefined =
		undefined;
	// the filtering the applied gem map was loaded with
	private _gemEnvironmentMapAppliedFiltering: ENVIRONMENT_MAP_FILTERING =
		ENVIRONMENT_MAP_FILTERING.GGX;
	/** The `environmentMapResolution` that the applied gem map was loaded with. */
	private _gemEnvironmentMapAppliedResolution: string = "1024";
	private _gemEnvironmentMapRotation: quat = quat.create();
	// the gem map is a custom .hdr map (not built-in), decided from the gem map
	private _gemEnvironmentMapCustomHdr: boolean = false;
	private _gemEnvironmentMapLoadCount: number = 0;
	private _gemClampColor: boolean = false;
	private _postRenderingCallback?:
		| ((
				renderer: THREE.WebGLRenderer,
				scene: THREE.Scene,
				camera: THREE.Camera,
		  ) => void)
		| undefined;
	private _preRenderingCallback?:
		| ((renderer: THREE.WebGLRenderer) => void)
		| undefined;
	private _renderer: THREE.WebGLRenderer;
	private _shadows: boolean = true;
	private _show: boolean = false;
	private _showStatistics: boolean = false;
	private _softShadows: boolean = true;
	private _softShadowsWhileMoving: boolean = true;
	private _shadowFilter: "smooth" | "hard" = "smooth";
	private _spinnerDivElement: HTMLDivElement;
	private _viewportCreationDefinition: ViewportCreationDefinition;
	private _toneMapping: TONE_MAPPING = TONE_MAPPING.ACES_FILMIC;
	private _type: RENDERER_TYPE = RENDERER_TYPE.STANDARD;
	private _useLegacyLights: boolean = false;
	private _renderListCut: boolean = true;
	private _visualizeAttributes:
		| ((
				overview: ISDTFOverview,
				itemData?: ISDTFItemData,
		  ) => ISDTFAttributeVisualizationData)
		| undefined;

	constructor(properties: Partial<ViewportCreationDefinition>) {
		// THREE object has default Y, we change that (although it doesn't work everywhere)
		THREE.Object3D.DEFAULT_UP = new THREE.Vector3(0, 0, 1);
		THREE.ColorManagement.enabled = false;

		// adapt some of the three.js shaders according to our needs
		adaptShaders();

		// add css to the document
		const style = document.createElement("style");
		style.innerHTML = css;
		document.head.appendChild(style);

		const prop = Object.assign({}, properties);
		this._viewportCreationDefinition = prop;
		const branding = Object.assign({}, prop.branding);

		// setting some of the provided properties
		this._id = prop.id || UuidGenerator.instance.create();
		this._visibilitySessionIds = prop.visibilitySessionIds;
		this._visibility = prop.visibility || VISIBILITY_MODE.SESSION;
		const loadingProgressDisplay =
			branding.loadingProgressDisplay || LOADING_PROGRESS_DISPLAY.NONE;
		this._branding = {
			logo:
				branding.logo === undefined
					? loadingProgressDisplay === LOADING_PROGRESS_DISPLAY.NONE
						? this.#defaultLogo
						: this.#defaultLogoStatic
					: branding.logo,
			backgroundColor: branding.backgroundColor || "#393a45FF",
			busyModeSpinner:
				branding.busyModeSpinner === undefined
					? this.#defaultSpinner
					: branding.busyModeSpinner,
			busyModeDisplay:
				branding.busyModeDisplay || BUSY_MODE_DISPLAY.SPINNER,
			spinnerPositioning:
				branding.spinnerPositioning || SPINNER_POSITIONING.BOTTOM_RIGHT,
			loadingProgressDisplay,
			loadingStatusText: branding.loadingStatusText === true,
			loadingStatusLabels: {...branding.loadingStatusLabels},
			loadingStatusColor: branding.loadingStatusColor,
		};

		// creation of viewer essentials
		this._canvas = this._canvasEngine.getCanvas(
			this._canvasEngine.createCanvasObject(prop.canvas),
		);

		// creation of the engines (all singleton engines were created already)
		this._domEventEngine = new DomEventEngine(this._canvas.canvasElement);
		this._cameraEngine = new CameraEngine(this);
		this._lightEngine = new LightEngine(this);

		// creation of the managers (all singleton engines were created already)
		this._cameraManager = new CameraManager(this);
		this._environmentGeometryManager = new EnvironmentGeometryManager(this);
		this._sceneTracingManager = new SceneTracingManager(this);
		this._sceneTreeManager = new SceneTreeManager(this);
		this._renderingManager = new RenderingManager(this);
		this._postProcessingManager = new PostProcessingManager(this);
		this._pulseEffectManager = new PulseEffectManager(this);
		this._settingsManager = new SettingsManager(this, {
			sessionSettingsMode:
				prop.sessionSettingsMode || SESSION_SETTINGS_MODE.FIRST,
			sessionSettingsId: prop.sessionSettingsId,
		});
		this._arManager = new ARManager(this);
		this._flagManager = new FlagManager(this, {
			flags: prop.flags,
		});

		// loaders
		this._environmentMapLoader = new EnvironmentMapLoader(this);
		this._materialLoader = new MaterialLoader(this);
		this._instanceGroupManager = new InstanceGroupManager(this);
		this._materialBatchManager = new MaterialBatchManager(this);
		this._geometryLoader = new GeometryLoader(this);
		this._htmlElementAnchorLoader = new HTMLElementAnchorLoader(this);
		this._lightLoader = new LightLoader(this);

		// start the creation and initialization process
		this._renderer = this.renderingManager.createRenderer(
			this._canvas.canvasElement,
		);
		// SS-10802: created after the renderer, so a failing renderer
		// leaves no listener at the reporter (close() would never run)
		this._loadingProgress = new LoadingProgressManager(
			this.id,
			this._eventEngine,
			(sessionId) =>
				sessionCountsForViewport(
					sessionId,
					this._stateEngine.sessionEngines,
					this.id,
					this._visibility,
					this._visibilitySessionIds,
				),
		);
		this._spinnerDivElement = this.renderingManager.addSpinner(
			this._canvas.canvasElement,
			this._branding,
		);
		this._logoDivElement = this.renderingManager.addLogo(
			this._canvas.canvasElement,
			this._branding,
		);
		// SS-10803: the logo overlay shows the loading progress
		if (
			this._branding.loadingProgressDisplay !==
				LOADING_PROGRESS_DISPLAY.NONE ||
			this._branding.loadingStatusText
		)
			this._loadingOverlayToken = this._eventEngine.addListener(
				EVENTTYPE_VIEWPORT.LOADING_PROGRESS,
				(e) => {
					const event = e as IViewportLoadingProgressEvent;
					if (event.viewportId === this.id)
						this.updateLoadingProgress(event.loadingProgress);
				},
			);

		// creation of the managers (all singleton engines were created already)
		this._cameraManager.init();
		this._environmentGeometryManager.init();
		this._sceneTracingManager.init();
		this._sceneTreeManager.init();
		this._renderingManager.init();
		this._postProcessingManager.init();
		this._settingsManager.init();
		this._arManager.init();

		// loaders
		this._environmentMapLoader.init();
		this._materialLoader.init();
		this._geometryLoader.init();
		this._htmlElementAnchorLoader.init();
		this._lightLoader.init();
	}

	/**
	 * The number of jittered frames that are averaged while nothing changes
	 * (desktop). 0 and 1 turn the accumulation off.
	 */
	public get accumulationFrames(): number {
		return this._accumulationFrames;
	}

	public set accumulationFrames(value: number) {
		this._accumulationFrames = toFrameCount(value);
	}

	/**
	 * The number of jittered frames that are averaged while nothing changes
	 * on mobile devices. 0 and 1 turn the accumulation off.
	 */
	public get accumulationFramesMobile(): number {
		return this._accumulationFramesMobile;
	}

	public set accumulationFramesMobile(value: number) {
		this._accumulationFramesMobile = toFrameCount(value);
	}

	/**
	 * Where the accumulated frames are averaged: "display" on the canvas,
	 * after tone mapping, "hdr" in the HDR buffer of the post-processing,
	 * before bloom and tone mapping. "hdr" falls back to "display" without
	 * HDR post-processing.
	 */
	public get accumulationMode(): "display" | "hdr" {
		return this._accumulationMode;
	}

	public set accumulationMode(value: "display" | "hdr") {
		this._accumulationMode = value === "hdr" ? "hdr" : "display";
		this._postProcessingManager.hdrAccumulation =
			this._accumulationMode === "hdr";
	}

	/**
	 * Whether ambient occlusion is drawn while the camera moves (SS-10553).
	 * false: it returns with the beauty rendering after the camera stopped.
	 */
	public get ambientOcclusionWhileMoving(): boolean {
		return this._ambientOcclusionWhileMoving;
	}

	public set ambientOcclusionWhileMoving(value: boolean) {
		this._ambientOcclusionWhileMoving = value;
	}

	/**
	 * The fraction of the drawing buffer's width and height the frames are
	 * rendered at while the camera moves (SS-10762). 1: full size. It is the
	 * scale of the first frames of each camera move and the top of the adaptive
	 * range of renderScaleWhileMovingMin (SS-10881).
	 */
	public get renderScaleWhileMoving(): number {
		return this._renderScaleWhileMoving;
	}

	public set renderScaleWhileMoving(value: number) {
		this._renderScaleWhileMoving = value;
	}

	/**
	 * How the smaller frames of {@link renderScaleWhileMoving} are enlarged:
	 * "bicubic" with a Catmull-Rom filter, "sharp" with that filter and a
	 * sharpening that ends at the stop, or fades out with HDR accumulation of
	 * more than 1 frame (SS-10796).
	 */
	public get renderScaleFilter(): "bilinear" | "bicubic" | "sharp" {
		return this._renderScaleFilter;
	}

	public set renderScaleFilter(value: "bilinear" | "bicubic" | "sharp") {
		this._renderScaleFilter = value;
	}

	/**
	 * The lowest render scale while the camera moves (SS-10743). When below
	 * renderScaleWhileMoving (also when that is 1), the scale adapts to the
	 * frame time between the two, starting each move at renderScaleWhileMoving
	 * (SS-10881). A drag that starts while the camera still glides, or right
	 * after it stops, continues that move. 1 (or any value >= renderScaleWhileMoving): the scale stays
	 * at renderScaleWhileMoving.
	 */
	public get renderScaleWhileMovingMin(): number {
		return this._renderScaleWhileMovingMin;
	}

	public set renderScaleWhileMovingMin(value: number) {
		this._renderScaleWhileMovingMin = value;
	}

	/**
	 * Whether the frames while the camera moves can be drawn below full size
	 * (SS-10881): the lower end of the range of renderScaleWhileMoving and
	 * renderScaleWhileMovingMin is below 1.
	 */
	public get scalesWhileMoving(): boolean {
		return (
			Math.max(
				0.25,
				Math.min(
					this._renderScaleWhileMoving,
					this._renderScaleWhileMovingMin,
				),
			) < 1
		);
	}

	/**
	 * The first frame of a still image is drawn again over the next frames
	 * until its screen-space reflections settle (SS-10767).
	 */
	public get settleReflectionsOverFrames(): boolean {
		return this._settleReflectionsOverFrames;
	}

	public set settleReflectionsOverFrames(value: boolean) {
		this._settleReflectionsOverFrames = value;
	}

	public get arRotation(): vec3 {
		return this._arRotation;
	}

	public set arRotation(value: vec3) {
		this._arRotation = value;
	}

	public get arScale(): vec3 {
		return this._arScale;
	}

	public set arScale(value: vec3) {
		this._arScale = value;
	}

	public get arTranslation(): vec3 {
		return this._arTranslation;
	}

	public set arTranslation(value: vec3) {
		this._arTranslation = value;
	}

	public get automaticColorAdjustment(): boolean {
		return this._automaticColorAdjustment;
	}

	public set automaticColorAdjustment(value: boolean) {
		this.noteSetting(
			"colorManagement",
			this.automaticColorAdjustment,
			value,
		);
		if (this._automaticColorAdjustment === value) return;
		this._automaticColorAdjustment = value;
		this.colorCache.forEach((c) => c.colorCorrection(value));
		this._materialLoader.assignColorCorrection(value);
		this._instanceGroupManager.refreshColors();
		this._pulseEffectManager.refreshInstanceBaseColors();
	}

	public get automaticResizing(): boolean {
		return this._automaticResizing;
	}

	public set automaticResizing(value: boolean) {
		this._automaticResizing = value;
	}

	public get beautyRenderBlendingDuration(): number {
		return this._beautyRenderBlendingDuration;
	}

	public set beautyRenderBlendingDuration(value: number) {
		this._beautyRenderBlendingDuration = value;
	}

	public get beautyRenderDelay(): number {
		return this._beautyRenderDelay;
	}

	public set beautyRenderDelay(value: number) {
		this._beautyRenderDelay = value;
	}

	public get branding(): RenderingBranding {
		return this._branding;
	}

	public get busy(): boolean {
		return this._busy;
	}

	public set busy(value: boolean) {
		this._busy = value;
	}

	public get busyModeDisplay(): BUSY_MODE_DISPLAY {
		return this._busyModeDisplay;
	}

	public set busyModeDisplay(value: BUSY_MODE_DISPLAY) {
		this._busyModeDisplay = value;
	}

	public get camera(): THREE.Camera {
		return this._cameraManager.camera;
	}

	public get cameraEngine(): CameraEngine {
		return this._cameraEngine;
	}

	public get cameraManager(): CameraManager {
		return this._cameraManager;
	}

	public get canvas(): HTMLCanvasElement {
		return this._canvas.canvasElement;
	}

	public get clearAlpha(): number {
		return this._clearAlpha;
	}

	public set clearAlpha(value: number) {
		this.noteSetting("colorManagement", this.clearAlpha, value);
		this._clearAlpha = value;
	}

	public get clearColor(): Color {
		return this._clearColor;
	}

	public set clearColor(value: Color) {
		this.noteSetting("colorManagement", this.clearColor, value);
		this._clearColor = value;
	}

	public get closed(): boolean {
		return this._closed;
	}

	/** The colors made by createThreeJsColor that are still in use. */
	public get colorCache(): SDColor[] {
		const colors: SDColor[] = [];
		for (const ref of this._colorCache) {
			const color = ref.deref();
			if (color) colors.push(color);
		}
		return colors;
	}

	public get contactShadowBlur(): number {
		return this._environmentGeometryManager.contactShadowBlur;
	}

	public set contactShadowBlur(value: number) {
		this.noteSetting("environmentGeometry", this.contactShadowBlur, value);
		this._environmentGeometryManager.contactShadowBlur = value;
	}

	public get contactShadowDarkness(): number {
		return this._environmentGeometryManager.contactShadowDarkness;
	}

	public set contactShadowDarkness(value: number) {
		this.noteSetting(
			"environmentGeometry",
			this.contactShadowDarkness,
			value,
		);
		this._environmentGeometryManager.contactShadowDarkness = value;
	}

	public get contactShadowHeight(): number {
		return this._environmentGeometryManager.contactShadowHeight;
	}

	public set contactShadowHeight(value: number) {
		this.noteSetting(
			"environmentGeometry",
			this.contactShadowHeight,
			value,
		);
		this._environmentGeometryManager.contactShadowHeight = value;
	}

	public get contactShadowOpacity(): number {
		return this._environmentGeometryManager.contactShadowOpacity;
	}

	public set contactShadowOpacity(value: number) {
		this.noteSetting(
			"environmentGeometry",
			this.contactShadowOpacity,
			value,
		);
		this._environmentGeometryManager.contactShadowOpacity = value;
	}

	public get contactShadowVisibility(): boolean {
		return (
			this._environmentGeometryManager.contactShadow?.visible ??
			this._contactShadowVisibility
		);
	}

	public set contactShadowVisibility(value: boolean) {
		this.noteSetting(
			"environmentGeometry",
			this.contactShadowVisibility,
			value,
		);
		this._environmentGeometryManager.setContactShadowVisible(value);
		this._contactShadowVisibility = value;
	}

	public get continuousRendering(): boolean {
		return this._renderingManager.continuousRendering;
	}

	public set continuousRendering(value: boolean) {
		this._renderingManager.continuousRendering = value;
	}

	public get continuousShadowMapUpdate(): boolean {
		return this._renderingManager.continuousShadowMapUpdate;
	}

	public set continuousShadowMapUpdate(value: boolean) {
		this._renderingManager.continuousShadowMapUpdate = value;
	}

	public get defaultLineMaterial(): MaterialBasicLineData {
		return this.materialLoader.defaultLineMaterialData;
	}

	public set defaultLineMaterial(value: MaterialBasicLineData) {
		this.noteSetting("materialSettings", this.defaultLineMaterial, value);
		this.materialLoader.defaultLineMaterialData = value;
	}

	public get defaultMaterial(): MaterialStandardData {
		return this.materialLoader.defaultMaterialData;
	}

	public set defaultMaterial(value: MaterialStandardData) {
		this.noteSetting("materialSettings", this.defaultMaterial, value);
		this.materialLoader.defaultMaterialData = value;
	}

	public get defaultMaterialColor(): Color {
		return this.materialLoader.defaultMaterialData.color;
	}

	public set defaultMaterialColor(value: Color) {
		// It sets the line and point colors as well.
		this.noteSetting("materialSettings", this.defaultMaterialColor, value);
		this.noteSetting(
			"materialSettings",
			this.materialLoader.defaultLineMaterialData.color,
			value,
		);
		this.noteSetting(
			"materialSettings",
			this.materialLoader.defaultPointMaterialData.color,
			value,
		);
		this.materialLoader.defaultMaterialData.color = value;
		this.materialLoader.assignDefaultMaterial();
		this.materialLoader.defaultLineMaterialData.color = value;
		this.materialLoader.assignDefaultLineMaterial();
		this.materialLoader.defaultPointMaterialData.color = value;
		this.materialLoader.assignDefaultPointMaterial();
	}

	public get defaultPointMaterial(): MaterialPointData {
		return this.materialLoader.defaultPointMaterialData;
	}

	public set defaultPointMaterial(value: MaterialPointData) {
		this.noteSetting("materialSettings", this.defaultPointMaterial, value);
		this.materialLoader.defaultPointMaterialData = value;
	}

	public get domEventEngine(): DomEventEngine {
		return this._domEventEngine;
	}

	public get enableAR(): boolean {
		return this._enableAR;
	}

	public set enableAR(value: boolean) {
		this._enableAR = value;
	}

	public get environmentGeometryManager(): EnvironmentGeometryManager {
		return this._environmentGeometryManager;
	}

	public get environmentMap(): string | string[] {
		return this._environmentMap;
	}

	public set environmentMap(value: string | string[]) {
		this.noteSetting("environment", this.environmentMap, value);
		const previous = this._environmentMap;
		this._environmentMap = value;
		this._environmentMapLoader.load(this.environmentMap).catch((error) => {
			if (error instanceof ShapeDiverViewerEnvironmentMapError) {
				this._logger.error(error.message);
			} else {
				this._logger.error(
					`RenderingEngine.environmentMap: Error while loading environment map ${value}: ${error}`,
				);
			}

			this._environmentMap = previous;
			this._environmentMapLoader.load(this.environmentMap);
		});
	}

	public get environmentMapAnalyticDfg(): boolean {
		return this._environmentMapAnalyticDfg;
	}

	public set environmentMapAnalyticDfg(value: boolean) {
		this.noteSetting("environment", this.environmentMapAnalyticDfg, value);
		this._environmentMapAnalyticDfg = value;
		this._materialLoader.assignEnvironmentMapAnalyticDfg(value);
	}

	public get environmentMapSquaredRoughnessBend(): boolean {
		return this._environmentMapSquaredRoughnessBend;
	}

	public set environmentMapSquaredRoughnessBend(value: boolean) {
		this.noteSetting(
			"environment",
			this.environmentMapSquaredRoughnessBend,
			value,
		);
		this._environmentMapSquaredRoughnessBend = value;
		this._materialLoader.assignEnvironmentMapSquaredRoughnessBend(value);
	}

	public get environmentMapAsBackground(): boolean {
		return this._environmentMapAsBackground;
	}

	public set environmentMapAsBackground(value: boolean) {
		this.noteSetting("environment", this.environmentMapAsBackground, value);
		this._environmentMapAsBackground = value;
	}

	public get environmentMapBlurriness(): number {
		return this._environmentMapBlurriness;
	}

	public set environmentMapBlurriness(value: number) {
		this.noteSetting("environment", this.environmentMapBlurriness, value);
		this._environmentMapBlurriness = value;
		this._sceneTreeManager.scene.backgroundBlurriness =
			this._environmentMapBlurriness;
	}

	public get environmentMapFiltering(): ENVIRONMENT_MAP_FILTERING {
		return this._environmentMapFiltering;
	}

	public set environmentMapFiltering(value: ENVIRONMENT_MAP_FILTERING) {
		this.noteSetting("environment", this.environmentMapFiltering, value);
		if (this._environmentMapFiltering === value) return;
		this.assignEnvironmentMapFiltering(value);
		// HDR maps are prefiltered on load, reload the current one with the new filtering
		this._environmentMapLoader
			.load(this.environmentMap)
			.catch((error) =>
				this._logger.error(
					`RenderingEngine.environmentMapFiltering: Error while reloading environment map ${this.environmentMap}: ${error}`,
				),
			);
	}

	public get environmentMapForUnlitMaterials(): boolean {
		return this._environmentMapForUnlitMaterials;
	}

	public set environmentMapForUnlitMaterials(value: boolean) {
		this.noteSetting(
			"environment",
			this.environmentMapForUnlitMaterials,
			value,
		);
		this._environmentMapForUnlitMaterials = value;
		this._materialLoader.assignEnvironmentMapForUnlitMaterials(value);
	}

	public get environmentMapIntensity(): number {
		return this._environmentMapIntensity;
	}

	public set environmentMapIntensity(value: number) {
		this.noteSetting("environment", this.environmentMapIntensity, value);
		this._environmentMapIntensity = value;
		this._sceneTreeManager.scene.backgroundIntensity = value;
		this._materialLoader.assignEnvironmentMapIntensity(value);
		assignEnvironmentMapForThreeJsData(
			this._environmentMapLoader.environmentMap,
			this._environmentMapLoader.type,
			this.environmentMapIntensity,
			this.effectiveEnvironmentMapRotation,
		);
	}

	public get environmentMapOrientation(): ENVIRONMENT_MAP_ORIENTATION {
		return this._environmentMapOrientation;
	}

	public set environmentMapOrientation(value: ENVIRONMENT_MAP_ORIENTATION) {
		this.noteSetting("environment", this.environmentMapOrientation, value);
		this._environmentMapOrientation = value;
		this._materialLoader.assignEnvironmentMapIrradianceMirror(
			!this.threeJsOrientationApplied,
		);
		this._materialLoader.assignEnvironmentMapRotation(
			this.effectiveEnvironmentMapRotation,
		);
		this._materialLoader.assignGemEnvironmentMapIrradianceMirror(
			!this.threeJsOrientationAppliedToGemMap,
		);
		this._materialLoader.assignGemEnvironmentMapRotation(
			this.effectiveGemEnvironmentMapRotation,
		);
		assignEnvironmentMapForThreeJsData(
			this._environmentMapLoader.environmentMap,
			this._environmentMapLoader.type,
			this.environmentMapIntensity,
			this.effectiveEnvironmentMapRotation,
		);
	}

	public get environmentMapPbrMode(): ENVIRONMENT_MAP_PBR_MODE {
		return this._environmentMapPbrMode;
	}

	public set environmentMapPbrMode(value: ENVIRONMENT_MAP_PBR_MODE) {
		this.noteSetting("environment", this.environmentMapPbrMode, value);
		this._environmentMapPbrMode = value;
		this._materialLoader.assignEnvironmentMapPbrMode(value);
	}

	public get environmentMapLoader(): EnvironmentMapLoader {
		return this._environmentMapLoader;
	}

	public get environmentMapResolution(): string {
		return this._environmentMapResolution;
	}

	public set environmentMapResolution(value: string) {
		this.noteSetting("environment", this.environmentMapResolution, value);
		this._environmentMapResolution = value;
		this._environmentMapLoader.load(this.environmentMap);
		// a built-in gem map is loaded with the resolution too
		this.reloadGemEnvironmentMap();
	}

	public get environmentMapRotation(): quat {
		return this._environmentMapRotation;
	}

	public set environmentMapRotation(value: quat) {
		this.noteSetting("environment", this.environmentMapRotation, value);
		this._environmentMapRotation = value;
		this._materialLoader.assignEnvironmentMapRotation(
			this.effectiveEnvironmentMapRotation,
		);
		assignEnvironmentMapForThreeJsData(
			this._environmentMapLoader.environmentMap,
			this._environmentMapLoader.type,
			this.environmentMapIntensity,
			this.effectiveEnvironmentMapRotation,
		);
	}

	public get gemNormalMapResolution(): number {
		return this._gemNormalMapResolution;
	}

	public set gemNormalMapResolution(value: number) {
		this.noteSetting(
			"materialSettings",
			this.gemNormalMapResolution,
			value,
		);
		if (this._gemNormalMapResolution === value) return;
		this._gemNormalMapResolution = value;
		this._geometryLoader.recaptureGemNormalMaps();
	}

	public get gemEnvironmentMapIntensity(): number {
		return this._gemEnvironmentMapIntensity;
	}

	public set gemEnvironmentMapIntensity(value: number) {
		this.noteSetting(
			"materialSettings",
			this.gemEnvironmentMapIntensity,
			value,
		);
		this._gemEnvironmentMapIntensity = value;
		this._materialLoader.assignGemEnvironmentMapIntensity(value);
	}

	/**
	 * A separate environment map for the gems that have no environment map of
	 * their own. Takes the same inputs as {@link environmentMap}. Undefined
	 * means not set: the gems use the map of the viewport.
	 */
	public get gemEnvironmentMap(): string | string[] | undefined {
		return this._gemEnvironmentMap;
	}

	public set gemEnvironmentMap(value: string | string[] | undefined) {
		this.noteSetting("materialSettings", this._gemEnvironmentMap, value);
		if (this._gemEnvironmentMap === value) return;
		this._gemEnvironmentMap = value;
		this.loadGemEnvironmentMap(value, (error) => {
			if (error instanceof ShapeDiverViewerEnvironmentMapError) {
				this._logger.error(error.message);
			} else {
				this._logger.error(
					`RenderingEngine.gemEnvironmentMap: Error while loading environment map ${value}: ${error}`,
				);
			}
		});
	}

	public get gemEnvironmentMapRotation(): quat {
		return this._gemEnvironmentMapRotation;
	}

	public set gemEnvironmentMapRotation(value: quat) {
		this.noteSetting(
			"materialSettings",
			this._gemEnvironmentMapRotation,
			value,
		);
		this._gemEnvironmentMapRotation = value;
		this._materialLoader.assignGemEnvironmentMapRotation(
			this.effectiveGemEnvironmentMapRotation,
		);
	}

	public get gemClampColor(): boolean {
		return this._gemClampColor;
	}

	public set gemClampColor(value: boolean) {
		this.noteSetting("materialSettings", this.gemClampColor, value);
		this._gemClampColor = value;
	}

	public get gemTracing(): "sphere" | "facets" {
		return this._gemTracing;
	}

	public set gemTracing(value: "sphere" | "facets") {
		this.noteSetting("materialSettings", this.gemTracing, value);
		if (this._gemTracing === value) return;
		this._gemTracing = value;
		this._geometryLoader.recaptureGemNormalMaps();
	}

	/**
	 * The rotation that is handed to the material system. It equals the
	 * user's rotation, except for custom .hdr maps with the three.js
	 * orientation, where the orientation correction is applied on top.
	 */
	public get effectiveEnvironmentMapRotation(): quat {
		if (this.threeJsOrientationApplied)
			return quat.multiply(
				quat.create(),
				THREEJS_ORIENTATION_CORRECTION,
				this._environmentMapRotation,
			);
		return this._environmentMapRotation;
	}

	/**
	 * Whether the three.js orientation is applied to the current map: only
	 * custom .hdr maps with the "threejs" orientation. Built-in maps and
	 * cube maps look the same in both orientations.
	 */
	public get threeJsOrientationApplied(): boolean {
		return (
			this._environmentMapOrientation ===
				ENVIRONMENT_MAP_ORIENTATION.THREEJS &&
			this._environmentMapLoader.type === ENVIRONMENT_MAP_TYPE.HDR &&
			!this._environmentMapLoader.isBuiltInEnvironmentMap
		);
	}

	/**
	 * The rotation that is handed to the gems on the gem environment map. It
	 * equals the gem rotation, except for custom .hdr gem maps with the
	 * three.js orientation.
	 */
	public get effectiveGemEnvironmentMapRotation(): quat {
		if (this.threeJsOrientationAppliedToGemMap)
			return quat.multiply(
				quat.create(),
				THREEJS_ORIENTATION_CORRECTION,
				this._gemEnvironmentMapRotation,
			);
		return this._gemEnvironmentMapRotation;
	}

	/**
	 * Like {@link threeJsOrientationApplied}, for the gem environment map.
	 */
	public get threeJsOrientationAppliedToGemMap(): boolean {
		return (
			this._environmentMapOrientation ===
				ENVIRONMENT_MAP_ORIENTATION.THREEJS &&
			this._gemEnvironmentMapCustomHdr
		);
	}

	/**
	 * Loads the gem environment map and applies it to the gems. A load is
	 * dropped when a newer one was started, the map was unset or the engine
	 * closed. When the newest load fails, `onError` is called and
	 * `gemEnvironmentMap` is set back to the map that is applied.
	 */
	private loadGemEnvironmentMap(
		value: string | string[] | undefined,
		onError: (error: unknown) => void,
		reverting = false,
	): void {
		const loadId = ++this._gemEnvironmentMapLoadCount;
		if (value === undefined) {
			this._gemEnvironmentMapApplied = undefined;
			this._gemEnvironmentMapCustomHdr = false;
			this._materialLoader.assignGemEnvironmentMap(
				null,
				ENVIRONMENT_MAP_TYPE.NULL,
				false,
			);
			this._sceneTreeManager.recordChannel("environment");
			this._renderingManager.render();
			return;
		}

		const filtering = this._environmentMapFiltering;
		const resolution = this._environmentMapResolution;
		// the loading task of this load, ended whatever the outcome
		const eventId = this._environmentMapLoader.createTaskId();
		(async () => {
			const result = this._environmentMapLoader.loadEnvMap(
				value,
				eventId,
			);
			const map = await result.map;
			if (this._closed || loadId !== this._gemEnvironmentMapLoadCount) {
				this._environmentMapLoader.endTask(eventId);
				return;
			}
			this._gemEnvironmentMapApplied = value;
			this._gemEnvironmentMapAppliedFiltering = filtering;
			this._gemEnvironmentMapAppliedResolution = resolution;
			this._gemEnvironmentMapCustomHdr =
				result.type === ENVIRONMENT_MAP_TYPE.HDR &&
				!this._environmentMapLoader.isBuiltInEnvironmentMapName(
					result.name,
				);
			this._materialLoader.assignGemEnvironmentMapIrradianceMirror(
				!this.threeJsOrientationAppliedToGemMap,
			);
			this._materialLoader.assignGemEnvironmentMapRotation(
				this.effectiveGemEnvironmentMapRotation,
			);
			this._materialLoader.assignGemEnvironmentMap(
				map,
				result.type,
				true,
			);
			this._sceneTreeManager.recordChannel("environment");
			this._environmentMapLoader.endTask(eventId);
			// the map may arrive after the viewport stopped rendering
			this._renderingManager.render();
		})().catch((error) => {
			// does not cancel twice if the loader has cancelled the task already
			this._environmentMapLoader.endTask(eventId, true);
			// only the newest load reports, and its map is not applied: back to the applied one
			if (this._closed || loadId !== this._gemEnvironmentMapLoadCount)
				return;
			onError(error);
			const applied = this._gemEnvironmentMapApplied;
			this._gemEnvironmentMap = applied;
			// the applied map was loaded with another filtering or resolution than the current one:
			// load it again, unless it is the map that just failed (a reload of the applied map)
			if (
				!reverting &&
				applied !== undefined &&
				JSON.stringify(applied) !== JSON.stringify(value) &&
				(this._gemEnvironmentMapAppliedFiltering !==
					this._environmentMapFiltering ||
					this._gemEnvironmentMapAppliedResolution !==
						this._environmentMapResolution)
			)
				this.loadGemEnvironmentMap(applied, onError, true);
		});
	}

	public get geometryLoader(): GeometryLoader {
		return this._geometryLoader;
	}

	public get pulseEffectManager(): PulseEffectManager {
		return this._pulseEffectManager;
	}

	public get instanceGroupManager(): InstanceGroupManager {
		return this._instanceGroupManager;
	}

	public get materialBatchManager(): MaterialBatchManager {
		return this._materialBatchManager;
	}

	public get gridColor(): Color {
		return this._environmentGeometryManager.gridColor;
	}

	public set gridColor(value: Color) {
		this.noteSetting("environmentGeometry", this.gridColor, value);
		this._environmentGeometryManager.gridColor = value;
	}

	public get gridVisibility(): boolean {
		return this._gridVisibility;
	}

	public set gridVisibility(value: boolean) {
		this.noteSetting("environmentGeometry", this.gridVisibility, value);
		this._environmentGeometryManager.setGridVisible(value);
		this._gridVisibility = value;
	}

	public get groundPlaneColor(): Color {
		return this._environmentGeometryManager.groundPlaneColor;
	}

	public set groundPlaneColor(value: Color) {
		this.noteSetting("environmentGeometry", this.groundPlaneColor, value);
		this._environmentGeometryManager.groundPlaneColor = value;
	}

	public get groundPlaneShadowColor(): Color {
		return this._environmentGeometryManager.groundPlaneShadowColor;
	}

	public set groundPlaneShadowColor(value: Color) {
		this.noteSetting(
			"environmentGeometry",
			this.groundPlaneShadowColor,
			value,
		);
		this._environmentGeometryManager.groundPlaneShadowColor = value;
	}

	public get groundPlaneShadowVisibility(): boolean {
		return this._groundPlaneShadowVisibility;
	}

	public set groundPlaneShadowVisibility(value: boolean) {
		this.noteSetting(
			"environmentGeometry",
			this.groundPlaneShadowVisibility,
			value,
		);
		this._environmentGeometryManager.setGroundPlaneShadowVisible(value);
		this._groundPlaneShadowVisibility = value;
	}

	public get groundPlaneVisibility(): boolean {
		return this._groundPlaneVisibility;
	}

	public set groundPlaneVisibility(value: boolean) {
		this.noteSetting(
			"environmentGeometry",
			this.groundPlaneVisibility,
			value,
		);
		this._environmentGeometryManager.setGroundPlaneVisible(value);
		this._groundPlaneVisibility = value;
	}

	public get htmlElementAnchorLoader(): HTMLElementAnchorLoader {
		return this._htmlElementAnchorLoader;
	}

	public get id(): string {
		return this._id;
	}

	public get lightEngine(): LightEngine {
		return this._lightEngine;
	}

	public get lightLoader(): LightLoader {
		return this._lightLoader;
	}

	public get lightScene(): string {
		return this.lightEngine.lightScene
			? this.lightEngine.lightScene.id
			: "";
	}

	public get lightSceneId(): string {
		return this.lightEngine.lightScene
			? this.lightEngine.lightScene.id
			: "";
	}

	public get lights(): boolean {
		return this._lights;
	}

	public set lights(value: boolean) {
		this.noteSetting("shadows", this.lights, value);
		// the programs are compiled with the lights of the draw
		if (value !== this._lights)
			this._renderingManager?.requestFullCompile();
		this._lights = value;
	}

	public get loadDefaultCameras(): boolean {
		return this._cameraEngine.loadDefaultCameras;
	}

	public set loadDefaultCameras(value: boolean) {
		this._cameraEngine.loadDefaultCameras = value;
	}

	public get logoDivElement(): HTMLDivElement {
		return this._logoDivElement;
	}

	public get materialLoader(): MaterialLoader {
		return this._materialLoader;
	}

	public get materialOverrideType(): MATERIAL_TYPE | undefined {
		return this.materialLoader.materialOverrideType;
	}

	public set materialOverrideType(value: MATERIAL_TYPE | undefined) {
		this.noteSetting("materialSettings", this.materialOverrideType, value);
		this.materialLoader.materialOverrideType = value;
	}

	public get maximumRenderingSize(): {
		width: number;
		height: number;
	} {
		return this._maximumRenderingSize;
	}

	public set maximumRenderingSize(value: {width: number; height: number}) {
		this._maximumRenderingSize = value;
	}

	/**
	 * The maximum rendering size to store in the settings. A screenshot with an
	 * explicit resolution changes {@link maximumRenderingSize} until it is done;
	 * this is the value from before.
	 */
	public get maximumRenderingSizeToSave(): {width: number; height: number} {
		return (
			this._maximumRenderingSizeBeforeScreenshot ??
			this._maximumRenderingSize
		);
	}

	public get minimalRendering(): boolean {
		return this.renderingManager.minimalRendering;
	}

	public get outputEncoding(): TEXTURE_ENCODING {
		switch (this._renderer.outputColorSpace) {
			case THREE.SRGBColorSpace:
				return TEXTURE_ENCODING.SRGB;
			case THREE.LinearSRGBColorSpace:
			default:
				return TEXTURE_ENCODING.LINEAR;
		}
	}

	public set outputEncoding(value: TEXTURE_ENCODING) {
		this.noteSetting("colorManagement", this.outputEncoding, value);
		const before = this._renderer.outputColorSpace;
		switch (value) {
			case TEXTURE_ENCODING.SRGB:
				this._renderer.outputColorSpace = THREE.SRGBColorSpace;
				break;
			case TEXTURE_ENCODING.LINEAR:
			default:
				this._renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
				break;
		}
		// the output color space is in the key of every program drawn to the canvas
		if (before !== this._renderer.outputColorSpace) {
			this._renderingManager?.requestFullCompile();
			this._renderingManager?.requestPostProcessingCompile();
			this._renderingManager?.requestAccumulatorCompile();
		}
	}

	public get pause(): boolean {
		return this._pause;
	}

	public set pause(value: boolean) {
		this._pause = value;
	}

	public get physicallyCorrectLights(): boolean {
		return !this._useLegacyLights;
	}

	public set physicallyCorrectLights(value: boolean) {
		this.noteSetting(
			"colorManagement",
			this.physicallyCorrectLights,
			value,
		);
		this._useLegacyLights = !value;
	}

	public get physicalGemDispersion(): boolean {
		return this._physicalGemDispersion;
	}

	public set physicalGemDispersion(value: boolean) {
		this.noteSetting("materialSettings", this.physicalGemDispersion, value);
		this._physicalGemDispersion = value;
		this._materialLoader.assignPhysicalGemDispersion(value);
	}

	public get physicalGemFresnel(): boolean {
		return this._physicalGemFresnel;
	}

	public set physicalGemFresnel(value: boolean) {
		this.noteSetting("materialSettings", this.physicalGemFresnel, value);
		this._physicalGemFresnel = value;
		this._materialLoader.assignPhysicalGemFresnel(value);
	}

	public get gemExitRefraction(): "legacy" | "physical" {
		return this._gemExitRefraction;
	}

	public set gemExitRefraction(value: "legacy" | "physical") {
		this.noteSetting("materialSettings", this.gemExitRefraction, value);
		this._gemExitRefraction = value;
		this._materialLoader.assignGemExitRefraction(value);
	}

	public get gemEnvironmentMapLookup(): "metal" | "mirrored" {
		return this._gemEnvironmentMapLookup;
	}

	public set gemEnvironmentMapLookup(value: "metal" | "mirrored") {
		this.noteSetting(
			"materialSettings",
			this.gemEnvironmentMapLookup,
			value,
		);
		this._gemEnvironmentMapLookup = value;
		this._materialLoader.assignGemEnvironmentMapLookup(value);
	}

	public get gemDispersionMode(): "path" | "exit" {
		return this._gemDispersionMode;
	}

	public set gemDispersionMode(value: "path" | "exit") {
		this.noteSetting("materialSettings", this.gemDispersionMode, value);
		this._gemDispersionMode = value;
		this._materialLoader.assignGemDispersionMode(value);
	}

	public get gemExitPointSearch(): "legacy" | "reference" | "exact" {
		return this._gemExitPointSearch;
	}

	public set gemExitPointSearch(value: "legacy" | "reference" | "exact") {
		this.noteSetting("materialSettings", this.gemExitPointSearch, value);
		this._gemExitPointSearch = value;
		this._materialLoader.assignGemExitPointSearch(value);
	}

	public get gemInternalLight(): "legacy" | "lossy" {
		return this._gemInternalLight;
	}

	public set gemInternalLight(value: "legacy" | "lossy") {
		this.noteSetting("materialSettings", this.gemInternalLight, value);
		this._gemInternalLight = value;
		this._materialLoader.assignGemInternalLight(value);
	}

	public get gemLighting(): "all" | "firstSurface" | "environment" {
		return this._gemLighting;
	}

	public set gemLighting(value: "all" | "firstSurface" | "environment") {
		this.noteSetting("materialSettings", this.gemLighting, value);
		this._gemLighting = value;
		this._materialLoader.assignGemLighting(value);
	}

	/**
	 * Whether light leaving a gem shows the opaque scene behind it (prongs,
	 * bezel, band) in screen space, see `GemMaterial.sceneRefraction`. Off by
	 * default. Has no effect on mobile devices (cost not measured there).
	 */
	public get gemSceneRefraction(): boolean {
		return this._gemSceneRefraction;
	}

	public set gemSceneRefraction(value: boolean) {
		this.noteSetting("materialSettings", this.gemSceneRefraction, value);
		this._gemSceneRefraction = value;
		this._materialLoader.assignGemSceneRefraction(
			this.gemSceneRefractionActive,
		);
	}

	/** Whether {@link gemSceneRefraction} is on and applies on this device. */
	public get gemSceneRefractionActive(): boolean {
		return this._gemSceneRefraction && !this._systemInfo.isMobile;
	}

	/**
	 * The clear alpha the renderer draws with. With
	 * {@link gemSceneRefractionActive} it stays below 1: three.js then clears
	 * its transmission texture to alpha 0.5, which tells the gems where no
	 * opaque object was drawn. 1 - 1/1024 still gives 255 in an 8-bit canvas.
	 */
	public get rendererClearAlpha(): number {
		return this.gemSceneRefractionActive
			? Math.min(this._clearAlpha, 1 - 1 / 1024)
			: this._clearAlpha;
	}

	public get pointSize(): number {
		return this.materialLoader.defaultPointMaterialData.size || 1;
	}

	public set pointSize(value: number) {
		this.noteSetting("materialSettings", this.pointSize, value);
		this.materialLoader.defaultPointMaterialData.size = value;
		this.materialLoader.assignDefaultPointMaterial();
	}

	public get postProcessingManager(): PostProcessingManager {
		return this._postProcessingManager;
	}

	public get postRenderingCallback():
		| ((
				renderer: THREE.WebGLRenderer,
				scene: THREE.Scene,
				camera: THREE.Camera,
		  ) => void)
		| undefined {
		return this._postRenderingCallback;
	}

	public set postRenderingCallback(
		value:
			| ((
					renderer: THREE.WebGLRenderer,
					scene: THREE.Scene,
					camera: THREE.Camera,
			  ) => void)
			| undefined,
	) {
		this._postRenderingCallback = value;
	}

	public get preRenderingCallback():
		| ((renderer: THREE.WebGLRenderer) => void)
		| undefined {
		return this._preRenderingCallback;
	}

	public set preRenderingCallback(
		value: ((renderer: THREE.WebGLRenderer) => void) | undefined,
	) {
		this._preRenderingCallback = value;
	}

	public get renderer(): THREE.WebGLRenderer {
		return this._renderer;
	}

	/** See `_lineReferenceCssHeight`: set only while an explicit-resolution screenshot is taken. */
	public get lineReferenceCssHeight(): number | undefined {
		return this._lineReferenceCssHeight;
	}

	public get renderingManager(): RenderingManager {
		return this._renderingManager;
	}

	public get scene(): THREE.Scene {
		return this._sceneTreeManager.scene;
	}

	public get sceneTracingManager(): SceneTracingManager {
		return this._sceneTracingManager;
	}

	/** The loading progress of this viewport (see `ILoadingProgress`). */
	public get loadingProgress(): ILoadingProgress {
		return this._loadingProgress.value;
	}

	/** The manager of the loading progress, for the work of the viewport. */
	public get loadingProgressManager(): LoadingProgressManager {
		return this._loadingProgress;
	}

	/** The scene state of this viewport (see `ISceneState`). */
	public get sceneState(): ISceneState {
		return this._sceneTreeManager.sceneState;
	}

	public get sceneTreeManager(): SceneTreeManager {
		return this._sceneTreeManager;
	}

	public get sessionSettingsId(): string | undefined {
		return this._settingsManager.sessionSettingsId;
	}

	public get sessionSettingsMode(): SESSION_SETTINGS_MODE {
		return this._settingsManager.sessionSettingsMode;
	}

	public get settingsEngine(): SettingsEngine | undefined {
		return this._settingsManager.settingsEngine;
	}

	/**
	 * Cut branches whose meshes are all drawn by batches or instance groups
	 * from the render-list walk of three.js (SS-10606). Default true; false
	 * walks every object, as before (tests compare both).
	 *
	 * @internal
	 */
	public get renderListCut(): boolean {
		return this._renderListCut;
	}

	public set renderListCut(value: boolean) {
		if (this._renderListCut === value) return;
		this._renderListCut = value;
		this._renderingManager.render();
	}

	/**
	 * Draw static batches as ranges of neighbouring visible members, with a
	 * draw list that is built only when membership or visibility changes
	 * (SS-10682). Default true; false restores the per-member list, with
	 * blended batches sorted and culled per member (tests compare both).
	 *
	 * @internal
	 */
	public get batchDrawRanges(): boolean {
		return this._materialBatchManager.drawRanges;
	}

	public set batchDrawRanges(value: boolean) {
		if (this._materialBatchManager.drawRanges === value) return;
		this._materialBatchManager.setDrawRanges(value);
		this._renderingManager.render();
	}

	/**
	 * Draw static lines as smooth screen-space lines (SS-10875). Default true;
	 * false draws them as GL lines, as before. Changing it dissolves the line
	 * batches and batches the lines again in the new mode.
	 */
	public get smoothLines(): boolean {
		return this._materialBatchManager.smoothLines;
	}

	public set smoothLines(value: boolean) {
		if (this._materialBatchManager.smoothLines === value) return;
		this._materialBatchManager.setSmoothLines(value);
		this._renderingManager.render();
	}

	/**
	 * Draw the instances of opaque GPU-instanced meshes nearest first
	 * (SS-10489). Default true; false keeps the slot order they have (A/B
	 * runs and tests).
	 *
	 * @internal
	 */
	public get instanceDepthOrder(): boolean {
		return this._instanceGroupManager.depthOrder;
	}

	public set instanceDepthOrder(value: boolean) {
		if (this._instanceGroupManager.depthOrder === value) return;
		this._instanceGroupManager.depthOrder = value;
		this._renderingManager.render();
	}

	public get shadows(): boolean {
		return this._shadows;
	}

	public set shadows(value: boolean) {
		this.noteSetting("shadows", this.shadows, value);
		this._shadows = value;
		this._renderingManager.applyShadowMapEnabled();
	}

	public get show(): boolean {
		return this._show;
	}

	public set show(value: boolean) {
		this._show = value;
	}

	public get showStatistics(): boolean {
		return this._showStatistics;
	}

	public set showStatistics(value: boolean) {
		this._showStatistics = value;
	}

	public get softShadows(): boolean {
		return this._softShadows;
	}

	public set softShadows(value: boolean) {
		this.noteSetting("shadows", this.softShadows, value);
		this._softShadows = value;
		// SS-10683: the PCSS kernel is part of the programs; the materials
		// follow the setting now, not at the next frame
		if (this._materialLoader?.applySoftShadows())
			this._renderingManager?.requestFullCompile();
	}

	/**
	 * How the shadow of a light is filtered (SS-10690). "hard" reads the
	 * shadow map once per pixel and has no soft shadows.
	 */
	public get shadowFilter(): "smooth" | "hard" {
		return this._shadowFilter;
	}

	public set shadowFilter(value: "smooth" | "hard") {
		this.noteSetting("shadows", this.shadowFilter, value);
		this._shadowFilter = value === "hard" ? "hard" : "smooth";
		// the lookup is part of the programs: the materials follow now
		if (this._materialLoader?.applySoftShadows())
			this._renderingManager?.requestFullCompile();
	}

	/**
	 * Whether the soft-shadow (PCSS) kernel is part of the programs and the
	 * fade runs: softShadows on and the shadow filter "smooth".
	 */
	public get pcssShadows(): boolean {
		return this._softShadows && this._shadowFilter !== "hard";
	}

	/**
	 * Whether soft shadows are drawn while the camera moves (SS-10553).
	 * false: hard shadows until the soft shadows fade in after the stop.
	 */
	public get softShadowsWhileMoving(): boolean {
		return this._softShadowsWhileMoving;
	}

	public set softShadowsWhileMoving(value: boolean) {
		this._softShadowsWhileMoving = value;
	}

	public get spinnerDivElement(): HTMLDivElement {
		return this._spinnerDivElement;
	}

	public get suspendSceneUpdates(): boolean {
		return this._sceneTreeManager.suspendSceneUpdates;
	}

	public set suspendSceneUpdates(value: boolean) {
		this._sceneTreeManager.suspendSceneUpdates = value;
	}

	public get textureEncoding(): TEXTURE_ENCODING {
		switch (this.materialLoader.textureEncoding) {
			case THREE.SRGBColorSpace:
				return TEXTURE_ENCODING.SRGB;
			case THREE.LinearSRGBColorSpace:
			default:
				return TEXTURE_ENCODING.LINEAR;
		}
	}

	public set textureEncoding(value: TEXTURE_ENCODING) {
		this.noteSetting("colorManagement", this.textureEncoding, value);
		switch (value) {
			case TEXTURE_ENCODING.SRGB:
				this.environmentMapLoader.textureEncoding =
					THREE.SRGBColorSpace;
				this.materialLoader.textureEncoding = THREE.SRGBColorSpace;
				break;
			case TEXTURE_ENCODING.LINEAR:
			default:
				this.environmentMapLoader.textureEncoding =
					THREE.LinearSRGBColorSpace;
				this.materialLoader.textureEncoding =
					THREE.LinearSRGBColorSpace;
		}
	}

	public get toneMapping(): TONE_MAPPING {
		return this._toneMapping;
	}

	public set toneMapping(value: TONE_MAPPING) {
		this.noteSetting("colorManagement", this.toneMapping, value);
		this._toneMapping = value;
		switch (value) {
			case TONE_MAPPING.LINEAR:
				this._renderer.toneMapping = THREE.LinearToneMapping;
				break;
			case TONE_MAPPING.REINHARD:
				this._renderer.toneMapping = THREE.ReinhardToneMapping;
				break;
			case TONE_MAPPING.CINEON:
				this._renderer.toneMapping = THREE.CineonToneMapping;
				break;
			case TONE_MAPPING.ACES_FILMIC:
				this._renderer.toneMapping = THREE.ACESFilmicToneMapping;
				break;
			case TONE_MAPPING.AGX:
				this._renderer.toneMapping = THREE.AgXToneMapping;
				break;
			case TONE_MAPPING.NEUTRAL:
				this._renderer.toneMapping = THREE.NeutralToneMapping;
				break;
			case TONE_MAPPING.NONE:
			default:
				this._renderer.toneMapping = THREE.NoToneMapping;
		}
		this.materialLoader.updateMaterials();
		this.postProcessingManager.changeEffectPass();
	}

	public get toneMappingExposure(): number {
		return this._renderer.toneMappingExposure;
	}

	public set toneMappingExposure(value: number) {
		this.noteSetting("colorManagement", this.toneMappingExposure, value);
		this._renderer.toneMappingExposure = value;
	}

	public get type(): RENDERER_TYPE {
		return this._type;
	}

	public set type(value: RENDERER_TYPE) {
		this.noteSetting("rendererType", this.type, value);
		this._type = value;
	}

	public get usingSwiftShader(): boolean {
		return this.renderingManager.usingSwiftShader;
	}

	public get viewportCreationDefinition(): ViewportCreationDefinition {
		return this._viewportCreationDefinition;
	}

	public get visibility(): VISIBILITY_MODE {
		return this._visibility;
	}

	public get visibilitySessionIds(): string[] | undefined {
		return this._visibilitySessionIds;
	}

	public get visualizeAttributes():
		| ((
				overview: ISDTFOverview,
				itemData?: ISDTFItemData,
		  ) => ISDTFAttributeVisualizationData)
		| undefined {
		return this._visualizeAttributes;
	}

	public set visualizeAttributes(
		value:
			| ((
					overview: ISDTFOverview,
					itemData?: ISDTFItemData,
			  ) => ISDTFAttributeVisualizationData)
			| undefined,
	) {
		this.noteSetting("rendererType", this.visualizeAttributes, value);
		this._visualizeAttributes = value;
	}

	public addFlag(flag: FLAG_TYPE, inputToken?: string): string {
		return this._flagManager.addFlag(flag, inputToken);
	}

	public async applySettings(
		sections: IViewportSettingsSections = {
			ar: true,
			scene: true,
			camera: true,
			light: true,
			environment: true,
			general: true,
			postprocessing: true,
		},
		settingsEngine?: SettingsEngine,
		updateViewport: boolean = true,
	): Promise<void> {
		return this._settingsManager.applySettings(
			sections,
			settingsEngine,
			updateViewport,
		);
	}

	/**
	 * Set the environment map filtering without reloading the current map of the viewport
	 * (the environment maps of single materials are reloaded).
	 * Used when the environment map is loaded right after, for example from settings.
	 * Use {@link environmentMapFiltering} to change it for the current map.
	 */
	public assignEnvironmentMapFiltering(value: ENVIRONMENT_MAP_FILTERING) {
		if (this._environmentMapFiltering === value) return;
		this._environmentMapFiltering = value;
		// environment maps of single materials are loaded with the filtering too
		this._materialLoader.reloadOwnedEnvironmentMaps();
		// the gem environment map is loaded with the filtering too
		this.reloadGemEnvironmentMap();
	}

	/**
	 * Loads the gem environment map again, if one is set, for example after the
	 * filtering or the resolution changed. A newer load drops one that is still running.
	 */
	private reloadGemEnvironmentMap() {
		if (this._gemEnvironmentMap === undefined) return;
		const gemMap = this._gemEnvironmentMap;
		this.loadGemEnvironmentMap(gemMap, (error) =>
			this._logger.error(
				`RenderingEngine.gemEnvironmentMap: Error while reloading environment map ${gemMap}: ${error}`,
			),
		);
	}

	public assignSettingsEngine(settingsEngine: SettingsEngine): void {
		this._settingsManager.assignSettingsEngine(settingsEngine);
	}

	public async close(): Promise<void> {
		this._closed = true;
		this._loadingProgress.close();
		if (this._loadingOverlayToken)
			this._eventEngine.removeListener(this._loadingOverlayToken);
		this._pulseEffectManager.dispose();
		this._sceneTracingManager.dispose();
		this._instanceGroupManager.clear();
		this._materialBatchManager.clear();
		this._sceneTreeManager.dispose();
		this._lightEngine.close();
		this._cameraEngine.close();
		this._renderingManager.dispose();
		this._environmentMapLoader.dispose();
		this._renderer.clear(true, true, true);
		this._renderer.dispose();
		this._domEventEngine.removeAllDomEventListener();
		this._domEventEngine.dispose();
		this._canvas.canvasElement.parentElement?.removeChild(
			this._logoDivElement,
		);
		this._canvas.canvasElement.parentElement?.removeChild(
			this._spinnerDivElement,
		);
		this._canvas.canvasElement.parentNode?.removeChild(
			this._htmlElementAnchorLoader.parentDiv,
		);
		this._canvas.reset();
	}

	public continueRendering(): void {
		this._pause = false;
	}

	public convert3Dto2D(p: vec3): IConvert3Dto2DResult {
		return this.sceneTracingManager.convert3Dto2D(p);
	}

	public createSDTFOverview(node: ITreeNode): ISDTFOverview {
		return createSDTFOverview(node);
	}

	public createThreeJsColor(color: Color): THREE.Color {
		const input = this._converter.toThreeJsColorInput(color);
		const sdColor = new SDColor(input, color);
		sdColor.colorCorrection(this.automaticColorAdjustment);
		const valueKey = `${sdColor.originalColorSpace}:${input}`;
		if (!this._colorByValue.has(valueKey))
			this._colorByValue.set(valueKey, sdColor);
		this._colorCache.push(new WeakRef(sdColor));
		if (this._colorCache.length >= this._colorCachePruneAt) {
			this._colorCache = this._colorCache.filter(
				(ref) => ref.deref() !== undefined,
			);
			this._colorCachePruneAt = Math.max(
				256,
				this._colorCache.length * 2,
			);
		}
		return sdColor;
	}

	public displayErrorMessage(message: string) {
		for (let i = 0; i < this.logoDivElement.children.length; i++)
			(<HTMLElement>this.logoDivElement.children[i]).style.visibility =
				"hidden";

		const d = <HTMLDivElement>document.createElement("div");
		d.classList.add("sdv-error-message-container");
		this.logoDivElement.appendChild(d);

		const p = <HTMLParagraphElement>document.createElement("p");
		p.textContent = message;
		p.classList.add("sdv-error-message");
		p.style.color = this.logoDivElement.style.backgroundColor;
		d.appendChild(p);
	}

	public evaluateFlagState(): void {
		this._flagManager.evaluateFlagState();
	}

	public getEnvironmentMapImageUrl() {
		return this._environmentMapLoader.getEnvironmentMapImageUrl(
			this.environmentMap,
		);
	}

	public getScreenshot(type?: string, encoderOptions?: number): string {
		return this._renderingManager.getScreenshot(type, encoderOptions);
	}

	public getSettledScreenshot(
		type?: string,
		encoderOptions?: number,
	): Promise<string> {
		return this._renderingManager.getSettledScreenshot(
			type,
			encoderOptions,
		);
	}

	public async getScreenshotAdvanced(
		type?: string,
		encoderOptions?: number,
		resolution?: {width: number; height: number},
		camera?: OrthographicCameraProperties | PerspectiveCameraProperties,
		includeHtml: boolean = true,
	): Promise<string> {
		const busyModeFlag = this.addFlag(FLAG_TYPE.BUSY_MODE);
		// if a resolution is provided, we temporarily disable the rendering of the viewer
		// so that we can take a screenshot with the correct resolution
		let originalAutomaticResizing = this.automaticResizing;
		let originalMaximumRenderingSize = JSON.stringify(
			this.maximumRenderingSize,
		);
		let originalBeautyRenderDelay = this.beautyRenderDelay;
		const originalPixelRatioOverride =
			this._renderingManager.pixelRatioOverride;

		this.beautyRenderDelay = 0; // avoid waiting for beauty render

		// if the resolution or camera is different, don't show the current viewport, but
		// create a screenshot and show that instead
		const current = this._renderingManager.getScreenshot();
		const img = new Image();
		img.src = current;
		img.dataset.sdvScreenshotOverlay = "true";
		img.style.position = "absolute";
		img.style.top = "0%";
		img.style.left = "0%";
		img.style.width = "100%";
		img.style.height = "100%";
		this.canvas.parentElement!.appendChild(img);
		this.canvas.style.visibility = "hidden";

		// change the resolution if requested
		if (resolution) {
			this.automaticResizing = false;
			this._lineReferenceCssHeight = this.renderer.getSize(
				new THREE.Vector2(),
			).y;
			// An explicitly requested screenshot resolution describes output
			// pixels, not CSS pixels. Ignore the device pixel ratio temporarily.
			this._renderingManager.pixelRatioOverride = 1;
			this._maximumRenderingSizeBeforeScreenshot = JSON.parse(
				originalMaximumRenderingSize,
			);
			this.maximumRenderingSize = {
				width: resolution.width,
				height: resolution.height,
			};
			this.resize(resolution.width, resolution.height);
		}

		// if the camera is changed, we need to restore it afterwards
		let originalCameraId: string | undefined;
		// if the camera properties are changed, we need to restore them afterwards
		let originalCameraProperties:
			| {
					camera: ICamera;
					properties: {
						[f: string]: any;
					};
			  }
			| undefined = undefined;
		// new camera
		let newCamera: ICamera | undefined;

		// Camera API properties backed by controls are forwarded for temporary
		// screenshot cameras. Position and target exist on both objects and must
		// remain camera properties because their setters also update the controls.
		const isControlsProperty = (target: ICamera, key: string) =>
			key in target.controls && !(key in target);
		const getCameraProperty = (target: ICamera, key: string) =>
			isControlsProperty(target, key)
				? (target.controls as any)[key]
				: (target as any)[key];
		const setCameraProperty = (
			target: ICamera,
			key: string,
			value: any,
		) => {
			if (isControlsProperty(target, key))
				(target.controls as any)[key] = value;
			else (target as any)[key] = value;
		};

		// change the camera if requested
		if (camera) {
			if (camera.name) {
				// the provided name can either be the name or the id of a camera
				const specifiedCamera =
					this._cameraEngine.cameras[camera.name] ||
					Object.values(this._cameraEngine.cameras).find(
						(c) => c.name === camera.name,
					);

				if (
					this._cameraEngine.camera?.name === camera.name ||
					this._cameraEngine.camera?.id === camera.name
				) {
					// nothing to do, already assigned
				} else if (specifiedCamera) {
					originalCameraId = this._cameraEngine.camera?.id;
					this._cameraEngine.assignCamera(specifiedCamera.id);
				}

				originalCameraProperties = {
					camera: this._cameraEngine.camera!,
					properties: {},
				};
				Object.keys(camera).forEach((key) => {
					if (key !== "name" && key !== "type") {
						originalCameraProperties!.properties[key] =
							getCameraProperty(this._cameraEngine.camera!, key);
						setCameraProperty(
							this._cameraEngine.camera!,
							key,
							(camera as Record<string, any>)[key],
						);
					}
				});
			} else if (camera.type) {
				// create a new camera
				newCamera = this._cameraEngine.createCamera(camera.type);
				originalCameraId = this._cameraEngine.camera?.id;
				this._cameraEngine.assignCamera(newCamera.id);

				// assign the properties
				Object.keys(camera).forEach((key) => {
					if (key !== "type") {
						setCameraProperty(
							newCamera!,
							key,
							(camera as Record<string, any>)[key],
						);
					}
				});
			}
		}

		// Fit before capture when the shot camera has initialAutoAdjust, or when
		// the screenshot camera explicitly sets it. false skips the fit. Duration
		// 0 matches the first-load zoom. The pose is restored so the live camera
		// does not stay fitted.
		const shotCamera = this._cameraEngine.camera;
		const initialAutoAdjust =
			camera !== undefined && "initialAutoAdjust" in camera
				? camera.initialAutoAdjust
				: shotCamera?.initialAutoAdjust;
		let screenshotCameraPose:
			| {
					camera: ICamera & {aspect?: number};
					position: vec3;
					target: vec3;
					sceneRotation: vec2;
					aspect?: number;
					controlsEnabled: boolean;
					resumeAnimation: () => void;
			  }
			| undefined;
		if (initialAutoAdjust && shotCamera) {
			// Pause an active transition while the temporary screenshot pose is
			// in use without consuming queued camera input.
			const resumeAnimation = shotCamera.controls.pauseAnimation();
			const shotCameraWithAspect = shotCamera as ICamera & {
				aspect?: number;
			};
			screenshotCameraPose = {
				camera: shotCameraWithAspect,
				position: vec3.clone(shotCamera.position),
				target: vec3.clone(shotCamera.target),
				sceneRotation: vec2.clone(shotCamera.sceneRotation),
				aspect: shotCameraWithAspect.aspect,
				controlsEnabled: shotCamera.controls.enabled,
				resumeAnimation,
			};
			shotCamera.controls.enabled = false;
			// Use the screenshot aspect for the fit, then restore it afterwards.
			const size = resolution || {
				width: this.canvas.parentElement!.clientWidth,
				height: this.canvas.parentElement!.clientHeight,
			};
			if ("aspect" in shotCamera && size.width > 0 && size.height > 0)
				shotCameraWithAspect.aspect = size.width / size.height;
			const fittedPose = shotCamera.calculateZoomTo();
			shotCamera.position = fittedPose.position;
			shotCamera.target = fittedPose.target;
		}

		this.renderingManager.render();
		await new Promise<void>((resolve) => {
			const token = this._eventEngine.addListener(
				EVENTTYPE_RENDERING.BEAUTY_RENDERING_FINISHED,
				() => {
					resolve();
					this._eventEngine.removeListener(token);
				},
			);
		});
		// Anchors are shown on the frame after the mesh beauty render.
		if (includeHtml)
			await new Promise<void>((resolve) => {
				requestAnimationFrame(() => resolve());
			});
		const screenshot = includeHtml
			? await this._renderingManager.getScreenshotWithHtml(
					type,
					encoderOptions,
					this._renderingManager.getScreenshot("image/png", 1),
				)
			: this._renderingManager.getScreenshot(type, encoderOptions);
		// sometimes the screenshot is not ready immediately (even though it should be)
		await new Promise((resolve) => setTimeout(resolve, 0));

		if (resolution) {
			// restore original settings
			this._renderingManager.pixelRatioOverride =
				originalPixelRatioOverride;
			this.automaticResizing = originalAutomaticResizing;
			this.maximumRenderingSize = JSON.parse(
				originalMaximumRenderingSize,
			);
			this._maximumRenderingSizeBeforeScreenshot = undefined;
			this._lineReferenceCssHeight = undefined;
		}

		if (screenshotCameraPose) {
			if ("aspect" in screenshotCameraPose.camera)
				screenshotCameraPose.camera.aspect =
					screenshotCameraPose.aspect;
			screenshotCameraPose.camera.position =
				screenshotCameraPose.position;
			screenshotCameraPose.camera.target = screenshotCameraPose.target;
			screenshotCameraPose.camera.sceneRotation =
				screenshotCameraPose.sceneRotation;
			screenshotCameraPose.camera.controls.enabled =
				screenshotCameraPose.controlsEnabled;
			screenshotCameraPose.resumeAnimation();
		}

		if (camera) {
			// Restore the camera used for the screenshot before switching back.
			if (originalCameraProperties) {
				Object.keys(originalCameraProperties.properties).forEach(
					(key) => {
						setCameraProperty(
							originalCameraProperties!.camera,
							key,
							originalCameraProperties!.properties[key],
						);
					},
				);
			}

			if (originalCameraId) {
				this._cameraEngine.assignCamera(originalCameraId);
			}

			if (newCamera) {
				this._cameraEngine.removeCamera(newCamera.id);
			}
		}

		// clean up
		this.renderingManager.render();
		this.beautyRenderDelay = originalBeautyRenderDelay;
		this.canvas.style.visibility = "visible";
		this.canvas.parentElement!.removeChild(img);

		this.removeFlag(busyModeFlag);
		return screenshot;
	}

	public isMobileDeviceWithoutBrowserARSupport(): boolean {
		return this._arManager.isMobileDeviceWithoutBrowserARSupport();
	}

	public pauseRendering(): void {
		this._pause = true;
	}

	public pointerEventToRay(event: PointerEvent): {
		origin: vec3;
		direction: vec3;
	} {
		return this._sceneTracingManager.pointerEventToRay(event);
	}

	public raytraceScene(
		origin: vec3,
		direction: vec3,
		filterCriteria?: IIntersectionFilter[],
	): {
		distance: number;
		node: ITreeNode;
		data?: IGeometryData;
		normal?: vec3;
	}[] {
		return this._sceneTracingManager.raytraceScene(
			origin,
			direction,
			filterCriteria,
		);
	}

	public removeFlag(token: string): boolean {
		return this._flagManager.removeFlag(token);
	}

	public reset() {
		this._stateEngine.viewportEngines[this.id]?.settingsAssigned.reset();
		this._stateEngine.viewportEngines[this.id]?.boundingBoxCreated.reset();
		this._stateEngine.viewportEngines[
			this.id
		]?.environmentMapLoaded.reset();

		this._stateEngine.viewportEngines[this.id]?.boundingBoxCreated.then(
			() => {
				this._environmentGeometryManager.changeSceneExtents(
					this._sceneTreeManager.boundingBox,
				);
			},
		);
	}

	/**
	 * Update the progress and the status line of the logo overlay.
	 */
	public updateLoadingProgress(value: LoadingProgressUpdate): void {
		this._renderingManager.updateLoadingProgress(value);
	}

	public resize(width: number, height: number): void {
		this._renderingManager.resize(width, height);
		this._renderingManager.render();
	}

	public saveSettings(settingsEngine?: SettingsEngine) {
		this._settingsManager.saveSettings(settingsEngine);
	}

	public start() {
		this._renderingManager.start();

		this._stateEngine.viewportEngines[this.id]?.boundingBoxCreated.then(
			() => {
				this._environmentGeometryManager.changeSceneExtents(
					this._sceneTreeManager.boundingBox,
				);
			},
		);
	}

	/**
	 * Applies the current changes of the scene tree now, as the next frame
	 * would.
	 *
	 * @param id who asked for the update (unused)
	 * @param unknownWithoutPass when no scene update runs, mark everything as
	 * changed in the scene state (channel `unknown`): an edit the viewport
	 * cannot see may have been made. `false` for the update a setting runs
	 * after it recorded its own channel.
	 */
	public update(id: string, unknownWithoutPass: boolean = true): void {
		if (this.closed) return;
		if (this.sceneTreeManager.suspendSceneUpdates === true) return;
		this._sceneTreeManager.updateSceneTree(this._tree.root);
		const sceneChanges =
			this._sceneTreeManager.takeSceneChanges(unknownWithoutPass);
		// SS-10566: the shadow map is drawn again when a recorded change can
		// move a shadow (RenderingManager.checkShadowMapRevisions)
		this._animationEngine.updateAnimationData(sceneChanges);
		this._renderingManager.render();
		this._eventEngine.emitEvent(EVENTTYPE_VIEWPORT.VIEWPORT_UPDATED, {
			viewportId: this.id,
			sceneChanges,
		} as IViewportUpdatedEvent);
	}

	/**
	 * Internal, used for the first load: as `update`, but the first scene pass
	 * of a viewport that is hidden and was never visible converts the tree in
	 * slices and yields to the browser between them. `viewport.update()` stays
	 * synchronous. Any other update runs `update` at once.
	 *
	 * @param id who asked for the update (unused)
	 * @param onProgress called after each slice with the nodes done and the
	 * number of nodes
	 */
	public updateInSlices(
		id: string,
		onProgress?: (done: number, total: number) => void,
	): Promise<void> {
		// Settles (never rejects) once this call took and sent its changes; a
		// call that a newer pass overtook waits for it. Created first, so it
		// exists before any `onProgress` runs.
		let settle!: () => void;
		const settled = new Promise<void>((resolve) => (settle = resolve));
		const call = this.runUpdateInSlices(id, settled, onProgress);
		call.then(settle, settle);
		return call;
	}

	private async runUpdateInSlices(
		id: string,
		settled: Promise<void>,
		onProgress?: (done: number, total: number) => void,
	): Promise<void> {
		if (
			this.closed ||
			this.show === true ||
			this._sceneTreeManager.suspendSceneUpdates === true ||
			this._renderingManager.hasBeenVisible
		) {
			this.update(id);
			return;
		}
		let sliced = false;
		const finished = await this._sceneTreeManager.updateSceneTreeInSlices(
			this._tree.root,
			(done, total) => {
				// the conversion phase of the loading progress (SS-10802),
				// only for a pass that yields: a pass of one slice (an empty
				// scene before the outputs) is no work to show and would
				// count the whole phase as done
				if (done < total) sliced = true;
				if (sliced)
					this._loadingProgress.set(
						LOADING_PHASE.CONVERSION,
						done,
						total,
					);
				onProgress?.(done, total);
			},
			settled,
		);
		if (this.closed) return;
		// Another entry finished the pass: a synchronous `update()` sent its
		// event, or a newer sliced pass started (another session's call),
		// whose own call takes the changes.
		if (!finished && this._sceneTreeManager.slicedPassPending) {
			// This call must not resolve before the newer pass has sent its
			// event and the animation data exists.
			await this._sceneTreeManager.pendingPassSettled;
			return;
		}
		if (!finished && !this._sceneTreeManager.changesPending) return;
		// A finished pass records `unknown` like `update()`; nothing taken
		// otherwise when no scene update is left.
		const sceneChanges = this._sceneTreeManager.takeSceneChanges(finished);
		this._animationEngine.updateAnimationData(sceneChanges);
		this._renderingManager.render();
		this._eventEngine.emitEvent(EVENTTYPE_VIEWPORT.VIEWPORT_UPDATED, {
			viewportId: this.id,
			sceneChanges,
		} as IViewportUpdatedEvent);
	}

	/**
	 * Records a change of a setting group in the revisions of the scene
	 * state when the new value differs from the current one. The same
	 * object or array set again counts as a change: it may have been edited
	 * in place.
	 */
	private noteSetting(
		channel: SceneChangeChannel,
		current: unknown,
		value: unknown,
	): void {
		if (sameSettingValue(current, value)) return;
		this._sceneTreeManager?.recordChannel(channel);
	}

	public updateEnvironmentGeometry(): void {
		this._environmentGeometryManager.updateEnvironmentGeometryPosition();
	}

	public viewInAR(
		file: string,
		options?: {
			arScale?: "auto" | "fixed";
			arPlacement?: "floor" | "wall";
			xrEnvironment?: boolean;
		},
	): Promise<void> {
		return this._arManager.viewInAR(file, options);
	}

	public viewableInAR(): boolean {
		return this._arManager.viewableInAR();
	}
}

/**
 * Whether a setting keeps its value: the same primitive, or two different
 * arrays (or typed arrays) with the same elements.
 */
const sameSettingValue = (a: unknown, b: unknown): boolean => {
	if (a === b) return typeof a !== "object" || a === null;
	const arrayLike = (v: unknown): v is ArrayLike<unknown> =>
		Array.isArray(v) || ArrayBuffer.isView(v);
	if (!arrayLike(a) || !arrayLike(b) || a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
};

/** A non-negative whole number of frames; anything else is 0. */
const toFrameCount = (value: number): number =>
	Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
