import {ISettings} from "@shapediver/viewer.settings";
import {ISettingsV7_2, NEW_LOOK_V7_2, toSettings} from "./SettingsV7_2";

export const MedicalDefaults: () => ISettings = () => {
	const s: ISettingsV7_2 = {
		build_date: "",
		build_version: "",
		configuration: {},
		settings_version: "7.2",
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
			clearColor: "#ffffff",
			map: "hospital",
			mapAsBackground: false,
			mapResolution: "1024",
			rotation: {x: 0, y: 0, z: 0, w: 1},
			intensity: 1,
			blurriness: 0,
			...NEW_LOOK_V7_2.environment,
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
			contactShadowDarkness: 2.5,
			contactShadowVisibility: false,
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
			antiAliasingTechniqueMobile: "fxaa",
			enablePostProcessingOnMobile: true,
			ssaaSampleLevel: 2,
			// no tone mapping: an HDR buffer would be clipped at the output anyway
			hdr: false,
			antiAliasingOnAccumulation: true,
			temporalAntiAliasing: false,
			temporalAntiAliasingMobile: false,
			effects: [
				{
					properties: {
						resolutionScale: 1,
						spp: 16,
						distance: 0.5,
						distanceIntensity: 1,
						intensity: 2.5,
						color: "#000000",

						iterations: 1,
						radius: 12,
						rings: 11,
						lumaPhi: 10,
						depthPhi: 2,
						normalPhi: 3.25,
						samples: 16,
						excludeGems: true,
					},
					type: "ssao",
				},
			],
		},
		rendering: {
			...NEW_LOOK_V7_2.rendering,
			automaticColorAdjustment: true,
			beautyRenderDelay: 50,
			beautyRenderBlendingDuration: 1500,
			lights: true,
			outputEncoding: "srgb",
			physicallyCorrectLights: true,
			shadows: true,
			softShadows: true,
			textureEncoding: "srgb",
			toneMapping: "none",
			toneMappingExposure: 1,
			// no frame accumulation; moving frames at full size, with ambient occlusion and soft shadows
			accumulationFrames: 0,
			accumulationFramesMobile: 0,
			accumulationMode: "display",
			ambientOcclusionWhileMoving: true,
			softShadowsWhileMoving: true,
			shadowFilter: "smooth",
			renderScaleWhileMoving: 1,
			renderScaleFilter: "bilinear",
			renderScaleWhileMovingMin: 1,
			settleReflectionsOverFrames: false,
			smoothLines: true,
		},
		session: {},
		material: {
			defaultMaterialColor: "#199b9bff",
			...NEW_LOOK_V7_2.material,
		},
	};

	return toSettings(s);
};
