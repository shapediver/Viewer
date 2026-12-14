import {type versions} from "../..";
import {type IGlobalSettings} from "../../interfaces/IGlobalSettings";
import {type ISettings as ISettingsV7_1} from "../v7_1/ISettings";
import {type ISettings as ISettingsV8_0} from "./ISettings";

/**
 * Replaces a value only if it equals the old default. Any other value was chosen on purpose and stays.
 */
const replaceOldDefault = <T>(value: T, oldDefault: T, newValue: T): T =>
	value === oldDefault ? newValue : value;

/**
 * 7.1 -> 8.0 (SS-10910): existing models get the new look, the jewelry preset's values
 * for everything except gems and ambient occlusion, which keep their look.
 * Kept as before: the maximum rendering size, the environment map orientation
 * ("threejs" turns custom .hdr maps a quarter turn) and the averaging mode
 * ("hdr" turns light backgrounds grey).
 * Moving frames start at 0.85 of the size, drop to 0.7 while they are slow and are
 * enlarged bicubic. Phones get SMAA instead of FXAA.
 * Only missing values are filled: the Viewer already saves some of these keys into
 * 7.1-labelled settings, and those values stay.
 */
export const convertFromPrevious = (
	s: IGlobalSettings,
	v: versions,
): IGlobalSettings => {
	const oldSettings = <ISettingsV7_1>s;

	const effects = oldSettings.postprocessing.effects.map((effect) => {
		// Bloom keeps its strength and gets the new style; no bloom is added.
		if (effect.type === "bloom") {
			const existing: any = effect.properties ?? {};
			return {
				...effect,
				properties: {
					...existing,
					backgroundBloom: existing.backgroundBloom ?? false,
					highlightsOnly: existing.highlightsOnly ?? true,
					filter: existing.filter ?? "dualFilter",
				},
			};
		}
		// Ambient occlusion keeps its look.
		if (
			(effect.type === "hbao" || effect.type === "ssao") &&
			effect.properties
		) {
			return {
				...effect,
				properties: {
					...effect.properties,
					excludeGems:
						(effect.properties as any).excludeGems ?? false,
				},
			};
		}
		return effect;
	});

	const oldEnvironment: any = oldSettings.environment;
	const oldPostprocessing: any = oldSettings.postprocessing;
	const oldMaterial: any = oldSettings.material;
	const oldRendering: any = oldSettings.rendering;

	const settings = {
		...oldSettings,
		settings_version: "8.0",
		rendering: {
			...oldSettings.rendering,
			accumulationFrames: oldRendering.accumulationFrames ?? 32,
			accumulationFramesMobile:
				oldRendering.accumulationFramesMobile ?? 8,
			accumulationMode: oldRendering.accumulationMode ?? "display",
			ambientOcclusionWhileMoving:
				oldRendering.ambientOcclusionWhileMoving ?? true,
			softShadowsWhileMoving: oldRendering.softShadowsWhileMoving ?? true,
			shadowFilter: oldRendering.shadowFilter ?? "smooth",
			renderScaleWhileMoving: oldRendering.renderScaleWhileMoving ?? 0.85,
			renderScaleFilter: oldRendering.renderScaleFilter ?? "bicubic",
			renderScaleWhileMovingMin:
				oldRendering.renderScaleWhileMovingMin ?? 0.7,
			settleReflectionsOverFrames:
				oldRendering.settleReflectionsOverFrames ?? true,
			maximumRenderingSize: oldRendering.maximumRenderingSize ?? {
				width: 1920,
				height: 1080,
			},
			maximumRenderingSizeMobile:
				oldRendering.maximumRenderingSizeMobile ?? {
					width: 1920,
					height: 1080,
				},
		},
		environment: {
			...oldSettings.environment,
			mapPbrMode: oldEnvironment.mapPbrMode ?? "modern",
			mapOrientation: oldEnvironment.mapOrientation ?? "legacy",
			mapAnalyticDfg: oldEnvironment.mapAnalyticDfg ?? true,
			mapFiltering: oldEnvironment.mapFiltering ?? "gaussian",
			mapSquaredRoughnessBend:
				oldEnvironment.mapSquaredRoughnessBend ?? true,
		},
		material: {
			...oldSettings.material,
			physicalGemDispersion: oldMaterial.physicalGemDispersion ?? false,
			physicalGemFresnel: oldMaterial.physicalGemFresnel ?? false,
			gemExitRefraction: oldMaterial.gemExitRefraction ?? "legacy",
			gemEnvironmentMapLookup:
				oldMaterial.gemEnvironmentMapLookup ?? "metal",
			gemExitPointSearch: oldMaterial.gemExitPointSearch ?? "legacy",
			gemDispersionMode: oldMaterial.gemDispersionMode ?? "path",
			gemInternalLight: oldMaterial.gemInternalLight ?? "legacy",
			gemLighting: oldMaterial.gemLighting ?? "all",
			gemSceneRefraction: oldMaterial.gemSceneRefraction ?? false,
			gemEnvironmentMapIntensity:
				oldMaterial.gemEnvironmentMapIntensity ?? 1,
			gemEnvironmentMap: oldMaterial.gemEnvironmentMap ?? null,
			gemEnvironmentMapRotation:
				oldMaterial.gemEnvironmentMapRotation ?? {
					x: 0,
					y: 0,
					z: 0,
					w: 1,
				},
			gemClampColor: oldMaterial.gemClampColor ?? true,
			gemTracing: oldMaterial.gemTracing ?? "sphere",
			gemNormalMapResolution: oldMaterial.gemNormalMapResolution ?? 1024,
		},
		postprocessing: {
			...oldSettings.postprocessing,
			effects,
			hdr: oldPostprocessing.hdr ?? true,
			antiAliasingOnAccumulation:
				oldPostprocessing.antiAliasingOnAccumulation ?? false,
			temporalAntiAliasing:
				oldPostprocessing.temporalAntiAliasing ?? true,
			temporalAntiAliasingMobile:
				oldPostprocessing.temporalAntiAliasingMobile ?? false,
			antiAliasingTechniqueMobile: replaceOldDefault<string>(
				oldPostprocessing.antiAliasingTechniqueMobile,
				"fxaa",
				"smaa",
			),
		},
	};

	return <ISettingsV8_0>(<unknown>settings);
};

export const convertToPrevious = (
	s: IGlobalSettings,
	v: versions,
): IGlobalSettings => {
	const newSettings = <ISettingsV8_0>s;

	// Drop every option that does not exist in 7.1. Add new 8.0 options here.
	// - postprocessing.hdr, postprocessing.antiAliasingOnAccumulation,
	//   postprocessing.temporalAntiAliasing, postprocessing.temporalAntiAliasingMobile
	// - environment.mapPbrMode, environment.mapOrientation, environment.mapAnalyticDfg,
	//   environment.mapFiltering, environment.mapSquaredRoughnessBend
	// - material.physicalGemDispersion, material.physicalGemFresnel,
	//   material.gemExitRefraction, material.gemEnvironmentMapLookup, material.gemExitPointSearch, material.gemDispersionMode, material.gemInternalLight, material.gemLighting, material.gemSceneRefraction,
	//   material.gemEnvironmentMapIntensity, material.gemEnvironmentMap, material.gemEnvironmentMapRotation, material.gemClampColor,
	//   material.gemTracing, material.gemNormalMapResolution
	// - rendering.accumulationFrames, rendering.accumulationFramesMobile, rendering.accumulationMode
	// - rendering.maximumRenderingSize, rendering.maximumRenderingSizeMobile
	// - rendering.ambientOcclusionWhileMoving, rendering.softShadowsWhileMoving, rendering.shadowFilter
	// - rendering.renderScaleWhileMoving, rendering.renderScaleFilter
	// - rendering.renderScaleWhileMovingMin, rendering.settleReflectionsOverFrames
	// - bloom properties: backgroundBloom, highlightsOnly, highlightLimit, filter (mipmapBlur is required in 7.1)
	// - HBAO/SSAO properties: mode, specularOcclusion, algorithm (SSAO), excludeGems
	// - the SSR effect
	const oldEffects = newSettings.postprocessing.effects
		.filter((effect) => effect.type !== "ssr")
		.map((effect) => {
			if (effect.type === "bloom" && effect.properties) {
				const properties: any = {...effect.properties};
				delete properties.backgroundBloom;
				delete properties.highlightsOnly;
				delete properties.highlightLimit;
				delete properties.filter;
				properties.mipmapBlur = properties.mipmapBlur ?? false;
				return {...effect, properties};
			}
			if (
				(effect.type === "hbao" || effect.type === "ssao") &&
				effect.properties
			) {
				const properties: any = {...effect.properties};
				delete properties.mode;
				delete properties.specularOcclusion;
				delete properties.algorithm;
				delete properties.excludeGems;
				return {...effect, properties};
			}
			return effect;
		});

	const environment: any = {...newSettings.environment};
	delete environment.mapPbrMode;
	delete environment.mapOrientation;
	delete environment.mapAnalyticDfg;
	delete environment.mapFiltering;
	delete environment.mapSquaredRoughnessBend;

	const material: any = {...newSettings.material};
	delete material.physicalGemDispersion;
	delete material.physicalGemFresnel;
	delete material.gemExitRefraction;
	delete material.gemEnvironmentMapLookup;
	delete material.gemExitPointSearch;
	delete material.gemDispersionMode;
	delete material.gemInternalLight;
	delete material.gemLighting;
	delete material.gemSceneRefraction;
	delete material.gemEnvironmentMapIntensity;
	delete material.gemEnvironmentMap;
	delete material.gemEnvironmentMapRotation;
	delete material.gemClampColor;
	delete material.gemTracing;
	delete material.gemNormalMapResolution;

	const rendering: any = {...newSettings.rendering};
	delete rendering.accumulationFrames;
	delete rendering.accumulationFramesMobile;
	delete rendering.accumulationMode;
	delete rendering.ambientOcclusionWhileMoving;
	delete rendering.softShadowsWhileMoving;
	delete rendering.shadowFilter;
	delete rendering.renderScaleWhileMoving;
	delete rendering.renderScaleFilter;
	delete rendering.renderScaleWhileMovingMin;
	delete rendering.settleReflectionsOverFrames;
	delete rendering.maximumRenderingSize;
	delete rendering.maximumRenderingSizeMobile;

	const postprocessing: any = {
		...newSettings.postprocessing,
		effects: oldEffects,
	};
	delete postprocessing.hdr;
	delete postprocessing.antiAliasingOnAccumulation;
	delete postprocessing.temporalAntiAliasing;
	delete postprocessing.temporalAntiAliasingMobile;

	const settings = {
		...newSettings,
		settings_version: "7.1",
		environment,
		material,
		rendering,
		postprocessing,
	};

	return <ISettingsV7_1>(<unknown>settings);
};
