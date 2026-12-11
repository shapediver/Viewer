import {type IRenderingEngine} from "@shapediver/viewer.rendering-engine.rendering-engine";
import {SDTFItemData} from "@shapediver/viewer.shared.node-tree";
import {
	type Color,
	ENVIRONMENT_MAP_FILTERING,
	ENVIRONMENT_MAP_ORIENTATION,
	ENVIRONMENT_MAP_PBR_MODE,
	type ISDTFAttributeVisualizationData,
	type ISDTFOverview,
	MATERIAL_TYPE,
	TEXTURE_ENCODING,
	TONE_MAPPING,
} from "@shapediver/viewer.shared.types";
import {quat} from "gl-matrix";
import * as THREE from "three";

export interface IRenderingEngineThreeJS extends IRenderingEngine {
	// #region Properties (33)

	accumulationFrames: number;
	accumulationFramesMobile: number;
	accumulationMode: "display" | "hdr";
	ambientOcclusionWhileMoving: boolean;
	renderScaleWhileMoving: number;
	smoothLines: boolean;
	renderScaleFilter: "bilinear" | "bicubic" | "sharp";
	renderScaleWhileMovingMin: number;
	settleReflectionsOverFrames: boolean;
	automaticColorAdjustment: boolean;
	beautyRenderBlendingDuration: number;
	beautyRenderDelay: number;
	clearAlpha: number;
	clearColor: Color;
	defaultMaterialColor: Color;
	environmentMap: string | string[];
	environmentMapAnalyticDfg: boolean;
	environmentMapAsBackground: boolean;
	environmentMapBlurriness: number;
	environmentMapFiltering: ENVIRONMENT_MAP_FILTERING;
	environmentMapForUnlitMaterials: boolean;
	environmentMapIntensity: number;
	environmentMapOrientation: ENVIRONMENT_MAP_ORIENTATION;
	environmentMapPbrMode: ENVIRONMENT_MAP_PBR_MODE;
	environmentMapResolution: string;
	environmentMapSquaredRoughnessBend: boolean;
	environmentMapRotation: quat;
	readonly effectiveEnvironmentMapRotation: quat;
	gemNormalMapResolution: number;
	gemEnvironmentMapIntensity: number;
	gemEnvironmentMap: string | string[] | undefined;
	gemEnvironmentMapRotation: quat;
	readonly effectiveGemEnvironmentMapRotation: quat;
	gemClampColor: boolean;
	gemTracing: "sphere" | "facets";
	gridColor: Color;
	gridVisibility: boolean;
	groundPlaneColor: Color;
	groundPlaneShadowColor: Color;
	groundPlaneShadowVisibility: boolean;
	groundPlaneVisibility: boolean;
	lightSceneId: string;
	lights: boolean;
	loadDefaultCameras: boolean;
	materialOverrideType: MATERIAL_TYPE | undefined;
	maximumRenderingSize: {
		width: number;
		height: number;
	};

	outputEncoding: TEXTURE_ENCODING;
	physicalGemDispersion: boolean;
	physicalGemFresnel: boolean;
	gemExitRefraction: "legacy" | "physical";
	gemEnvironmentMapLookup: "metal" | "mirrored";
	gemExitPointSearch: "legacy" | "reference" | "exact";
	gemDispersionMode: "path" | "exit";
	gemInternalLight: "legacy" | "lossy";
	gemLighting: "all" | "firstSurface" | "environment";
	gemSceneRefraction: boolean;
	physicallyCorrectLights: boolean;
	postRenderCallback?: (
		renderer: THREE.WebGLRenderer,
		scene: THREE.Scene,
		camera: THREE.Camera,
	) => void;
	preRenderCallback?: (renderer: THREE.WebGLRenderer) => void;
	shadows: boolean;
	softShadows: boolean;
	softShadowsWhileMoving: boolean;
	shadowFilter: "smooth" | "hard";
	readonly pcssShadows: boolean;
	textureEncoding: TEXTURE_ENCODING;
	toneMapping: TONE_MAPPING;
	toneMappingExposure: number;
	visualizeAttributes:
		| ((
				overview: ISDTFOverview,
				itemData?: SDTFItemData,
		  ) => ISDTFAttributeVisualizationData)
		| undefined;

	// #endregion Properties (33)

	// #region Public Methods (1)

	updateEnvironmentGeometry(): void;

	// #endregion Public Methods (1)
}
