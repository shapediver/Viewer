import {CameraEngine} from "@shapediver/viewer.rendering-engine.camera-engine";
import {LightEngine} from "@shapediver/viewer.rendering-engine.light-engine";
import {type IManager} from "@shapediver/viewer.rendering-engine.rendering-engine";
import {
	Converter,
	EventEngine,
	EVENTTYPE_VIEWPORT,
	SESSION_SETTINGS_MODE,
	SettingsEngine,
	StateEngine,
	SystemInfo,
} from "@shapediver/viewer.shared.services";
import {
	ENVIRONMENT_MAP_FILTERING,
	ENVIRONMENT_MAP_ORIENTATION,
	ENVIRONMENT_MAP_PBR_MODE,
	type IViewportEvent,
	type IViewportSettingsSections,
	MATERIAL_TYPE,
	TEXTURE_ENCODING,
	TONE_MAPPING,
} from "@shapediver/viewer.shared.types";

import {quat} from "gl-matrix";

import {RenderingEngine} from "..";
import {PostProcessingManager} from "./PostProcessingManager";

type IRenderingSize = {width: number; height: number};

/**
 * The largest drawing buffer of a viewport that no settings changed, in physical pixels.
 * Settings never set it (settings 7.1 has no size); applying settings uses the 3.23 size (SS-10903).
 */
export const DEFAULT_MAXIMUM_RENDERING_SIZE: {
	readonly desktop: Readonly<IRenderingSize>;
	readonly mobile: Readonly<IRenderingSize>;
} = {
	desktop: {width: 2560, height: 1440},
	mobile: {width: 1920, height: 1080},
};

/**
 * The largest drawing buffer of settings that have no maximum rendering size
 * (settings 7.1 don't carry it): the old engine default on desktop. Mobile is
 * larger than the old 1280×720 (SS-10918): that capped CSS pixels, so phones
 * drew up to about 1000×2160 physical pixels.
 */
export const LEGACY_MAXIMUM_RENDERING_SIZE: {
	readonly desktop: Readonly<IRenderingSize>;
	readonly mobile: Readonly<IRenderingSize>;
} = {
	desktop: {width: 1920, height: 1080},
	mobile: {width: 1920, height: 1080},
};

export class SettingsManager implements IManager {
	private readonly _converter = Converter.instance;
	private readonly _systemInfo = SystemInfo.instance;
	private readonly _eventEngine = EventEngine.instance;
	private readonly _stateEngine = StateEngine.instance;
	private readonly _renderingEngine: RenderingEngine;

	private _sessionSettingsId?: string;
	private _sessionSettingsMode: SESSION_SETTINGS_MODE;
	private _settingsEngine?: SettingsEngine;

	constructor(
		renderingEngine: RenderingEngine,
		props: {
			sessionSettingsMode: SESSION_SETTINGS_MODE;
			sessionSettingsId?: string;
		},
	) {
		this._renderingEngine = renderingEngine;
		this._sessionSettingsMode = props.sessionSettingsMode;
		this._sessionSettingsId = props.sessionSettingsId;
	}

	public get sessionSettingsId(): string | undefined {
		return this._sessionSettingsId;
	}

	public set sessionSettingsId(value: string | undefined) {
		this._sessionSettingsId = value;
	}

	public get sessionSettingsMode(): SESSION_SETTINGS_MODE {
		return this._sessionSettingsMode;
	}

	public set sessionSettingsMode(value: SESSION_SETTINGS_MODE) {
		this._sessionSettingsMode = value;
	}

	public get settingsEngine(): SettingsEngine | undefined {
		return this._settingsEngine;
	}

	public set settingsEngine(value: SettingsEngine | undefined) {
		this._settingsEngine = value;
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
		settingsEngine = settingsEngine || this._settingsEngine;
		if (!settingsEngine) return;

		// The gem options are set first and synchronously: gemTracing and
		// gemNormalMapResolution only affect gems that are captured afterwards,
		// and the scene is converted once the viewport is updated.
		let applyGemEnvironmentMap: (() => void) | undefined;
		if (sections.general) {
			// Settings 7.1 don't carry the gem options (only the API sets them): the old look.
			const fresnel = false;
			const exitRefraction = "legacy";
			const environmentMapLookup = "metal";
			const exitPointSearch = "legacy";
			const dispersionMode = "path";
			const internalLight = "legacy";
			const gemLighting = "all";
			const sceneRefraction = false;
			const gemIntensity = 1;
			// no gem environment map
			const gemMap: string | string[] | undefined = undefined;
			const gemRotation: quat = [0, 0, 0, 1];
			const clampColor = true;
			const dispersion = false;
			const tracing = "sphere";
			const resolution = 1024;
			// the dispersion setter updates the materials, so only call it on a change
			if (this._renderingEngine.physicalGemDispersion !== dispersion)
				this._renderingEngine.physicalGemDispersion = dispersion;
			if (this._renderingEngine.physicalGemFresnel !== fresnel)
				this._renderingEngine.physicalGemFresnel = fresnel;
			if (this._renderingEngine.gemExitRefraction !== exitRefraction)
				this._renderingEngine.gemExitRefraction = exitRefraction;
			if (
				this._renderingEngine.gemEnvironmentMapLookup !==
				environmentMapLookup
			)
				this._renderingEngine.gemEnvironmentMapLookup =
					environmentMapLookup;
			if (this._renderingEngine.gemExitPointSearch !== exitPointSearch)
				this._renderingEngine.gemExitPointSearch = exitPointSearch;
			if (this._renderingEngine.gemDispersionMode !== dispersionMode)
				this._renderingEngine.gemDispersionMode = dispersionMode;
			if (this._renderingEngine.gemInternalLight !== internalLight)
				this._renderingEngine.gemInternalLight = internalLight;
			if (this._renderingEngine.gemLighting !== gemLighting)
				this._renderingEngine.gemLighting = gemLighting;
			if (this._renderingEngine.gemSceneRefraction !== sceneRefraction)
				this._renderingEngine.gemSceneRefraction = sceneRefraction;
			if (
				this._renderingEngine.gemEnvironmentMapIntensity !==
				gemIntensity
			)
				this._renderingEngine.gemEnvironmentMapIntensity = gemIntensity;
			// the gem map is loaded with the environment map filtering, so it is set
			// after the filtering is assigned (in the environment section below)
			applyGemEnvironmentMap = () => {
				if (
					JSON.stringify(this._renderingEngine.gemEnvironmentMap) !==
					JSON.stringify(gemMap)
				)
					this._renderingEngine.gemEnvironmentMap = gemMap;
				if (
					!quat.equals(
						this._renderingEngine.gemEnvironmentMapRotation,
						gemRotation,
					)
				)
					this._renderingEngine.gemEnvironmentMapRotation =
						gemRotation;
			};
			if (!sections.environment) applyGemEnvironmentMap();
			this._renderingEngine.gemClampColor = clampColor;
			this._renderingEngine.gemTracing = tracing;
			this._renderingEngine.gemNormalMapResolution = resolution;
		}

		if (sections.environment) {
			const promises = [];

			promises.push(
				this._renderingEngine.postProcessingManager.initialize(),
			);

			// as the environment map is the only thing that needs time to load, load it first
			promises.push(
				new Promise<void>((resolve, reject) => {
					this._stateEngine.viewportEngines[
						this._renderingEngine.id
					]?.environmentMapLoaded
						.then(() => {
							try {
								if (!settingsEngine) return;
								this._renderingEngine.environmentMapAsBackground =
									settingsEngine.environment.mapAsBackground;
								this._renderingEngine.clearAlpha =
									settingsEngine.environment.clearAlpha;
								this._renderingEngine.clearColor =
									this._converter.toHexColor(
										settingsEngine.environment.clearColor,
									);
								this._renderingEngine.environmentMapRotation = [
									settingsEngine.environment.rotation.x,
									settingsEngine.environment.rotation.y,
									settingsEngine.environment.rotation.z,
									settingsEngine.environment.rotation.w,
								];
								this._renderingEngine.environmentMapBlurriness =
									settingsEngine.environment.blurriness;
								this._renderingEngine.environmentMapIntensity =
									settingsEngine.environment.intensity;
								// Settings 7.1 don't carry these options (only the API
								// sets them): the old look. The setters reassign the
								// rotation or recompile the materials, so only call
								// them on a change.
								if (
									this._renderingEngine
										.environmentMapOrientation !==
									ENVIRONMENT_MAP_ORIENTATION.LEGACY
								)
									this._renderingEngine.environmentMapOrientation =
										ENVIRONMENT_MAP_ORIENTATION.LEGACY;
								if (
									this._renderingEngine
										.environmentMapPbrMode !==
									ENVIRONMENT_MAP_PBR_MODE.LEGACY
								)
									this._renderingEngine.environmentMapPbrMode =
										ENVIRONMENT_MAP_PBR_MODE.LEGACY;
								if (
									this._renderingEngine
										.environmentMapAnalyticDfg
								)
									this._renderingEngine.environmentMapAnalyticDfg = false;
								if (
									this._renderingEngine
										.environmentMapSquaredRoughnessBend
								)
									this._renderingEngine.environmentMapSquaredRoughnessBend = false;
								this.applySyncSettings(
									sections,
									settingsEngine,
									updateViewport,
								);

								this._eventEngine.emitEvent(
									EVENTTYPE_VIEWPORT.VIEWPORT_SETTINGS_LOADED,
									<IViewportEvent>{
										viewportId: this._renderingEngine.id,
									},
								);
								resolve();
							} catch (e) {
								reject(e);
							}
						})
						.catch((e) => reject(e));

					// the filtering applies when the map below is loaded, so assign it without a reload
					// settings 7.1 don't carry the filtering: the old look
					this._renderingEngine.assignEnvironmentMapFiltering(
						ENVIRONMENT_MAP_FILTERING.GGX,
					);

					// the gem map is loaded with the filtering assigned above
					applyGemEnvironmentMap?.();

					// set it like this to not trigger the loading
					this._renderingEngine.environmentMap =
						this._renderingEngine.environmentMapLoader.reconstructSavedEnvironmentMapContent(
							settingsEngine!.environment.map,
						);
				}),
			);

			await Promise.all(promises);
		} else {
			this.applySyncSettings(sections, settingsEngine, updateViewport);
			this._eventEngine.emitEvent(
				EVENTTYPE_VIEWPORT.VIEWPORT_SETTINGS_LOADED,
				<IViewportEvent>{viewportId: this._renderingEngine.id},
			);
		}
	}

	public assignSettingsEngine(settingsEngine: SettingsEngine): void {
		this._settingsEngine = settingsEngine;
	}

	public init(): void {}

	public saveSettings(settingsEngine?: SettingsEngine) {
		settingsEngine = settingsEngine || this._settingsEngine;
		if (!settingsEngine) return;

		(<LightEngine>this._renderingEngine.lightEngine).saveSettings(
			settingsEngine,
		);
		(<CameraEngine>this._renderingEngine.cameraEngine).saveSettings(
			settingsEngine,
		);
		(<PostProcessingManager>(
			this._renderingEngine.postProcessingManager
		)).saveSettings(settingsEngine);

		settingsEngine.ar.enable = this._renderingEngine.enableAR;

		settingsEngine.environment.mapResolution =
			this._renderingEngine.environmentMapResolution;
		settingsEngine.environment.map =
			this._renderingEngine.environmentMapLoader.createSaveableEnvironmentMapContent(
				this._renderingEngine.environmentMap,
			);
		settingsEngine.environment.mapAsBackground =
			this._renderingEngine.environmentMapAsBackground;
		settingsEngine.environment.clearAlpha =
			this._renderingEngine.clearAlpha;
		settingsEngine.environment.clearColor = this._converter.toHexColor(
			this._renderingEngine.clearColor,
		);
		settingsEngine.environment.rotation = {
			x: this._renderingEngine.environmentMapRotation[0],
			y: this._renderingEngine.environmentMapRotation[1],
			z: this._renderingEngine.environmentMapRotation[2],
			w: this._renderingEngine.environmentMapRotation[3],
		};
		settingsEngine.environment.blurriness =
			this._renderingEngine.environmentMapBlurriness;
		settingsEngine.environment.intensity =
			this._renderingEngine.environmentMapIntensity;

		settingsEngine.environmentGeometry.gridVisibility =
			this._renderingEngine.gridVisibility;
		settingsEngine.environmentGeometry.groundPlaneVisibility =
			this._renderingEngine.groundPlaneVisibility;
		settingsEngine.environmentGeometry.groundPlaneShadowVisibility =
			this._renderingEngine.groundPlaneShadowVisibility;
		settingsEngine.environmentGeometry.gridColor =
			this._converter.toHexColor(this._renderingEngine.gridColor);
		settingsEngine.environmentGeometry.groundPlaneColor =
			this._converter.toHexColor(this._renderingEngine.groundPlaneColor);
		settingsEngine.environmentGeometry.groundPlaneShadowColor =
			this._converter.toHexColor(
				this._renderingEngine.groundPlaneShadowColor,
			);
		settingsEngine.environmentGeometry.contactShadowBlur =
			this._renderingEngine.contactShadowBlur;
		settingsEngine.environmentGeometry.contactShadowDarkness =
			this._renderingEngine.contactShadowDarkness;
		settingsEngine.environmentGeometry.contactShadowHeight =
			this._renderingEngine.contactShadowHeight;
		settingsEngine.environmentGeometry.contactShadowOpacity =
			this._renderingEngine.contactShadowOpacity;
		settingsEngine.environmentGeometry.contactShadowVisibility =
			this._renderingEngine.contactShadowVisibility;

		settingsEngine.general.pointSize = this._renderingEngine.pointSize;
		settingsEngine.general.transformation.rotation = {
			x: this._renderingEngine.arRotation[0],
			y: this._renderingEngine.arRotation[1],
			z: this._renderingEngine.arRotation[2],
		};
		settingsEngine.general.transformation.translation = {
			x: this._renderingEngine.arTranslation[0],
			y: this._renderingEngine.arTranslation[1],
			z: this._renderingEngine.arTranslation[2],
		};
		settingsEngine.general.transformation.scale = {
			x: this._renderingEngine.arScale[0],
			y: this._renderingEngine.arScale[1],
			z: this._renderingEngine.arScale[2],
		};

		settingsEngine.material.defaultMaterialColor =
			this._converter.toHexColor(
				this._renderingEngine.defaultMaterialColor,
			);
		settingsEngine.material.materialOverrideType =
			this._renderingEngine.materialOverrideType;

		settingsEngine.rendering.automaticColorAdjustment =
			this._renderingEngine.automaticColorAdjustment;
		settingsEngine.rendering.lights = this._renderingEngine.lights;
		settingsEngine.rendering.outputEncoding =
			this._renderingEngine.outputEncoding;
		settingsEngine.rendering.physicallyCorrectLights =
			this._renderingEngine.physicallyCorrectLights;
		settingsEngine.rendering.textureEncoding =
			this._renderingEngine.textureEncoding;
		settingsEngine.rendering.toneMapping =
			this._renderingEngine.toneMapping;
		settingsEngine.rendering.toneMappingExposure =
			this._renderingEngine.toneMappingExposure;
		settingsEngine.rendering.beautyRenderBlendingDuration =
			this._renderingEngine.beautyRenderBlendingDuration;
		settingsEngine.rendering.beautyRenderDelay =
			this._renderingEngine.beautyRenderDelay;
		settingsEngine.rendering.shadows = this._renderingEngine.shadows;
		settingsEngine.rendering.softShadows =
			this._renderingEngine.softShadows;
	}

	private applySyncSettings(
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
	) {
		settingsEngine = settingsEngine || this._settingsEngine;
		if (!settingsEngine) return;

		if (sections.ar) {
			this._renderingEngine.enableAR = settingsEngine.ar.enable;
			this._renderingEngine.arScale = [
				settingsEngine.general.transformation.scale.x,
				settingsEngine.general.transformation.scale.y,
				settingsEngine.general.transformation.scale.z,
			];
			this._renderingEngine.arTranslation = [
				settingsEngine.general.transformation.translation.x,
				settingsEngine.general.transformation.translation.y,
				settingsEngine.general.transformation.translation.z,
			];
			this._renderingEngine.arRotation = [
				settingsEngine.general.transformation.rotation.x,
				settingsEngine.general.transformation.rotation.y,
				settingsEngine.general.transformation.rotation.z,
			];
		}

		if (sections.scene) {
			this._renderingEngine.gridColor =
				settingsEngine.environmentGeometry.gridColor;
			this._renderingEngine.gridVisibility =
				settingsEngine.environmentGeometry.gridVisibility;
			this._renderingEngine.groundPlaneColor =
				settingsEngine.environmentGeometry.groundPlaneColor;
			this._renderingEngine.groundPlaneVisibility =
				settingsEngine.environmentGeometry.groundPlaneVisibility;
			this._renderingEngine.groundPlaneShadowColor =
				settingsEngine.environmentGeometry.groundPlaneShadowColor;
			this._renderingEngine.groundPlaneShadowVisibility =
				settingsEngine.environmentGeometry.groundPlaneShadowVisibility;
			this._renderingEngine.contactShadowBlur =
				settingsEngine.environmentGeometry.contactShadowBlur;
			this._renderingEngine.contactShadowDarkness =
				settingsEngine.environmentGeometry.contactShadowDarkness;
			this._renderingEngine.contactShadowHeight =
				settingsEngine.environmentGeometry.contactShadowHeight;
			this._renderingEngine.contactShadowOpacity =
				settingsEngine.environmentGeometry.contactShadowOpacity;
			this._renderingEngine.contactShadowVisibility =
				settingsEngine.environmentGeometry.contactShadowVisibility;

			this._renderingEngine.shadows = settingsEngine.rendering.shadows;
			this._renderingEngine.softShadows =
				settingsEngine.rendering.softShadows;
			this._renderingEngine.lights = settingsEngine.rendering.lights;

			this._renderingEngine.automaticColorAdjustment =
				settingsEngine.rendering.automaticColorAdjustment;
			this._renderingEngine.textureEncoding = <TEXTURE_ENCODING>(
				settingsEngine.rendering.textureEncoding
			);
			this._renderingEngine.outputEncoding = <TEXTURE_ENCODING>(
				settingsEngine.rendering.outputEncoding
			);
			this._renderingEngine.physicallyCorrectLights =
				settingsEngine.rendering.physicallyCorrectLights;
			this._renderingEngine.toneMapping = <TONE_MAPPING>(
				settingsEngine.rendering.toneMapping
			);
			this._renderingEngine.toneMappingExposure =
				settingsEngine.rendering.toneMappingExposure;

			// Settings 7.1 don't carry these options (only the API sets them), so
			// they get the old look (no accumulation, drawn at full size).
			this._renderingEngine.ambientOcclusionWhileMoving = true;
			this._renderingEngine.renderScaleWhileMoving = 1;
			this._renderingEngine.renderScaleFilter = "bilinear";
			this._renderingEngine.renderScaleWhileMovingMin = 1;
			this._renderingEngine.settleReflectionsOverFrames = false;
			this._renderingEngine.softShadowsWhileMoving = true;
			this._renderingEngine.shadowFilter = "smooth";
			this._renderingEngine.accumulationFrames = 0;
			this._renderingEngine.accumulationFramesMobile = 0;
			this._renderingEngine.accumulationMode = "display";
			// no settings version stores it yet; a missing value is true (SS-10875)
			this._renderingEngine.smoothLines = true;

			// Settings 7.1 don't carry a maximum rendering size, so they get the
			// old size: on desktop the engine default is larger.
			this._renderingEngine.maximumRenderingSize = {
				...(this._systemInfo.isMobile === true
					? LEGACY_MAXIMUM_RENDERING_SIZE.mobile
					: LEGACY_MAXIMUM_RENDERING_SIZE.desktop),
			};
		}

		if (sections.general) {
			this._renderingEngine.defaultMaterialColor =
				settingsEngine.material.defaultMaterialColor;
			this._renderingEngine.materialOverrideType = settingsEngine.material
				.materialOverrideType as MATERIAL_TYPE;
			this._renderingEngine.pointSize = settingsEngine.general.pointSize;
		}

		if (sections.light)
			(<LightEngine>this._renderingEngine.lightEngine).applySettings(
				settingsEngine,
			);
		if (sections.camera)
			(<CameraEngine>this._renderingEngine.cameraEngine).applySettings(
				settingsEngine,
			);
		if (sections.postprocessing)
			(<PostProcessingManager>(
				this._renderingEngine.postProcessingManager
			)).applySettings(settingsEngine);

		// call adjust camera to load the three.js camera objects
		this._renderingEngine.cameraManager.adjustCamera(1);

		this._stateEngine.viewportEngines[
			this._renderingEngine.id
		]?.settingsAssigned.resolve(true);
		// The settings recorded their own channels in the scene state.
		if (updateViewport)
			this._renderingEngine.update(
				"RenderingEngine.applySyncSettings",
				false,
			);
	}
}
