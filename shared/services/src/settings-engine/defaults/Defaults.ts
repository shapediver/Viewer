import {ISettings} from "@shapediver/viewer.settings";
import {NEW_LOOK_V8_0} from "./NewLookV8_0";

export const Defaults: () => ISettings = () => {
	const s: ISettings = {
		build_date: "",
		build_version: "",
		configuration: {},
		settings_version: "8.0",
		ar: {
			enable: true,
			autoScaling: true,
		},
		camera: {
			cameraId: "",
			cameras: {},
			loadDefaultCameras: true,
		},
		environment: {
			clearAlpha: 1.0,
			clearColor: "#e2e2e2",
			map: "default_studio",
			mapAsBackground: false,
			mapResolution: "1024",
			rotation: {x: 0, y: 0, z: 0, w: 1},
			intensity: 1,
			blurriness: 0,
			...NEW_LOOK_V8_0.environment,
			// SS-10910: the environment lighting of the jewelry preset
			// (SS-10626, SS-10627)
			mapAnalyticDfg: true,
			mapFiltering: "gaussian",
			mapSquaredRoughnessBend: true,
		},
		environmentGeometry: {
			gridColor: "#44444426",
			gridVisibility: false,
			groundPlaneColor: "#636363ff",
			groundPlaneVisibility: false,
			groundPlaneShadowColor: "#d3d3d3ff",
			groundPlaneShadowVisibility: false,
			contactShadowBlur: 1.5,
			contactShadowHeight: 0.25,
			contactShadowDarkness: 1.5,
			contactShadowVisibility: true,
			contactShadowOpacity: 1,
		},
		general: {
			transformation: {
				scale: {x: 1, y: 1, z: 1},
				translation: {x: 0, y: 0, z: 0},
				rotation: {x: 0, y: 0, z: 0},
			},
			blurWhenBusy: true,
			pointSize: 1.0,
			showMessages: true,
		},
		light: {
			lightSceneId: "",
			lightScenes: {},
		},
		postprocessing: {
			antiAliasingTechnique: "smaa",
			// SS-10910: as in the jewelry preset, FXAA blurs and shimmers on fine detail
			antiAliasingTechniqueMobile: "smaa",
			enablePostProcessingOnMobile: true,
			ssaaSampleLevel: 2,
			hdr: true,
			// SS-10910: as in the jewelry preset (SS-10701, SS-10744)
			antiAliasingOnAccumulation: false,
			temporalAntiAliasing: true,
			temporalAntiAliasingMobile: false,
			effects: [
				{
					properties: {
						resolutionScale: 0.5,
						spp: 16,
						distance: 1,
						distanceIntensity: 1,
						intensity: 3.5,
						color: "#000000",

						iterations: 1,
						radius: 12,
						rings: 11,
						lumaPhi: 10,
						depthPhi: 2,
						normalPhi: 3.25,
						samples: 16,
						excludeGems: true,
						// SS-10910: the AO mode of the jewelry preset (SS-10653),
						// with the default's hemisphere algorithm
						mode: "shading",
						specularOcclusion: "physical",
					},
					type: "ssao",
				},
			],
		},
		rendering: {
			...NEW_LOOK_V8_0.rendering,
			automaticColorAdjustment: true,
			beautyRenderDelay: 50,
			beautyRenderBlendingDuration: 1500,
			lights: true,
			outputEncoding: "srgb",
			physicallyCorrectLights: true,
			shadows: true,
			softShadows: true,
			textureEncoding: "srgb",
			toneMapping: "aces_filmic",
			toneMappingExposure: 1,
			// SS-10910: the frame averaging of the jewelry preset (SS-10508, SS-10607)
			accumulationFrames: 32,
			accumulationFramesMobile: 8,
			accumulationMode: "hdr",
			ambientOcclusionWhileMoving: true,
			softShadowsWhileMoving: true,
			shadowFilter: "smooth",
			// SS-10910: moving frames start at 0.85 of the size and drop to 0.7
			// while they are slow; enlarged bicubic
			renderScaleWhileMoving: 0.85,
			renderScaleFilter: "bicubic",
			renderScaleWhileMovingMin: 0.7,
			settleReflectionsOverFrames: true,
		},
		session: {},
		material: {
			defaultMaterialColor: "#199b9bff",
			...NEW_LOOK_V8_0.material,
		},
	};

	return s;
};
