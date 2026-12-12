import {ISettings} from "@shapediver/viewer.settings";
import {ISettingsV7_2, NEW_LOOK_V7_2, toSettings} from "./SettingsV7_2";

export const FurnitureDefaults: () => ISettings = () => {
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
			map: "furniture_studio",
			mapAsBackground: true,
			mapResolution: "1024",
			rotation: {x: 0, y: 0, z: 0, w: 1},
			intensity: 1,
			blurriness: 0.4,
			...NEW_LOOK_V7_2.environment,
		},
		environmentGeometry: {
			gridColor: "#44444426",
			gridVisibility: false,
			groundPlaneColor: "#101012ff",
			groundPlaneVisibility: false,
			groundPlaneShadowColor: "#3f3f3fff",
			groundPlaneShadowVisibility: true,
			contactShadowBlur: 2.5,
			contactShadowHeight: 0.25,
			contactShadowDarkness: 1,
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
			lightSceneId: "standard",
			lightScenes: {
				standard: {
					name: "standard",
					lights: {
						directional0: {
							name: "directional0",
							type: "directional",
							properties: {
								color: "#fff4e1ff",
								intensity: 0.75,
								direction: {
									x: 0.5774000287055969,
									y: -0.5774000287055969,
									z: 0.5774000287055969,
								},
								castShadow: true,
								shadowMapResolution: 1024,
								shadowMapBias: -0.003,
							},
							order: 0,
						},
						directional1: {
							name: "directional1",
							type: "directional",
							properties: {
								color: "#fff4e1ff",
								intensity: 2.75,
								direction: {
									x: -0.35,
									y: -0.35,
									z: 0.75,
								},
								castShadow: true,
								shadowMapResolution: 1024,
								shadowMapBias: -0.003,
							},
							order: 0,
						},
						directional_front: {
							name: "directional_front",
							type: "directional",
							properties: {
								color: "#dbf5ff",
								intensity: 0.25,
								direction: {
									x: 0,
									y: -1,
									z: 0.75,
								},
								castShadow: true,
								shadowMapResolution: 1024,
								shadowMapBias: -0.003,
							},
						},
					},
				},
			},
		},
		postprocessing: {
			antiAliasingTechnique: "smaa",
			antiAliasingTechniqueMobile: "fxaa",
			enablePostProcessingOnMobile: true,
			ssaaSampleLevel: 2,
			hdr: true,
			antiAliasingOnAccumulation: true,
			temporalAntiAliasing: false,
			temporalAntiAliasingMobile: false,
			effects: [
				{
					properties: {
						resolutionScale: 1,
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
			toneMapping: "aces_filmic",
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
