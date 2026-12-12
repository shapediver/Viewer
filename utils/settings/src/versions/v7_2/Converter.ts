import {type versions} from "../..";
import {type IGlobalSettings} from "../../interfaces/IGlobalSettings";
import {type ISettings as ISettingsV7_1} from "../v7_1/ISettings";
import {type ISettings as ISettingsV7_2} from "./ISettings";

export const convertFromPrevious = (
	s: IGlobalSettings,
	v: versions,
): IGlobalSettings => {
	const oldSettings = <ISettingsV7_1>s;

	// Fill the old-look value of every new option, so that existing models render unchanged.
	// Add every new 7.2 option here, with the value that reproduces the look before 7.2.
	// Only fill missing values: the Viewer already saves these keys into 7.1-labelled settings.
	const effects = oldSettings.postprocessing.effects.map((effect) => {
		if (effect.type === "bloom" && effect.properties) {
			const existing: any = effect.properties;
			return {
				...effect,
				properties: {
					...effect.properties,
					backgroundBloom: existing.backgroundBloom ?? true,
					highlightsOnly: existing.highlightsOnly ?? false,
				},
			};
		}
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
		settings_version: "7.2",
		rendering: {
			...oldSettings.rendering,
			accumulationFrames: oldRendering.accumulationFrames ?? 0,
			accumulationFramesMobile:
				oldRendering.accumulationFramesMobile ?? 0,
			accumulationMode: oldRendering.accumulationMode ?? "display",
			ambientOcclusionWhileMoving:
				oldRendering.ambientOcclusionWhileMoving ?? true,
			softShadowsWhileMoving: oldRendering.softShadowsWhileMoving ?? true,
			shadowFilter: oldRendering.shadowFilter ?? "smooth",
			renderScaleWhileMoving: oldRendering.renderScaleWhileMoving ?? 1,
			renderScaleFilter: oldRendering.renderScaleFilter ?? "bilinear",
			renderScaleWhileMovingMin:
				oldRendering.renderScaleWhileMovingMin ?? 1,
			settleReflectionsOverFrames:
				oldRendering.settleReflectionsOverFrames ?? false,
			smoothLines: oldRendering.smoothLines ?? true,
			maximumRenderingSize: oldRendering.maximumRenderingSize ?? {
				width: 1920,
				height: 1080,
			},
			maximumRenderingSizeMobile:
				oldRendering.maximumRenderingSizeMobile ?? {
					width: 1280,
					height: 720,
				},
		},
		environment: {
			...oldSettings.environment,
			mapPbrMode: oldEnvironment.mapPbrMode ?? "legacy",
			mapOrientation: oldEnvironment.mapOrientation ?? "legacy",
			mapAnalyticDfg: oldEnvironment.mapAnalyticDfg ?? false,
			mapFiltering: oldEnvironment.mapFiltering ?? "ggx",
			mapSquaredRoughnessBend:
				oldEnvironment.mapSquaredRoughnessBend ?? false,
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
			hdr: oldPostprocessing.hdr ?? false,
			antiAliasingOnAccumulation:
				oldPostprocessing.antiAliasingOnAccumulation ?? true,
			temporalAntiAliasing:
				oldPostprocessing.temporalAntiAliasing ?? false,
			temporalAntiAliasingMobile:
				oldPostprocessing.temporalAntiAliasingMobile ?? false,
		},
	};

	return <ISettingsV7_2>(<unknown>settings);
};

export const convertToPrevious = (
	s: IGlobalSettings,
	v: versions,
): IGlobalSettings => {
	const newSettings = <ISettingsV7_2>s;

	// Drop every option that does not exist in 7.1. Add new 7.2 options here.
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
	// - rendering.renderScaleWhileMovingMin, rendering.settleReflectionsOverFrames, rendering.smoothLines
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
	delete rendering.smoothLines;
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
