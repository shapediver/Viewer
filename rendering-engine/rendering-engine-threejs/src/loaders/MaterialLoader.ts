import {
	GeometryData,
	type ITreeNodeData,
	MaterialBasicLineData,
	MaterialGemData,
	MaterialLambertData,
	MaterialMultiPointData,
	MaterialPhongData,
	MaterialPointData,
	MaterialShadowData,
	MaterialSpecularGlossinessData,
	MaterialStandardData,
	MaterialUnlitData,
	Tree,
} from "@shapediver/viewer.shared.node-tree";
import {btoaCustom, Converter} from "@shapediver/viewer.shared.services";
import {
	type Color,
	ENVIRONMENT_MAP_PBR_MODE,
	type IMapData,
	type IMaterialAbstractData,
	MATERIAL_ALPHA,
	MATERIAL_SIDE,
	MATERIAL_TYPE,
	PRIMITIVE_MODE,
	TEXTURE_FILTERING,
	TEXTURE_WRAPPING,
} from "@shapediver/viewer.shared.types";
import {mat4, quat} from "gl-matrix";
import * as THREE from "three";
import {type ILoader} from "../interfaces/ILoader";
import {type IScreenSSRUniforms} from "../managers/postprocessing/ssr/SSREffect";
import {
	type GemDispersionMode,
	type GemEnvironmentMapLookup,
	type GemExitPointSearch,
	type GemExitRefraction,
	type GemInternalLight,
	type GemLighting,
	GemMaterial,
	type GemMaterialParameters,
} from "../materials/GemMaterial";
import {type MeshUnlitMaterialParameters} from "../materials/MeshUnlitMaterialParameters";
import {
	MultiPointsMaterial,
	type MultiPointsMaterialParameters,
} from "../materials/MultiPointsMaterial";
import {
	SpecularGlossinessMaterial,
	type SpecularGlossinessMaterialParameters,
} from "../materials/SpecularGlossinessMaterial";
import {applyScreenLineMaterialState} from "../objects/screenLines";
import {SDColor} from "../objects/SDColor";
import {RenderingEngine} from "../RenderingEngine";
import {getShadow, main} from "../shaders/PCSS";
import {ENVIRONMENT_MAP_TYPE} from "./EnvironmentMapLoader";

// #region Type aliases (6)

type MaterialDataMeshTypes =
	| MaterialStandardData
	| MaterialGemData
	| MaterialSpecularGlossinessData
	| MaterialUnlitData
	| MaterialLambertData
	| MaterialPhongData;
export type MaterialSettings = {
	mode: PRIMITIVE_MODE;
	useVertexTangents: boolean;
	useVertexColors: boolean;
	useFlatShading: boolean;
	useMorphTargets: boolean;
	useMorphNormals: boolean;
};

type ThreeJsMaterialParameterTypes =
	| THREE.PointsMaterialParameters
	| MultiPointsMaterialParameters
	| THREE.LineBasicMaterialParameters
	| MeshUnlitMaterialParameters
	| THREE.MeshPhysicalMaterialParameters
	| SpecularGlossinessMaterialParameters
	| GemMaterialParameters
	| THREE.ShadowMaterialParameters
	| THREE.MeshLambertMaterialParameters
	| THREE.MeshPhongMaterialParameters;
type ThreeJsMaterialTypes =
	| THREE.Material
	| THREE.MeshPhysicalMaterial
	| THREE.MeshBasicMaterial
	| GemMaterial
	| THREE.PointsMaterial
	| MultiPointsMaterial
	| THREE.LineBasicMaterial
	| THREE.ShadowMaterial
	| THREE.MeshLambertMaterial
	| THREE.MeshPhongMaterial;
type ThreeJsMeshMaterialTypes =
	| THREE.MeshPhysicalMaterial
	| THREE.MeshStandardMaterial
	| THREE.MeshBasicMaterial
	| THREE.MeshLambertMaterial
	| THREE.MeshPhongMaterial;

type ThreeJsTextureCacheObject = {
	texture: THREE.Texture;
	usage: number;
	initialized: boolean;
};

type SidePair = {
	source: THREE.Material;
	back: THREE.Material;
	front: THREE.Material;
	backKey: string;
	frontKey: string;
};

// #endregion Type aliases (6)

/**
 * Whether a standard material needs three.js `MeshPhysicalMaterial`, or
 * draws the same picture with the cheaper `MeshStandardMaterial`.
 *
 * Physical only when a physical feature changes the picture. three.js
 * compiles clearcoat, sheen and transmission (and their maps, thickness and
 * attenuation) only above 0. At ior 1.5 with a white specular colour and
 * intensity 1 the physical specular equals the standard one (F0 0.04, F90 1).
 */
export const needsPhysicalMaterial = (data: {
	clearcoat: number;
	sheen: number;
	transmission: number;
	ior: number;
	specularIntensity: number;
	specularColor: Color;
	specularIntensityMap?: IMapData;
	specularColorMap?: IMapData;
}): boolean =>
	data.clearcoat > 0 ||
	data.sheen > 0 ||
	data.transmission > 0 ||
	data.ior !== 1.5 ||
	data.specularIntensity !== 1 ||
	data.specularIntensityMap !== undefined ||
	data.specularColorMap !== undefined ||
	Converter.instance.toThreeJsColorInput(data.specularColor).toLowerCase() !==
		"#ffffff";

// #region Classes (1)

export class MaterialLoader implements ILoader {
	// #region Properties (16)

	private readonly _converter: Converter = Converter.instance;
	private readonly _sceneTree: Tree = Tree.instance;

	private _blending: number = 0.0;
	private _defaultLineMaterialData: MaterialBasicLineData =
		new MaterialBasicLineData({color: "#199b9b"});
	private _defaultMaterialData: MaterialStandardData =
		new MaterialStandardData({
			color: "#199b9b",
			side: MATERIAL_SIDE.DOUBLE,
			metalness: 0.0,
		});
	private _defaultPointMaterialData: MaterialPointData =
		new MaterialPointData({color: "#199b9b"});
	private _envMap: THREE.CubeTexture | THREE.Texture | null = null;
	private _envMapIntensity: number = 1;
	private _envMapType: ENVIRONMENT_MAP_TYPE = ENVIRONMENT_MAP_TYPE.NULL;
	private _environmentMapAnalyticDfg: boolean = false;
	private _environmentMapPbrMode: ENVIRONMENT_MAP_PBR_MODE =
		ENVIRONMENT_MAP_PBR_MODE.MODERN;
	private _environmentMapSquaredRoughnessBend: boolean = false;
	private _environmentMapIrradianceMirror: boolean = true;
	private _environmentMapRotationEuler: THREE.Euler = new THREE.Euler();
	// the separate environment map of the gems (SS-10784); inactive = not set
	private _gemEnvMapActive: boolean = false;
	private _gemEnvMap: THREE.CubeTexture | THREE.Texture | null = null;
	private _gemEnvMapType: ENVIRONMENT_MAP_TYPE = ENVIRONMENT_MAP_TYPE.NULL;
	private _gemEnvMapIrradianceMirror: boolean = true;
	private _gemEnvMapRotationEuler: THREE.Euler = new THREE.Euler();
	// materials that currently show the gem map, for the irradiance mirror
	private readonly _gemMapMaterials: WeakSet<THREE.Material> = new WeakSet();
	// the material data of the source of a GPU instance gem clone, see trackMaterial
	private readonly _cloneSourceData: WeakMap<
		THREE.Material,
		IMaterialAbstractData
	> = new WeakMap();
	private _height: number = 1020;
	private _physicalGemDispersion: boolean = true;
	private _physicalGemFresnel: boolean = true;
	private _gemExitRefraction: GemExitRefraction = "legacy";
	private _gemEnvironmentMapLookup: GemEnvironmentMapLookup = "metal";
	private _gemExitPointSearch: GemExitPointSearch = "legacy";
	private _gemDispersionMode: GemDispersionMode = "path";
	private _gemInternalLight: GemInternalLight = "legacy";
	private _gemLighting: GemLighting = "environment";
	private _gemSceneRefraction: boolean = false;
	private _gemEnvironmentMapIntensity: number = 1.2;
	private _lightSizeUV: number = 0.025;
	private _materialOverrideType: MATERIAL_TYPE | undefined = undefined;
	private _materialCache: {
		[key: string]: {
			materialData: IMaterialAbstractData | null;
			material: ThreeJsMaterialTypes;
			materialSettings?: MaterialSettings;
			/** a derived back or front material, see renderMaterialFor */
			sidePair?: true;
		};
	} = {};
	// The back and front material of every source material that is drawn in
	// two passes. Looked up by the source and by either derived material.
	private readonly _sidePairs = new Map<THREE.Material, SidePair>();
	private readonly _sidePairOf = new WeakMap<THREE.Material, SidePair>();
	// cache keys of default materials dropped for the other class (SS-10395)
	private readonly _classSwitchedKeys = new Set<string>();
	// no occlusion (alpha 1) until the shading pass provides the AO texture;
	// three binds a black texture for null, which would occlude everything
	private readonly _screenAONone = (() => {
		const texture = new THREE.DataTexture(
			new Uint8Array([255, 255, 255, 255]),
			1,
			1,
		);
		texture.needsUpdate = true;
		return texture;
	})();
	// per instance: every viewer has its own WebGL context
	private readonly _screenAOUniforms = {
		sdvScreenAOMap: {value: this._screenAONone as THREE.Texture | null},
		sdvScreenAOPower: {value: 1},
		sdvScreenAOColor: {value: new THREE.Color(0, 0, 0)},
	};
	private readonly _screenAOHooked = new WeakSet<THREE.Material>();
	private _screenAOEnabled = false;
	// the AO darkens the environment reflections directly instead of
	// through three's specular occlusion (see setScreenSpaceAmbientOcclusion)
	private _screenAOUniformSpecular = false;
	// per instance, set by the screen space reflection passes
	private readonly _screenSSRUniforms: IScreenSSRUniforms = {
		sdvSSRColorMap: {value: null},
		sdvSSRDepthMap: {value: null},
		sdvSSRViewToPrevClip: {value: new THREE.Matrix4()},
		sdvSSRViewToPrevView: {value: new THREE.Matrix4()},
		sdvSSRPrevCamera: {value: new THREE.Vector3(0.1, 1000, 0)},
		sdvSSRParams: {value: new THREE.Vector4()},
		sdvSSRSteps: {value: 16},
		sdvSSRValid: {value: 0},
		sdvSSRNoise: {value: 0},
	};
	private _screenSSREnabled = false;
	// SSR compositing "specular" (see setScreenSpaceReflections)
	private _screenSSRSpecular = false;
	// SSR property refineHits false (see setScreenSpaceReflections)
	private _screenSSRNoRefine = false;
	// SSR property tracer "screen" (see setScreenSpaceReflections)
	private _screenSSRScreenTracer = false;
	private _shaderProgramCache: Map<string, ThreeJsMaterialTypes> = new Map();
	private _compiledShaderSignatures: Set<string> = new Set();
	private _maxMapCount: number = 0;
	private _pointSize: number = 1.0;
	private _textureEncoding: THREE.ColorSpace = THREE.SRGBColorSpace;
	private _threeJsTextureCache: {[key: string]: ThreeJsTextureCacheObject} =
		{};
	/**
	 * Keys of {@link _threeJsTextureCache} added or with a changed `usage`
	 * since the last scene update, which initializes or frees only those.
	 */
	private _dirtyTextureKeys = new Set<string>();

	// #endregion Properties (16)

	/** The shadow lookup (SS-10683, SS-10690) the cached materials were set up for. */
	private _softShadowsApplied = true;
	private _hardShadowsApplied = false;

	// #region Constructors (1)

	constructor(private readonly _renderingEngine: RenderingEngine) {}

	// #endregion Constructors (1)

	// #region Public Getters And Setters (12)

	public get defaultLineMaterialData(): MaterialBasicLineData {
		return this._defaultLineMaterialData;
	}

	public set defaultLineMaterialData(value: MaterialBasicLineData) {
		this._defaultLineMaterialData = value;
		this.assignDefaultLineMaterial();
	}

	public get defaultMaterialData(): MaterialStandardData {
		return this._defaultMaterialData;
	}

	public set defaultMaterialData(value: MaterialStandardData) {
		this._defaultMaterialData = value;
		this.assignDefaultMaterial();
	}

	public get defaultPointMaterialData(): MaterialPointData {
		return this._defaultPointMaterialData;
	}

	public set defaultPointMaterialData(value: MaterialPointData) {
		this._defaultPointMaterialData = value;
		this.assignDefaultPointMaterial();
	}

	public get materialOverrideType(): MATERIAL_TYPE | undefined {
		return this._materialOverrideType;
	}

	public set materialOverrideType(value: MATERIAL_TYPE | undefined) {
		if (this._materialOverrideType === value) return;

		this._materialOverrideType = value;
		for (const key in this._materialCache) {
			this._materialCache[key].material.dispose();
			delete this._materialCache[key];
		}
		this._sidePairs.clear();
		this._sceneTree.root.updateVersion();
	}

	public get maxMapCount(): number {
		return this._maxMapCount;
	}

	public set maxMapCount(value: number) {
		this._maxMapCount = value;
	}

	public get textureEncoding(): THREE.ColorSpace {
		return this._textureEncoding;
	}

	public set textureEncoding(value: THREE.ColorSpace) {
		this._textureEncoding = value;
		this.assignTextureEncoding();
		this.programsChanged();
	}

	public get threeJsTextureCache(): {
		[key: string]: ThreeJsTextureCacheObject;
	} {
		return this._threeJsTextureCache;
	}

	public set threeJsTextureCache(value: {
		[key: string]: ThreeJsTextureCacheObject;
	}) {
		this._threeJsTextureCache = value;
		for (const key in value) this._dirtyTextureKeys.add(key);
	}

	/**
	 * Marks an entry of {@link threeJsTextureCache} whose `usage` changed,
	 * for the next scene update.
	 */
	public markTextureDirty(key: string): void {
		this._dirtyTextureKeys.add(key);
	}

	/**
	 * The keys of {@link threeJsTextureCache} added or with a changed
	 * `usage` since the last call (see {@link markTextureDirty}).
	 */
	public takeDirtyTextureKeys(): string[] {
		const keys = [...this._dirtyTextureKeys];
		this._dirtyTextureKeys.clear();
		return keys;
	}

	// #endregion Public Getters And Setters (12)

	// #region Public Methods (18)

	public assignColorCorrection(value: boolean) {
		const convertColor = (
			c: THREE.Color | SDColor | undefined,
			toggle: boolean,
		): THREE.Color | SDColor | undefined => {
			if (!c) return;

			if (c instanceof SDColor) {
				c.colorCorrection(toggle);
				return c;
			} else {
				const sdColor = this._renderingEngine.colorCache.find((color) =>
					color.equals(c),
				);
				if (sdColor) {
					sdColor.colorCorrection(toggle);
					return sdColor;
				} else {
					// we check in this case if the converted color has been stored already
					const clone = c.clone();
					toggle === true
						? clone.convertSRGBToLinear()
						: clone.convertLinearToSRGB();
					const sdColorClone = this._renderingEngine.colorCache.find(
						(color) => color.equals(clone),
					);

					if (sdColorClone) {
						sdColorClone.colorCorrection(toggle);
						return sdColorClone;
					} else {
						// some colors may not have been set by us, but have been set automatically
						// in this case we expect the color to be linear either way and therefore omit a color correction
						return c;
					}
				}
			}
		};

		for (const cacheKey in this._materialCache) {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const material: any = this._materialCache[cacheKey].material;

			if (material.color)
				material.color = convertColor(material.color, value);
			if (material.specular)
				material.specular = convertColor(material.specular, value);
			if (material.emissive)
				material.emissive = convertColor(material.emissive, value);
			if (material.colorTransferBegin)
				material.colorTransferBegin = convertColor(
					material.colorTransferBegin,
					value,
				);
			if (material.colorTransferEnd)
				material.colorTransferEnd = convertColor(
					material.colorTransferEnd,
					value,
				);
			if (material.attenuationColor)
				material.attenuationColor = convertColor(
					material.attenuationColor,
					value,
				);
			if (material.sheencolor)
				material.sheencolor = convertColor(material.sheencolor, value);
			if (material.specularColor)
				material.specularColor = convertColor(
					material.specularColor,
					value,
				);

			material.needsUpdate = true;
		}
	}

	public assignDefaultLineMaterial() {
		const batches: THREE.Material[] = [];
		for (const cacheKey in this._materialCache) {
			if (
				this._materialCache[cacheKey].material instanceof
					THREE.LineBasicMaterial &&
				this._materialCache[cacheKey].materialData === null
			) {
				const material: THREE.LineBasicMaterial = this._materialCache[
					cacheKey
				].material as THREE.LineBasicMaterial;
				const {properties, mapCount} = this.getMaterialProperties(
					this._defaultLineMaterialData,
					GEOMETRY_MATERIAL_TYPE.LINE,
					undefined,
				);
				this.maxMapCount = Math.max(this.maxMapCount, mapCount);
				// copy replaces userData and the color. A line batch keeps its
				// flag, its shader reference and a white color: the tint is
				// the instance color (SS-10561).
				const batch = material.userData.materialBatch === true;
				const shader = material.userData.shader;
				material.copy(new THREE.LineBasicMaterial(properties));
				material.needsUpdate = true;
				if (batch) {
					material.userData.materialBatch = true;
					if (shader) material.userData.shader = shader;
					material.color.setRGB(1, 1, 1);
					// copy reset the blending state of a smooth line batch
					if (
						this._renderingEngine.materialBatchManager.isSmoothLineMaterial(
							material,
						)
					)
						applyScreenLineMaterialState(material);
					batches.push(material);
				}
			}
		}
		for (const material of batches)
			this._renderingEngine.materialBatchManager.syncBatchColors(
				material,
			);
	}

	private assignPhysicalGemDispersionToMaterial(
		material: THREE.Material,
	): void {
		if (material instanceof GemMaterial) {
			material.physicalDispersion = this._physicalGemDispersion;
		}
	}

	private assignGemLightSettingsToMaterial(material: THREE.Material): void {
		if (material instanceof GemMaterial) {
			material.physicalFresnel = this._physicalGemFresnel;
			material.exitRefraction = this._gemExitRefraction;
			material.environmentMapLookup = this._gemEnvironmentMapLookup;
			material.exitPointSearch = this._gemExitPointSearch;
			material.dispersionMode = this._gemDispersionMode;
			material.internalLight = this._gemInternalLight;
			material.lighting = this._gemLighting;
			material.sceneRefraction = this._gemSceneRefraction;
			material.gemEnvMapIntensity = this._gemEnvironmentMapIntensity;
		}
	}

	private assignEnvironmentMapPbrModeToMaterial = (
		material: THREE.Material,
		mode: ENVIRONMENT_MAP_PBR_MODE,
	): void => {
		if (!(material instanceof THREE.MeshStandardMaterial)) return;

		const materialWithDefines = material as THREE.MeshStandardMaterial & {
			defines: {[key: string]: string};
		};
		materialWithDefines.defines = materialWithDefines.defines || {};

		if (mode === ENVIRONMENT_MAP_PBR_MODE.LEGACY) {
			materialWithDefines.defines[ENVIRONMENT_MAP_PBR_MODE.LEGACY] = "";
			materialWithDefines.defines["SDV_LEGACY_DFG_APPROX"] = "";
		} else {
			delete materialWithDefines.defines[ENVIRONMENT_MAP_PBR_MODE.LEGACY];
			delete materialWithDefines.defines["SDV_LEGACY_DFG_APPROX"];
		}

		// the analytic DFG term alone, independent of the PBR mode
		if (this._environmentMapAnalyticDfg) {
			materialWithDefines.defines["SDV_ANALYTIC_DFG"] = "";
		} else {
			delete materialWithDefines.defines["SDV_ANALYTIC_DFG"];
		}

		// the roughness² bend of the reflection vector alone, independent of the PBR mode
		if (this._environmentMapSquaredRoughnessBend) {
			materialWithDefines.defines["SDV_SQUARED_ROUGHNESS_BEND"] = "";
		} else {
			delete materialWithDefines.defines["SDV_SQUARED_ROUGHNESS_BEND"];
		}

		this.assignIrradianceMirrorToMaterial(material);

		material.needsUpdate = true;
	};

	/**
	 * The irradiance of .hdr maps is looked up mirrored in x, except with the
	 * three.js orientation. Recompiles the material only if the define changes.
	 */
	private assignIrradianceMirrorToMaterial(material: THREE.Material): void {
		if (!(material instanceof THREE.MeshStandardMaterial)) return;

		const materialWithDefines = material as THREE.MeshStandardMaterial & {
			defines: {[key: string]: string};
		};
		materialWithDefines.defines = materialWithDefines.defines || {};
		const defined =
			"SDV_IRRADIANCE_NO_MIRROR" in materialWithDefines.defines;
		const mirror = this._gemMapMaterials.has(material)
			? this._gemEnvMapIrradianceMirror
			: this._environmentMapIrradianceMirror;
		if (defined === !mirror) return;

		if (mirror) {
			delete materialWithDefines.defines["SDV_IRRADIANCE_NO_MIRROR"];
		} else {
			materialWithDefines.defines["SDV_IRRADIANCE_NO_MIRROR"] = "";
		}
		material.needsUpdate = true;
	}

	/**
	 * Turns the screen space ambient occlusion in the material shading on
	 * or off for all cached materials. Gems, transparent materials and
	 * unlit materials are never affected.
	 */
	public setScreenSpaceAmbientOcclusion(
		enabled: boolean,
		uniformSpecular = false,
	) {
		if (
			enabled === this._screenAOEnabled &&
			uniformSpecular === this._screenAOUniformSpecular
		)
			return;
		this._screenAOEnabled = enabled;
		this._screenAOUniformSpecular = uniformSpecular;
		this.programsChanged();
		if (!enabled)
			this._screenAOUniforms.sdvScreenAOMap.value = this._screenAONone;
		for (const cacheKey in this._materialCache) {
			this.assignScreenAOToMaterial(
				this._materialCache[cacheKey].material,
			);
		}
	}

	public get screenAOUniforms() {
		return this._screenAOUniforms;
	}

	/**
	 * Turns the screen space reflections in the material shading on or off
	 * for all cached materials. Only opaque metal / roughness materials
	 * receive them; gems, transparent and unlit materials never do, nor do
	 * materials whose data sets `receiveScreenSpaceReflections` to false.
	 *
	 * @param specular compositing "specular": the reflection replaces the
	 * whole indirect specular light, clamped to 1, weighted like the
	 * reference renderer (no reflections on surfaces that face the camera,
	 * a fade towards the screen edges). Otherwise ("radiance") it replaces
	 * the environment radiance before the BRDF.
	 * @param refineHits true: a hit is refined to where the reflected ray
	 * meets the surface. false: the color is taken at the first ray march
	 * step behind the surface, which in narrow gaps lies less often on the
	 * nearby walls (SS-10692). Only the "view" tracer uses it.
	 * @param screenTracer tracer "screen": the reflected ray is marched in
	 * even steps on the screen instead of even steps in space (SS-10730).
	 */
	public setScreenSpaceReflections(
		enabled: boolean,
		specular = false,
		refineHits = true,
		screenTracer = false,
	) {
		const useSpecular = enabled && specular;
		const noRefine = enabled && !refineHits;
		const useScreenTracer = enabled && screenTracer;
		if (
			enabled === this._screenSSREnabled &&
			useSpecular === this._screenSSRSpecular &&
			noRefine === this._screenSSRNoRefine &&
			useScreenTracer === this._screenSSRScreenTracer
		)
			return;
		this._screenSSREnabled = enabled;
		this._screenSSRSpecular = useSpecular;
		this._screenSSRNoRefine = noRefine;
		this._screenSSRScreenTracer = useScreenTracer;
		this.programsChanged();
		if (!enabled) this._screenSSRUniforms.sdvSSRValid.value = 0;
		for (const cacheKey in this._materialCache) {
			this.assignScreenSSRToMaterial(
				this._materialCache[cacheKey].material,
			);
		}
	}

	public get screenSSRUniforms(): IScreenSSRUniforms {
		return this._screenSSRUniforms;
	}

	/**
	 * Records on the material whether its data excludes it from the screen
	 * space reflections. Without material data the material follows the
	 * viewport's default material.
	 */
	private markScreenSSRExclusion(
		material: THREE.Material,
		materialData: IMaterialAbstractData | null,
	): void {
		const data = materialData ?? this._defaultMaterialData;
		if (
			data instanceof MaterialStandardData &&
			data.receiveScreenSpaceReflections === false
		) {
			material.userData.noScreenSSR = true;
		} else {
			delete material.userData.noScreenSSR;
		}
	}

	private assignScreenSSRToMaterial(material: THREE.Material): void {
		const eligible =
			this._screenSSREnabled &&
			material instanceof THREE.MeshStandardMaterial &&
			!(material instanceof GemMaterial) &&
			!(material instanceof SpecularGlossinessMaterial) &&
			!material.transparent &&
			material.userData.noScreenSSR !== true;
		const materialWithDefines = material as THREE.Material & {
			defines?: {[key: string]: string};
		};
		const specular = eligible && this._screenSSRSpecular;
		const present =
			materialWithDefines.defines !== undefined &&
			"SDV_SCREEN_SSR" in materialWithDefines.defines;
		const specularPresent =
			materialWithDefines.defines !== undefined &&
			"SDV_SCREEN_SSR_SPECULAR" in materialWithDefines.defines;
		const noRefine = eligible && this._screenSSRNoRefine;
		const noRefinePresent =
			materialWithDefines.defines !== undefined &&
			"SDV_SCREEN_SSR_NO_REFINE" in materialWithDefines.defines;
		const screenTracer = eligible && this._screenSSRScreenTracer;
		const screenTracerPresent =
			materialWithDefines.defines !== undefined &&
			"SDV_SCREEN_SSR_TRACER_SCREEN" in materialWithDefines.defines;
		if (
			eligible === present &&
			specular === specularPresent &&
			noRefine === noRefinePresent &&
			screenTracer === screenTracerPresent
		)
			return;
		materialWithDefines.defines ??= {};
		if (eligible) {
			materialWithDefines.defines["SDV_SCREEN_SSR"] = "";
		} else {
			delete materialWithDefines.defines["SDV_SCREEN_SSR"];
		}
		if (specular) {
			materialWithDefines.defines["SDV_SCREEN_SSR_SPECULAR"] = "";
		} else {
			delete materialWithDefines.defines["SDV_SCREEN_SSR_SPECULAR"];
		}
		if (noRefine) {
			materialWithDefines.defines["SDV_SCREEN_SSR_NO_REFINE"] = "";
		} else {
			delete materialWithDefines.defines["SDV_SCREEN_SSR_NO_REFINE"];
		}
		if (screenTracer) {
			materialWithDefines.defines["SDV_SCREEN_SSR_TRACER_SCREEN"] = "";
		} else {
			delete materialWithDefines.defines["SDV_SCREEN_SSR_TRACER_SCREEN"];
		}
		material.needsUpdate = true;
	}

	/**
	 * Replaces the environment reflection by the reflection of the previous
	 * frame where the reflected ray hits the depth of that frame. Everything
	 * is guarded by SDV_SCREEN_SSR.
	 */
	private patchScreenSpaceReflections(
		shader: THREE.WebGLProgramParametersWithUniforms,
	): void {
		if (shader.fragmentShader.includes("sdvSSRColorMap")) return;
		for (const [name, uniform] of Object.entries(this._screenSSRUniforms))
			shader.uniforms[name] ??= uniform;
		shader.fragmentShader = shader.fragmentShader
			.replace(
				"#include <common>",
				`#include <common>
#ifdef SDV_SCREEN_SSR
uniform sampler2D sdvSSRColorMap;
uniform sampler2D sdvSSRDepthMap;
uniform mat4 sdvSSRViewToPrevClip;
uniform mat4 sdvSSRViewToPrevView;
uniform vec3 sdvSSRPrevCamera;
uniform vec4 sdvSSRParams;
uniform float sdvSSRSteps;
uniform float sdvSSRValid;
uniform float sdvSSRNoise;

// distance along the view axis of the previous frame, -1 for the background
float sdvSSRSceneDistance( const in vec2 uv ) {
	float depth = textureLod( sdvSSRDepthMap, uv, 0.0 ).r;
	if ( depth >= 1.0 ) return -1.0;
	float near = sdvSSRPrevCamera.x;
	float far = sdvSSRPrevCamera.y;
	if ( sdvSSRPrevCamera.z > 0.5 ) return near + depth * ( far - near );
	return ( near * far ) / ( far - depth * ( far - near ) );
}

// how far the point lies behind the depth of the previous frame, and where
vec3 sdvSSRProbe( const in vec3 position ) {
	vec4 clip = sdvSSRViewToPrevClip * vec4( position, 1.0 );
	if ( clip.w <= 0.0 ) return vec3( -1.0, -1.0, -1e10 );
	vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
	if ( uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 ) return vec3( uv, -1e10 );
	float sceneDistance = sdvSSRSceneDistance( uv );
	if ( sceneDistance < 0.0 ) return vec3( uv, -1e9 );
	float rayDistance = - ( sdvSSRViewToPrevView * vec4( position, 1.0 ) ).z;
	return vec3( uv, rayDistance - sceneDistance );
}

// how far above the surface a ray starts, so that it does not hit it
#ifdef SDV_SCREEN_SSR_TRACER_SCREEN
// the tolerance is wide here, so the start follows the length of the ray;
// a larger offset loses the reflections of nearby geometry
#define SDV_SSR_ORIGIN_OFFSET ( 0.0005 * sdvSSRParams.z )
#else
#define SDV_SSR_ORIGIN_OFFSET ( 0.1 * sdvSSRParams.w )
#endif

// rgb: the color of the previous frame at the hit, a: the weight of the hit
#ifdef SDV_SCREEN_SSR_TRACER_SCREEN
// tracer "screen" (SS-10730): the ray of length sdvSSRParams.z, cut at the
// near plane and at the screen border, is sampled in even steps on the
// screen. A sample is a hit when the ray lies behind the depth of the
// previous frame by less than sdvSSRParams.w; the hit is then placed between
// the last sample in front of the surface and this one.
vec4 sdvSSRTrace( const in vec3 origin, const in vec3 direction ) {
	float rayLength = sdvSSRParams.z;
	float tolerance = sdvSSRParams.w;
	vec3 start = ( sdvSSRViewToPrevView * vec4( origin, 1.0 ) ).xyz;
	vec3 along = ( sdvSSRViewToPrevView * vec4( direction, 0.0 ) ).xyz;
	float near = sdvSSRPrevCamera.x;
	// distances along the view axis of the previous frame
	float z0 = - start.z;
	if ( z0 <= near ) return vec4( 0.0 );
	float z1 = z0 - along.z * rayLength;
	if ( z1 < near ) {
		rayLength *= 0.999 * ( z0 - near ) / ( z0 - z1 );
		z1 = z0 - along.z * rayLength;
	}
	vec4 clip0 = sdvSSRViewToPrevClip * vec4( origin, 1.0 );
	vec4 clip1 = sdvSSRViewToPrevClip * vec4( origin + direction * rayLength, 1.0 );
	if ( clip0.w <= 0.0 || clip1.w <= 0.0 ) return vec4( 0.0 );
	// 1 / w changes linearly on the screen, so does the distance times 1 / w
	float k0 = 1.0 / clip0.w;
	float k1 = 1.0 / clip1.w;
	vec2 uv0 = clip0.xy * k0 * 0.5 + 0.5;
	vec2 uvStep = clip1.xy * k1 * 0.5 + 0.5 - uv0;
	// the share of the ray that lies on the screen
	float last = 1.0;
	if ( uvStep.x > 0.0 ) last = min( last, ( 1.0 - uv0.x ) / uvStep.x );
	else if ( uvStep.x < 0.0 ) last = min( last, - uv0.x / uvStep.x );
	if ( uvStep.y > 0.0 ) last = min( last, ( 1.0 - uv0.y ) / uvStep.y );
	else if ( uvStep.y < 0.0 ) last = min( last, - uv0.y / uvStep.y );
	if ( last <= 0.0 ) return vec4( 0.0 );
	// interleaved gradient noise, shifted every frame
	float jitter = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) + sdvSSRNoise );
	bool previousInFront = false;
	float previousS = 0.0;
	float previousBehind = 0.0;
	for ( int i = 0; i < 64; i ++ ) {
		if ( float( i ) >= sdvSSRSteps ) break;
		float s = ( float( i ) + jitter ) / sdvSSRSteps * last;
		vec2 uv = uv0 + uvStep * s;
		float sceneDistance = sdvSSRSceneDistance( uv );
		if ( sceneDistance < 0.0 ) {
			previousInFront = false;
			continue;
		}
		float behind = mix( z0 * k0, z1 * k1, s ) / mix( k0, k1, s ) - sceneDistance;
		if ( behind > 0.0 && behind < tolerance ) {
			if ( previousInFront ) uv = uv0 + uvStep * mix( previousS, s, previousBehind / ( previousBehind - behind ) );
			vec2 edge = smoothstep( vec2( 0.0 ), vec2( 0.05 ), uv ) * smoothstep( vec2( 0.0 ), vec2( 0.05 ), 1.0 - uv );
			return vec4( textureLod( sdvSSRColorMap, uv, 0.0 ).rgb, edge.x * edge.y );
		}
		previousInFront = behind <= 0.0;
		previousS = s;
		previousBehind = behind;
	}
	return vec4( 0.0 );
}
#else
vec4 sdvSSRTrace( const in vec3 origin, const in vec3 direction ) {
	float stepLength = sdvSSRParams.z / sdvSSRSteps;
	float thickness = sdvSSRParams.w;
	// interleaved gradient noise, shifted every frame
	float jitter = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) + sdvSSRNoise );
	float previousT = 0.0;
	for ( int i = 0; i < 64; i ++ ) {
		if ( float( i ) >= sdvSSRSteps ) break;
		float t = ( float( i ) + jitter ) * stepLength;
		vec3 probe = sdvSSRProbe( origin + direction * t );
		if ( probe.z < -1e9 ) break;
		if ( probe.z > 0.0 && probe.z < thickness ) {
			float b = t;
#ifndef SDV_SCREEN_SSR_NO_REFINE
			// refine between the last step in front and this step
			float a = previousT;
			for ( int j = 0; j < 5; j ++ ) {
				float m = 0.5 * ( a + b );
				vec3 mid = sdvSSRProbe( origin + direction * m );
				if ( mid.z > 0.0 && mid.z < thickness ) {
					b = m;
					probe = mid;
				} else {
					a = m;
				}
			}
#endif
			// SDV_SCREEN_SSR_NO_REFINE (SSR property refineHits false): the
			// color at this step, a little behind the surface (SS-10692)
			vec2 uv = probe.xy;
			vec2 edge = smoothstep( vec2( 0.0 ), vec2( 0.05 ), uv ) * smoothstep( vec2( 0.0 ), vec2( 0.05 ), 1.0 - uv );
			float weight = edge.x * edge.y * ( 1.0 - smoothstep( 0.75, 1.0, b / sdvSSRParams.z ) );
			return vec4( textureLod( sdvSSRColorMap, uv, 0.0 ).rgb, weight );
		}
		previousT = t;
	}
	return vec4( 0.0 );
}
#endif

#ifdef SDV_SCREEN_SSR_SPECULAR
// compositing "specular": the reflection of this pixel, applied to the
// indirect specular light after all lights
vec3 sdvSSRSpecularColor = vec3( 0.0 );
vec3 sdvSSRSpecularBRDF = vec3( 0.0 );
float sdvSSRSpecularWeight = 0.0;
#endif
#endif`,
			)
			.replace(
				"#include <lights_fragment_maps>",
				`#include <lights_fragment_maps>
#if defined( SDV_SCREEN_SSR ) && defined( STANDARD ) && defined( RE_IndirectSpecular )
#ifdef SDV_SCREEN_SSR_SPECULAR
// compositing "specular" (SS-10654), weighted like the reference renderer:
// the base roughness decides, every hit counts fully, surfaces that face the
// camera get no reflection, and the reflections fade towards the screen edges
if ( sdvSSRValid > 0.5 && metalnessFactor > 0.5 && roughnessFactor < sdvSSRParams.y ) {
	vec2 sdvSSRScreen = gl_FragCoord.xy / vec2( textureSize( sdvSSRColorMap, 0 ) );
	float sdvSSRBorder = max( 0.0, min( min( 1.0 - sdvSSRScreen.x, 1.0 - sdvSSRScreen.y ), min( sdvSSRScreen.x, sdvSSRScreen.y ) ) );
	float sdvSSRWeight = sdvSSRParams.x * ( 1.0 - clamp( 0.3 * material.roughness, 0.0, 1.0 ) )
		* clamp( 3.8 - 4.0 * dot( geometryViewDir, normal ), 0.0, 1.0 )
		* pow( clamp( sdvSSRBorder * sdvSSRBorder / 0.101, 0.0, 1.0 ), 0.3 );
	vec3 sdvSSRBRDF = EnvironmentBRDF( geometryNormal, geometryViewDir, material.specularColorBlended, material.specularF90, material.roughness );
	if ( length( sdvSSRBRDF ) * sdvSSRWeight > 0.01 ) {
		vec3 sdvSSRDirection = normalize( reflect( - geometryViewDir, geometryNormal ) );
		// start a little above the surface, so the ray does not hit it
		vec3 sdvSSROrigin = geometryPosition + geometryNormal * SDV_SSR_ORIGIN_OFFSET;
		vec4 sdvSSRHit = sdvSSRTrace( sdvSSROrigin, sdvSSRDirection );
		sdvSSRSpecularColor = sdvSSRHit.rgb;
		sdvSSRSpecularBRDF = sdvSSRBRDF;
		sdvSSRSpecularWeight = clamp( sdvSSRWeight, 0.0, 1.0 ) * step( 0.0001, sdvSSRHit.a );
	}
}
#else
if ( sdvSSRValid > 0.5 && metalnessFactor > 0.5 && material.roughness < sdvSSRParams.y ) {
	vec3 sdvSSRDirection = normalize( reflect( - geometryViewDir, geometryNormal ) );
	// start a little above the surface, so the ray does not hit it
	vec3 sdvSSROrigin = geometryPosition + geometryNormal * SDV_SSR_ORIGIN_OFFSET;
	vec4 sdvSSRHit = sdvSSRTrace( sdvSSROrigin, sdvSSRDirection );
	float sdvSSRWeight = clamp( sdvSSRHit.a * sdvSSRParams.x, 0.0, 1.0 ) * ( 1.0 - smoothstep( 0.5 * sdvSSRParams.y, sdvSSRParams.y, material.roughness ) );
	radiance = mix( radiance, sdvSSRHit.rgb, sdvSSRWeight );
}
#endif
#endif`,
			)
			.replace(
				"#include <lights_fragment_end>",
				`#include <lights_fragment_end>
#if defined( SDV_SCREEN_SSR ) && defined( SDV_SCREEN_SSR_SPECULAR ) && defined( STANDARD ) && defined( RE_IndirectSpecular )
// compositing "specular": the reflection replaces the whole indirect
// specular light (with its multiple scattering), clamped to 1
reflectedLight.indirectSpecular = mix( reflectedLight.indirectSpecular, saturate( sdvSSRSpecularBRDF * sdvSSRSpecularColor ), sdvSSRSpecularWeight );
#endif`,
			);
	}

	/**
	 * Puts the PCSS kernel into the program of the material (SDV_SOFT_SHADOWS)
	 * only while softShadows is on and the shadow filter is "smooth"
	 * (SS-10683), and the one-read lookup (SDV_HARD_SHADOWS) while the shadow
	 * filter is "hard" (SS-10690). The defines are part of the program key,
	 * so every state has its own programs.
	 */
	private assignSoftShadowsToMaterial(
		material: THREE.Material,
		bump = false,
	): void {
		const materialWithDefines = material as THREE.Material & {
			defines?: {[key: string]: string};
		};
		const enabled = this._renderingEngine.pcssShadows;
		const hard = this._renderingEngine.shadowFilter === "hard";
		const present =
			materialWithDefines.defines !== undefined &&
			"SDV_SOFT_SHADOWS" in materialWithDefines.defines;
		const hardPresent =
			materialWithDefines.defines !== undefined &&
			"SDV_HARD_SHADOWS" in materialWithDefines.defines;
		if (enabled === present && hard === hardPresent) return;
		materialWithDefines.defines ??= {};
		if (enabled) materialWithDefines.defines["SDV_SOFT_SHADOWS"] = "";
		else delete materialWithDefines.defines["SDV_SOFT_SHADOWS"];
		if (hard) materialWithDefines.defines["SDV_HARD_SHADOWS"] = "";
		else delete materialWithDefines.defines["SDV_HARD_SHADOWS"];
		// a material that was not compiled yet needs no new version
		if (bump) material.needsUpdate = true;
	}

	/**
	 * Applies the softShadows setting to every cached material.
	 *
	 * @returns whether a program has to be rebuilt
	 */
	public applySoftShadows(): boolean {
		const soft = this._renderingEngine.pcssShadows;
		const hard = this._renderingEngine.shadowFilter === "hard";
		if (
			this._softShadowsApplied === soft &&
			this._hardShadowsApplied === hard
		)
			return false;
		this._softShadowsApplied = soft;
		this._hardShadowsApplied = hard;
		for (const cacheKey in this._materialCache)
			this.assignSoftShadowsToMaterial(
				this._materialCache[cacheKey].material,
				true,
			);
		return true;
	}

	private assignScreenAOToMaterial(material: THREE.Material): void {
		this.assignScreenSSRToMaterial(material);
		const eligible =
			this._screenAOEnabled &&
			(material instanceof THREE.MeshStandardMaterial ||
				material instanceof THREE.MeshLambertMaterial ||
				material instanceof THREE.MeshPhongMaterial) &&
			!(material instanceof GemMaterial) &&
			!material.transparent;
		const materialWithDefines = material as THREE.Material & {
			defines?: {[key: string]: string};
		};
		const uniformSpecular = eligible && this._screenAOUniformSpecular;
		const present =
			materialWithDefines.defines !== undefined &&
			"SDV_SCREEN_AO" in materialWithDefines.defines;
		const uniformSpecularPresent =
			materialWithDefines.defines !== undefined &&
			"SDV_SCREEN_AO_UNIFORM_SPECULAR" in materialWithDefines.defines;
		if (eligible === present && uniformSpecular === uniformSpecularPresent)
			return;
		materialWithDefines.defines ??= {};
		if (eligible) {
			materialWithDefines.defines["SDV_SCREEN_AO"] = "";
		} else {
			delete materialWithDefines.defines["SDV_SCREEN_AO"];
		}
		if (uniformSpecular) {
			materialWithDefines.defines["SDV_SCREEN_AO_UNIFORM_SPECULAR"] = "";
		} else {
			delete materialWithDefines.defines[
				"SDV_SCREEN_AO_UNIFORM_SPECULAR"
			];
		}
		material.needsUpdate = true;
	}

	/**
	 * Multiplies the indirect light by the screen space ambient occlusion.
	 * Everything is guarded by SDV_SCREEN_AO, and replacing an include that
	 * the shader does not contain is a no-op.
	 */
	private patchScreenSpaceAmbientOcclusion(
		shader: THREE.WebGLProgramParametersWithUniforms,
	): void {
		// the reflections are patched by the same hooks
		this.patchScreenSpaceReflections(shader);
		// a tracked clone can reach this through the loader hook of its source
		// and through its own hook
		if (shader.fragmentShader.includes("sdvScreenAOMap")) return;
		shader.uniforms.sdvScreenAOMap ??=
			this._screenAOUniforms.sdvScreenAOMap;
		shader.uniforms.sdvScreenAOPower ??=
			this._screenAOUniforms.sdvScreenAOPower;
		shader.uniforms.sdvScreenAOColor ??=
			this._screenAOUniforms.sdvScreenAOColor;
		shader.vertexShader = shader.vertexShader
			.replace(
				"#include <common>",
				"#include <common>\n#ifdef SDV_SCREEN_AO\nvarying vec4 vSdvScreenAOPosition;\n#endif",
			)
			.replace(
				"#include <project_vertex>",
				"#include <project_vertex>\n#ifdef SDV_SCREEN_AO\nvSdvScreenAOPosition = gl_Position;\n#endif",
			);
		shader.fragmentShader = shader.fragmentShader
			.replace(
				"#include <common>",
				`#include <common>
#ifdef SDV_SCREEN_AO
varying vec4 vSdvScreenAOPosition;
uniform sampler2D sdvScreenAOMap;
uniform float sdvScreenAOPower;
uniform vec3 sdvScreenAOColor;
#endif`,
			)
			.replace(
				"#include <aomap_fragment>",
				`#include <aomap_fragment>
#ifdef SDV_SCREEN_AO
{
	vec2 sdvAOUv = vSdvScreenAOPosition.xy / vSdvScreenAOPosition.w * 0.5 + 0.5;
	float sdvAO = pow( clamp( textureLod( sdvScreenAOMap, sdvAOUv, 0.0 ).a, 0.0, 1.0 ), sdvScreenAOPower );
	reflectedLight.indirectDiffuse *= mix( sdvScreenAOColor, vec3( 1.0 ), sdvAO );
	#if defined( USE_CLEARCOAT )
		clearcoatSpecularIndirect *= sdvAO;
	#endif
	#if defined( USE_SHEEN )
		sheenSpecularIndirect *= sdvAO;
	#endif
	#if defined( USE_ENVMAP ) && defined( STANDARD )
		#ifdef SDV_SCREEN_AO_UNIFORM_SPECULAR
			reflectedLight.indirectSpecular *= sdvAO;
		#else
			float sdvDotNV = saturate( dot( geometryNormal, geometryViewDir ) );
			reflectedLight.indirectSpecular *= computeSpecularOcclusion( sdvDotNV, sdvAO, material.roughness );
		#endif
	#endif
}
#endif`,
			);
	}

	public assignDefaultMaterial() {
		const batches: ThreeJsMaterialTypes[] = [];
		// copy cannot change the class: entries whose standard or physical
		// class no longer fits the default data are rebuilt instead. GPU
		// instance materials are not reloaded by a scene update; they keep
		// their class and are copied in place.
		const physical = this.usesPhysicalClass(null);
		const rebuild: string[] = [];
		for (const cacheKey in this._materialCache) {
			if (this._materialCache[cacheKey].materialData === null) {
				const material = this._materialCache[cacheKey].material;
				// A highlight material of a GPU instance group is its own
				// effect material, not the default one.
				if (material.userData.highlightOverride === true) continue;
				if (
					this.isStandardOrPhysical(material) &&
					material instanceof THREE.MeshPhysicalMaterial !==
						physical &&
					!cacheKey.startsWith("gpu-instance/")
				) {
					rebuild.push(cacheKey);
					continue;
				}
				// copy replaces userData and the shading properties. A batch
				// keeps a white color so the per-instance tint is the color,
				// and it keeps the shadow hook copy does not carry over.
				const batch = material.userData.materialBatch === true;
				const compile = material.onBeforeCompile;
				const trackedKey = material.userData.cacheKey;
				const shader = material.userData.shader;
				// the source ids tell GeometryLoader.isMaterialReplaced
				// that the mesh still shows the default material
				const {SDid, SDversion} = material.userData;
				const {properties, mapCount} = this.getMaterialProperties(
					this._defaultMaterialData,
					GEOMETRY_MATERIAL_TYPE.MESH,
					this._materialCache[cacheKey].materialSettings,
				);
				this.maxMapCount = Math.max(this.maxMapCount, mapCount);
				if (material instanceof THREE.MeshBasicMaterial) {
					material.copy(new THREE.MeshBasicMaterial(properties));
				} else if (material instanceof THREE.MeshPhongMaterial) {
					material.copy(new THREE.MeshPhongMaterial(properties));
				} else if (material instanceof THREE.MeshLambertMaterial) {
					material.copy(
						new THREE.MeshLambertMaterial(
							properties as THREE.MeshLambertMaterialParameters,
						),
					);
				} else if (material instanceof SpecularGlossinessMaterial) {
					material.copy(new SpecularGlossinessMaterial(properties));
				} else if (material instanceof THREE.MeshPhysicalMaterial) {
					material.copy(new THREE.MeshPhysicalMaterial(properties));
				} else {
					material.copy(new THREE.MeshStandardMaterial(properties));
				}
				this.assignEnvironmentMapPbrModeToMaterial(
					material,
					this._environmentMapPbrMode,
				);
				// copy replaced userData, which held the exclusion flag
				this.markScreenSSRExclusion(material, null);
				this.assignScreenAOToMaterial(material);
				this.assignSoftShadowsToMaterial(material);
				material.needsUpdate = true;
				material.userData.SDid = SDid;
				material.userData.SDversion = SDversion;
				// the material cache, isDropped and the AO normal pass find the material by it
				if (typeof trackedKey === "string")
					material.userData.cacheKey = trackedKey;
				// copy takes the side of the default material. A derived back
				// or front material keeps its own side and is drawn only if
				// the default material shows that side.
				const pair = this._sidePairOf.get(material);
				if (pair) {
					const defaultSide = material.side;
					const isBack = material === pair.back;
					material.visible =
						defaultSide === THREE.DoubleSide ||
						defaultSide ===
							(isBack ? THREE.BackSide : THREE.FrontSide);
					material.side = isBack ? THREE.BackSide : THREE.FrontSide;
					continue;
				}
				if (!batch) continue;
				material.onBeforeCompile = compile;
				material.userData.materialBatch = true;
				if (shader) material.userData.shader = shader;
				if (
					"color" in material &&
					material.color instanceof THREE.Color
				)
					material.color.setRGB(1, 1, 1);
				batches.push(material);
			}
		}
		for (const material of batches)
			this._renderingEngine.materialBatchManager.syncBatchColors(
				material,
			);
		if (rebuild.length === 0) return;
		for (const cacheKey of rebuild) {
			// a derived back or front material may already be gone with
			// its source
			const entry = this._materialCache[cacheKey];
			if (!entry) continue;
			this._classSwitchedKeys.add(cacheKey);
			const pair = this._sidePairs.get(entry.material);
			if (pair) {
				this._classSwitchedKeys.add(pair.backKey);
				this._classSwitchedKeys.add(pair.frontKey);
			}
			this.removeSidePair(entry.material);
			entry.material.dispose();
			delete this._materialCache[cacheKey];
		}
		// the next update converts those meshes again with the new class
		this._sceneTree.root.updateVersion();
	}

	public assignDefaultPointMaterial() {
		for (const cacheKey in this._materialCache) {
			if (
				this._materialCache[cacheKey].material instanceof
					THREE.PointsMaterial &&
				this._materialCache[cacheKey].materialData === null
			) {
				const material: THREE.PointsMaterial = <THREE.PointsMaterial>(
					this._materialCache[cacheKey].material
				);
				const {properties, mapCount} = this.getMaterialProperties(
					this._defaultPointMaterialData,
					GEOMETRY_MATERIAL_TYPE.POINT,
					undefined,
				);
				this.maxMapCount = Math.max(this.maxMapCount, mapCount);
				material.copy(new THREE.PointsMaterial(properties));
				material.needsUpdate = true;
			}
		}
	}

	public assignEnvironmentMap(
		e: THREE.CubeTexture | THREE.Texture | null,
		type: ENVIRONMENT_MAP_TYPE,
	) {
		this._envMap = e;
		this._envMapType = type;
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			if (
				this._materialCache[cacheKey].material instanceof
					THREE.MeshPhysicalMaterial ||
				this._materialCache[cacheKey].material instanceof
					THREE.MeshStandardMaterial ||
				this._materialCache[cacheKey].material instanceof
					THREE.MeshBasicMaterial ||
				this._materialCache[cacheKey].material instanceof
					THREE.MeshLambertMaterial ||
				this._materialCache[cacheKey].material instanceof
					THREE.MeshPhongMaterial
			) {
				const material: ThreeJsMeshMaterialTypes = this._materialCache[
					cacheKey
				].material as ThreeJsMeshMaterialTypes;
				if (
					this._materialCache[cacheKey].materialData &&
					(this._materialCache[cacheKey].materialData instanceof
						MaterialStandardData ||
						this._materialCache[cacheKey].materialData instanceof
							MaterialGemData ||
						this._materialCache[cacheKey].materialData instanceof
							MaterialSpecularGlossinessData ||
						this._materialCache[cacheKey].materialData instanceof
							MaterialUnlitData ||
						this._materialCache[cacheKey].materialData instanceof
							MaterialLambertData ||
						this._materialCache[cacheKey].materialData instanceof
							MaterialPhongData) &&
					(<MaterialDataMeshTypes>(
						this._materialCache[cacheKey].materialData
					)).envMap !== undefined
				)
					continue;

				// gems on the gem map stay on it
				if (
					this.usesGemEnvMap(
						material,
						this._materialCache[cacheKey].materialData,
					)
				)
					continue;

				if (
					(this._materialCache[cacheKey].materialData instanceof
						MaterialUnlitData ||
						this._materialCache[cacheKey].materialData instanceof
							MaterialLambertData ||
						this._materialCache[cacheKey].materialData instanceof
							MaterialPhongData) &&
					this._renderingEngine.environmentMapForUnlitMaterials ===
						false
				)
					continue;

				material.envMap = e;
				material.needsUpdate = true;
				for (const d in material.defines) {
					if (d.startsWith("ENVMAP_TYPE_"))
						delete material.defines[d];
				}
				if (material.defines)
					material.defines[
						"ENVMAP_TYPE_" + this._envMapType.toUpperCase()
					] = "";

				this.assignEnvironmentMapRotation(
					this._renderingEngine.effectiveEnvironmentMapRotation,
				);
			}
		}
	}

	public assignEnvironmentMapForUnlitMaterials(toggle: boolean) {
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			if (
				this._materialCache[cacheKey].material instanceof
					THREE.MeshBasicMaterial ||
				this._materialCache[cacheKey].material instanceof
					THREE.MeshLambertMaterial ||
				this._materialCache[cacheKey].material instanceof
					THREE.MeshPhongMaterial
			) {
				const material:
					| THREE.MeshBasicMaterial
					| THREE.MeshLambertMaterial
					| THREE.MeshPhongMaterial = this._materialCache[cacheKey]
					.material as
					| THREE.MeshBasicMaterial
					| THREE.MeshLambertMaterial
					| THREE.MeshPhongMaterial;
				if (
					this._materialCache[cacheKey].materialData &&
					(this._materialCache[cacheKey].materialData instanceof
						MaterialUnlitData ||
						this._materialCache[cacheKey].materialData instanceof
							MaterialLambertData ||
						this._materialCache[cacheKey].materialData instanceof
							MaterialPhongData) &&
					(
						this._materialCache[cacheKey].materialData as
							| MaterialUnlitData
							| MaterialLambertData
							| MaterialPhongData
					).envMap !== undefined
				)
					continue;

				if (toggle) {
					material.envMap = this._envMap;
					material.needsUpdate = true;
					for (const d in material.defines) {
						if (d.startsWith("ENVMAP_TYPE_"))
							delete material.defines[d];
					}
					if (material.defines)
						material.defines[
							"ENVMAP_TYPE_" + this._envMapType.toUpperCase()
						] = "";
				} else {
					material.envMap = null;
					material.needsUpdate = true;
				}
			}
		}
	}

	public assignEnvironmentMapAnalyticDfg(value: boolean) {
		this._environmentMapAnalyticDfg = value;
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			this.assignEnvironmentMapPbrModeToMaterial(
				this._materialCache[cacheKey].material,
				this._environmentMapPbrMode,
			);
		}
	}

	/**
	 * Whether the irradiance of .hdr maps is looked up mirrored in x (the
	 * legacy orientation). False while the three.js orientation is applied.
	 */
	public assignEnvironmentMapIrradianceMirror(value: boolean) {
		if (this._environmentMapIrradianceMirror === value) return;
		this._environmentMapIrradianceMirror = value;
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			this.assignEnvironmentMapPbrModeToMaterial(
				this._materialCache[cacheKey].material,
				this._environmentMapPbrMode,
			);
		}
	}

	public assignEnvironmentMapSquaredRoughnessBend(value: boolean) {
		this._environmentMapSquaredRoughnessBend = value;
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			this.assignEnvironmentMapPbrModeToMaterial(
				this._materialCache[cacheKey].material,
				this._environmentMapPbrMode,
			);
		}
	}

	public assignEnvironmentMapPbrMode(value: ENVIRONMENT_MAP_PBR_MODE) {
		this._environmentMapPbrMode = value;
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			this.assignEnvironmentMapPbrModeToMaterial(
				this._materialCache[cacheKey].material,
				value,
			);
		}
	}

	public assignPhysicalGemDispersion(value: boolean) {
		this._physicalGemDispersion = value;
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			this.assignPhysicalGemDispersionToMaterial(
				this._materialCache[cacheKey].material,
			);
		}
	}

	/**
	 * Replace a gem spherical normal map in all cached gem materials and
	 * their material data, e.g. after the map was captured again.
	 */
	public replaceGemNormalMap(
		oldTexture: THREE.Texture,
		newTexture: THREE.CubeTexture,
	) {
		for (const cacheKey in this._materialCache) {
			const entry = this._materialCache[cacheKey];
			if (
				entry.material instanceof GemMaterial &&
				entry.material.sphericalNormalMap === oldTexture
			)
				entry.material.sphericalNormalMap = newTexture;
			if (
				entry.materialData instanceof MaterialGemData &&
				<unknown>entry.materialData.sphericalNormalMap === oldTexture
			)
				(<unknown>entry.materialData.sphericalNormalMap) = newTexture;
		}
	}

	/** Remove the cached gem materials that show the given normal map. */
	public removeGemMaterialsWithMap(texture: THREE.Texture) {
		for (const cacheKey in this._materialCache) {
			const material = this._materialCache[cacheKey].material;
			if (
				material instanceof GemMaterial &&
				material.sphericalNormalMap === texture
			)
				this.removeFromMaterialCache(cacheKey);
		}
	}

	public assignPhysicalGemFresnel(value: boolean) {
		this._physicalGemFresnel = value;
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			this.assignGemLightSettingsToMaterial(
				this._materialCache[cacheKey].material,
			);
		}
	}

	public assignGemExitRefraction(value: GemExitRefraction) {
		this._gemExitRefraction = value;
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			this.assignGemLightSettingsToMaterial(
				this._materialCache[cacheKey].material,
			);
		}
	}

	public assignGemEnvironmentMapLookup(value: GemEnvironmentMapLookup) {
		this._gemEnvironmentMapLookup = value;
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			this.assignGemLightSettingsToMaterial(
				this._materialCache[cacheKey].material,
			);
		}
	}

	public assignGemDispersionMode(value: GemDispersionMode) {
		this._gemDispersionMode = value;
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			this.assignGemLightSettingsToMaterial(
				this._materialCache[cacheKey].material,
			);
		}
	}

	public assignGemExitPointSearch(value: GemExitPointSearch) {
		this._gemExitPointSearch = value;
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			this.assignGemLightSettingsToMaterial(
				this._materialCache[cacheKey].material,
			);
		}
	}

	public assignGemInternalLight(value: GemInternalLight) {
		this._gemInternalLight = value;
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			this.assignGemLightSettingsToMaterial(
				this._materialCache[cacheKey].material,
			);
		}
	}

	public assignGemSceneRefraction(value: boolean) {
		this._gemSceneRefraction = value;
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			this.assignGemLightSettingsToMaterial(
				this._materialCache[cacheKey].material,
			);
		}
	}

	public assignGemLighting(value: GemLighting) {
		this._gemLighting = value;
		this.programsChanged();
		for (const cacheKey in this._materialCache) {
			this.assignGemLightSettingsToMaterial(
				this._materialCache[cacheKey].material,
			);
		}
	}

	public assignGemEnvironmentMapIntensity(value: number) {
		this._gemEnvironmentMapIntensity = value;
		for (const cacheKey in this._materialCache) {
			this.assignGemLightSettingsToMaterial(
				this._materialCache[cacheKey].material,
			);
		}
	}

	public assignEnvironmentMapIntensity(value: number) {
		this._envMapIntensity = value;
		for (const cacheKey in this._materialCache) {
			if (
				this._materialCache[cacheKey].material instanceof
					THREE.MeshPhysicalMaterial ||
				this._materialCache[cacheKey].material instanceof
					THREE.MeshStandardMaterial
			) {
				const material:
					| THREE.MeshPhysicalMaterial
					| THREE.MeshStandardMaterial = this._materialCache[cacheKey]
					.material as
					| THREE.MeshPhysicalMaterial
					| THREE.MeshStandardMaterial;
				if (
					this._materialCache[cacheKey].materialData &&
					(this._materialCache[cacheKey].materialData instanceof
						MaterialStandardData ||
						this._materialCache[cacheKey].materialData instanceof
							MaterialGemData ||
						this._materialCache[cacheKey].materialData instanceof
							MaterialSpecularGlossinessData ||
						this._materialCache[cacheKey].materialData instanceof
							MaterialUnlitData) &&
					(<MaterialDataMeshTypes>(
						this._materialCache[cacheKey].materialData
					)).envMap !== undefined
				)
					continue;

				material.envMapIntensity = value;
				material.needsUpdate = true;
			}
		}
	}

	public assignEnvironmentMapRotation(value: quat) {
		// we switch the y and z axis to match the three.js coordinate system
		this._environmentMapRotationEuler = this.toEnvironmentEuler(value);
		this._renderingEngine.scene.backgroundRotation =
			this._environmentMapRotationEuler;

		for (const cacheKey in this._materialCache) {
			if (
				this._materialCache[cacheKey].material instanceof
					THREE.MeshPhysicalMaterial ||
				this._materialCache[cacheKey].material instanceof
					THREE.MeshStandardMaterial
			) {
				const material:
					| THREE.MeshPhysicalMaterial
					| THREE.MeshStandardMaterial = this._materialCache[cacheKey]
					.material as
					| THREE.MeshPhysicalMaterial
					| THREE.MeshStandardMaterial;
				// gems on the gem map keep the gem rotation
				if (
					this.usesGemEnvMap(
						material,
						this._materialCache[cacheKey].materialData,
					)
				)
					continue;
				// Gems take the rotation also with their own map, so that a stone
				// sees the environment in the same direction as the metal next to it.
				if (
					this._materialCache[cacheKey].materialData &&
					(this._materialCache[cacheKey].materialData instanceof
						MaterialStandardData ||
						this._materialCache[cacheKey].materialData instanceof
							MaterialSpecularGlossinessData ||
						this._materialCache[cacheKey].materialData instanceof
							MaterialUnlitData) &&
					(
						this._materialCache[cacheKey].materialData as
							| MaterialStandardData
							| MaterialSpecularGlossinessData
							| MaterialUnlitData
					).envMap !== undefined
				)
					continue;

				material.envMapRotation = this._environmentMapRotationEuler;
				material.needsUpdate = true;
			}
		}
	}

	/**
	 * Turns the rotation of the gem environment map (SS-10784). Only gems that
	 * show the gem map take it.
	 */
	public assignGemEnvironmentMapRotation(value: quat) {
		this._gemEnvMapRotationEuler = this.toEnvironmentEuler(value);
		for (const cacheKey in this._materialCache) {
			const entry = this._materialCache[cacheKey];
			if (!this.usesGemEnvMap(entry.material, entry.materialData))
				continue;
			(entry.material as GemMaterial).envMapRotation =
				this._gemEnvMapRotationEuler;
			entry.material.needsUpdate = true;
		}
	}

	/**
	 * Irradiance mirror of the gem environment map, see
	 * {@link assignEnvironmentMapIrradianceMirror}.
	 */
	public assignGemEnvironmentMapIrradianceMirror(value: boolean) {
		if (this._gemEnvMapIrradianceMirror === value) return;
		this._gemEnvMapIrradianceMirror = value;
		for (const cacheKey in this._materialCache) {
			const material = this._materialCache[cacheKey].material;
			if (!this._gemMapMaterials.has(material)) continue;
			this.assignIrradianceMirrorToMaterial(material);
		}
	}

	/**
	 * Gives the gems that have no environment map of their own a separate map
	 * (SS-10784). With `active` false they return to the map of the viewport.
	 */
	public assignGemEnvironmentMap(
		e: THREE.CubeTexture | THREE.Texture | null,
		type: ENVIRONMENT_MAP_TYPE,
		active: boolean,
	) {
		if (!active && !this._gemEnvMapActive) return;
		this._gemEnvMapActive = active;
		this._gemEnvMap = e;
		this._gemEnvMapType = type;
		for (const cacheKey in this._materialCache) {
			const entry = this._materialCache[cacheKey];
			if (!(entry.material instanceof GemMaterial)) continue;
			if (
				this.hasOwnEnvMap(
					entry.materialData ??
						this._cloneSourceData.get(entry.material) ??
						null,
				)
			)
				continue;
			if (active) {
				this.applyGemEnvMapToMaterial(entry.material);
			} else {
				this._gemMapMaterials.delete(entry.material);
				this.applyViewportEnvMapToMaterial(entry.material);
			}
			this.assignIrradianceMirrorToMaterial(entry.material);
		}
		this.programsChanged();
	}

	private hasOwnEnvMap(materialData: IMaterialAbstractData | null): boolean {
		return (
			!!materialData &&
			"envMap" in materialData &&
			(materialData as MaterialDataMeshTypes).envMap !== undefined
		);
	}

	/**
	 * Whether a material is drawn with the gem environment map: the gem map is
	 * set, and the material is a gem shader material without an environment
	 * map in its data (for a GPU instance clone without data: in the data of
	 * its source).
	 */
	private usesGemEnvMap(
		material: THREE.Material,
		materialData: IMaterialAbstractData | null,
	): boolean {
		return (
			this._gemEnvMapActive &&
			material instanceof GemMaterial &&
			!this.hasOwnEnvMap(
				materialData ?? this._cloneSourceData.get(material) ?? null,
			)
		);
	}

	private applyGemEnvMapToMaterial(material: GemMaterial): void {
		this._gemMapMaterials.add(material);
		material.envMap = this._gemEnvMap;
		material.defines ??= {};
		for (const d in material.defines) {
			if (d.startsWith("ENVMAP_TYPE_")) delete material.defines[d];
		}
		material.defines["ENVMAP_TYPE_" + this._gemEnvMapType.toUpperCase()] =
			"";
		material.envMapRotation = this._gemEnvMapRotationEuler;
		material.needsUpdate = true;
	}

	private applyViewportEnvMapToMaterial(material: GemMaterial): void {
		material.envMap = this._envMap;
		material.defines ??= {};
		for (const d in material.defines) {
			if (d.startsWith("ENVMAP_TYPE_")) delete material.defines[d];
		}
		material.defines["ENVMAP_TYPE_" + this._envMapType.toUpperCase()] = "";
		material.envMapRotation = this._environmentMapRotationEuler;
		material.needsUpdate = true;
	}

	/**
	 * The rotation of an environment map as the Euler angles of three.js: the
	 * y and z axis are switched to match its coordinate system.
	 */
	private toEnvironmentEuler(value: quat): THREE.Euler {
		const rotationMatrix = new THREE.Matrix4()
			.fromArray(
				mat4.fromQuat(
					mat4.create(),
					quat.fromValues(value[0], value[2], -value[1], value[3]),
				),
			)
			.transpose();
		return new THREE.Euler().setFromRotationMatrix(rotationMatrix);
	}

	public assignPointSize(p: number) {
		const height = this._renderingEngine.renderer
			? this._renderingEngine.renderer.getSize(new THREE.Vector2()).y
			: 1080;
		// SS-10785: the frames render at a fraction of the drawing buffer (the
		// render scale), the points shrink with them to keep their size on
		// screen
		const scale =
			this._renderingEngine.postProcessingManager?.renderScale ?? 1;
		const size = p * (height / 1080) * scale;
		if (height === this._height && size === this._pointSize) return;
		this._height = height;
		this._pointSize = size;

		for (const cacheKey in this._materialCache) {
			if (
				this._materialCache[cacheKey].material instanceof
				MultiPointsMaterial
			) {
				const material: MultiPointsMaterial = <MultiPointsMaterial>(
					this._materialCache[cacheKey].material
				);

				if (
					this._materialCache[cacheKey].material.userData
						.customPointSize_0Enabled &&
					this._materialCache[cacheKey].material.userData
						.customPointSize_0Enabled === true
				) {
					material.size_0 =
						this._pointSize *
						this._materialCache[cacheKey].material.userData
							.customPointSize_0;
				} else {
					material.size_0 = this._pointSize;
				}

				if (
					this._materialCache[cacheKey].material.userData
						.customPointSize_1Enabled &&
					this._materialCache[cacheKey].material.userData
						.customPointSize_1Enabled === true
				) {
					material.size_1 =
						this._pointSize *
						this._materialCache[cacheKey].material.userData
							.customPointSize_1;
				} else {
					material.size_1 = this._pointSize;
				}

				if (
					this._materialCache[cacheKey].material.userData
						.customPointSize_2Enabled &&
					this._materialCache[cacheKey].material.userData
						.customPointSize_2Enabled === true
				) {
					material.size_2 =
						this._pointSize *
						this._materialCache[cacheKey].material.userData
							.customPointSize_2;
				} else {
					material.size_2 = this._pointSize;
				}

				if (
					this._materialCache[cacheKey].material.userData
						.customPointSize_3Enabled &&
					this._materialCache[cacheKey].material.userData
						.customPointSize_3Enabled === true
				) {
					material.size_3 =
						this._pointSize *
						this._materialCache[cacheKey].material.userData
							.customPointSize_3;
				} else {
					material.size_3 = this._pointSize;
				}

				if (
					this._materialCache[cacheKey].material.userData
						.customPointSize_4Enabled &&
					this._materialCache[cacheKey].material.userData
						.customPointSize_4Enabled === true
				) {
					material.size_4 =
						this._pointSize *
						this._materialCache[cacheKey].material.userData
							.customPointSize_4;
				} else {
					material.size_4 = this._pointSize;
				}

				if (
					this._materialCache[cacheKey].material.userData
						.customPointSize_5Enabled &&
					this._materialCache[cacheKey].material.userData
						.customPointSize_5Enabled === true
				) {
					material.size_5 =
						this._pointSize *
						this._materialCache[cacheKey].material.userData
							.customPointSize_5;
				} else {
					material.size_5 = this._pointSize;
				}

				if (
					this._materialCache[cacheKey].material.userData
						.customPointSize_6Enabled &&
					this._materialCache[cacheKey].material.userData
						.customPointSize_6Enabled === true
				) {
					material.size_6 =
						this._pointSize *
						this._materialCache[cacheKey].material.userData
							.customPointSize_6;
				} else {
					material.size_6 = this._pointSize;
				}

				if (
					this._materialCache[cacheKey].material.userData
						.customPointSize_7Enabled &&
					this._materialCache[cacheKey].material.userData
						.customPointSize_7Enabled === true
				) {
					material.size_7 =
						this._pointSize *
						this._materialCache[cacheKey].material.userData
							.customPointSize_7;
				} else {
					material.size_7 = this._pointSize;
				}
			} else if (
				this._materialCache[cacheKey].material instanceof
				THREE.PointsMaterial
			) {
				const material: THREE.PointsMaterial = <THREE.PointsMaterial>(
					this._materialCache[cacheKey].material
				);

				if (
					this._materialCache[cacheKey].material.userData
						.customPointSizeEnabled &&
					this._materialCache[cacheKey].material.userData
						.customPointSizeEnabled === true
				) {
					material.size =
						this._pointSize *
						this._materialCache[cacheKey].material.userData
							.customPointSize;
				} else {
					material.size = this._pointSize;
				}
			}
		}
	}

	public cacheSize() {
		return Object.values(this._materialCache).filter(
			(entry) => entry.sidePair !== true,
		).length;
	}

	/**
	 * Adds the soft shadow uniforms and the screen space ambient occlusion
	 * patch to the shader of the material and keeps the compiled shader in
	 * `userData.shader` for {@link updateSoftShadow}.
	 */
	private attachCompileHook(material: THREE.Material): void {
		const before = material.onBeforeCompile;
		material.onBeforeCompile = (
			shader: THREE.WebGLProgramParametersWithUniforms,
			renderer: THREE.WebGLRenderer,
		) => {
			before(shader, renderer);
			// Only add uniforms once per shader program to improve performance
			if (!shader.uniforms.lightSizeUV) {
				shader.uniforms.lightSizeUV = {
					value: this._lightSizeUV,
				};
				shader.uniforms.blending = {value: this._blending};
				// shared by reference, the shading pass updates them
				shader.uniforms.sdvScreenAOMap =
					this._screenAOUniforms.sdvScreenAOMap;
				shader.uniforms.sdvScreenAOPower =
					this._screenAOUniforms.sdvScreenAOPower;
				shader.uniforms.sdvScreenAOColor =
					this._screenAOUniforms.sdvScreenAOColor;
			}
			this.patchScreenSpaceAmbientOcclusion(shader);
			material.userData.shader = shader;
		};
	}

	/**
	 * three.js draws a transparent double-sided material in two passes (back
	 * faces, then front faces) and flips `material.side` plus `needsUpdate`
	 * for each of them, which looks the material up again twice per draw.
	 * Such a mesh gets a fixed back and front material instead, in two
	 * geometry groups. The pair draws the same picture in the same order.
	 *
	 * Returns the pair `[back, front]` for a material that takes this path
	 * and the material itself for every other one. Only materials of this
	 * loader's cache qualify; the pair is cached next to its source.
	 *
	 * Materials with depth write off are left alone: they can be batched,
	 * and a mesh with an array material cannot. Transmission needs the extra
	 * back pass of the renderer, and a gem is drawn by its own shader.
	 */
	public renderMaterialFor(
		material: THREE.Material,
	): THREE.Material | THREE.Material[] {
		const pair = this._sidePairs.get(material);
		if (
			!material.transparent ||
			!material.depthWrite ||
			material.side !== THREE.DoubleSide ||
			material.forceSinglePass ||
			material instanceof GemMaterial ||
			((material as THREE.MeshPhysicalMaterial).transmission ?? 0) > 0
		)
			return material;
		const key = material.userData.cacheKey;
		const entry = typeof key === "string" ? this._materialCache[key] : null;
		if (!entry || entry.material !== material) return material;
		if (
			pair &&
			this._materialCache[pair.backKey]?.material === pair.back &&
			this._materialCache[pair.frontKey]?.material === pair.front
		)
			return [pair.back, pair.front];

		const create = (side: THREE.Side, suffix: string): THREE.Material => {
			// Material.clone() deep-copies userData through JSON, which would
			// serialize the textures of the compiled shader. Clone without it.
			const userData = material.userData;
			material.userData = {};
			let derived: THREE.Material;
			try {
				derived = material.clone();
			} finally {
				material.userData = userData;
			}
			derived.userData = {...userData, cacheKey: key + suffix};
			delete derived.userData.shader;
			derived.side = side;
			// copy resets the defines (environment map type, PBR mode)
			const defines = (material as {defines?: Record<string, string>})
				.defines;
			if (defines)
				(derived as {defines?: Record<string, string>}).defines = {
					...defines,
				};
			this.attachCompileHook(derived);
			this._materialCache[key + suffix] = {
				material: derived as ThreeJsMaterialTypes,
				materialData: entry.materialData,
				materialSettings: entry.materialSettings,
				sidePair: true,
			};
			return derived;
		};
		const created: SidePair = {
			source: material,
			back: create(THREE.BackSide, "#back"),
			front: create(THREE.FrontSide, "#front"),
			backKey: key + "#back",
			frontKey: key + "#front",
		};
		this._sidePairs.set(material, created);
		this._sidePairOf.set(created.back, created);
		this._sidePairOf.set(created.front, created);
		return [created.back, created.front];
	}

	/** The material a derived back or front material was made from. */
	public sourceMaterialOf(
		material: THREE.Material | THREE.Material[],
	): THREE.Material {
		const first = Array.isArray(material) ? material[0] : material;
		return this._sidePairOf.get(first)?.source ?? first;
	}

	private removeSidePair(source: THREE.Material): void {
		const pair = this._sidePairs.get(source);
		if (!pair) return;
		this._sidePairs.delete(source);
		for (const key of [pair.backKey, pair.frontKey]) {
			this._materialCache[key]?.material.dispose();
			delete this._materialCache[key];
		}
		pair.back.dispose();
		pair.front.dispose();
	}

	public createMaterial(
		type: GEOMETRY_MATERIAL_TYPE,
		incomingData: IMaterialAbstractData | GeometryData,
		materialData: IMaterialAbstractData | null,
		materialSettings?: MaterialSettings,
	) {
		const {properties, mapCount} = this.getMaterialProperties(
			materialData,
			type,
			materialSettings,
		);
		this.maxMapCount = Math.max(this.maxMapCount, mapCount);

		let material: ThreeJsMaterialTypes;
		if (type === GEOMETRY_MATERIAL_TYPE.POINT) {
			if (materialData instanceof MaterialMultiPointData) {
				material = new MultiPointsMaterial(properties);
			} else {
				material = new THREE.PointsMaterial(properties);
			}
		} else if (type === GEOMETRY_MATERIAL_TYPE.LINE) {
			material = new THREE.LineBasicMaterial(
				properties as THREE.LineBasicMaterialParameters,
			);
		} else {
			if (materialData instanceof MaterialUnlitData) {
				material = new THREE.MeshBasicMaterial(properties);
			} else {
				if (materialData instanceof MaterialShadowData) {
					material = new THREE.ShadowMaterial({
						opacity: properties.opacity,
						color: properties.color,
						transparent: true,
						depthWrite: false,
					});
				} else {
					if (this._materialOverrideType !== undefined) {
						if (
							this._materialOverrideType === MATERIAL_TYPE.UNLIT
						) {
							material = new THREE.MeshBasicMaterial(properties);
						} else if (
							this._materialOverrideType ===
							MATERIAL_TYPE.SPECULAR_GLOSSINESS
						) {
							material = new SpecularGlossinessMaterial(
								properties,
							);
						} else if (
							this._materialOverrideType === MATERIAL_TYPE.LAMBERT
						) {
							material = new THREE.MeshLambertMaterial(
								properties as THREE.MeshLambertMaterialParameters,
							);
						} else if (
							this._materialOverrideType === MATERIAL_TYPE.PHONG
						) {
							material = new THREE.MeshPhongMaterial(properties);
						} else {
							material = this.createStandardOrPhysical(
								materialData,
								properties,
							);
						}
					} else if (
						materialData instanceof MaterialSpecularGlossinessData
					) {
						material = new SpecularGlossinessMaterial(properties);
					} else if (materialData instanceof MaterialGemData) {
						material = new GemMaterial(properties);
					} else if (materialData instanceof MaterialLambertData) {
						material = new THREE.MeshLambertMaterial(
							properties as THREE.MeshLambertMaterialParameters,
						);
					} else if (materialData instanceof MaterialPhongData) {
						material = new THREE.MeshPhongMaterial(properties);
					} else {
						material = this.createStandardOrPhysical(
							materialData,
							properties,
						);
					}
				}
				this.attachCompileHook(material);
				// standard, physical, gem and specular-glossiness
				if (material instanceof THREE.MeshStandardMaterial) {
					material.defines ??= {};
					material.defines[
						"ENVMAP_TYPE_" + this._envMapType.toUpperCase()
					] = "";
					if (this.usesGemEnvMap(material, materialData))
						this.applyGemEnvMapToMaterial(material as GemMaterial);

					if (materialSettings && materialSettings.useVertexTangents)
						material.normalScale.y *= -1;
					if (
						materialSettings &&
						materialSettings.useVertexTangents &&
						material instanceof THREE.MeshPhysicalMaterial
					)
						material.clearcoatNormalScale.y *= -1;
					if (materialSettings && materialSettings.useFlatShading)
						material.flatShading = true;
				}
			}
		}

		if (materialSettings && materialSettings.useVertexColors)
			material.vertexColors = true;

		this.assignEnvironmentMapPbrModeToMaterial(
			material,
			this._environmentMapPbrMode,
		);
		this.assignPhysicalGemDispersionToMaterial(material);
		this.assignGemLightSettingsToMaterial(material);
		this.markScreenSSRExclusion(material, materialData);
		this.assignScreenAOToMaterial(material);
		this.assignSoftShadowsToMaterial(material);

		if (
			materialData instanceof MaterialStandardData ||
			materialData instanceof MaterialGemData ||
			materialData instanceof MaterialSpecularGlossinessData ||
			materialData instanceof MaterialUnlitData ||
			materialData instanceof MaterialLambertData ||
			materialData instanceof MaterialPhongData
		) {
			if (materialData.envMap !== undefined) {
				const envMapInput = (<MaterialDataMeshTypes>materialData)
					.envMap;
				if (envMapInput !== undefined) {
					const envMapResult =
						this._renderingEngine.environmentMapLoader.loadEnvMap(
							envMapInput,
						);
					envMapResult.map.then((envMap) => {
						for (const key in this._materialCache) {
							const entry = this._materialCache[key];
							if (entry.materialData !== materialData) continue;
							this.applyOwnedEnvMap(entry.material, envMap);
						}
					});
				}
			}
		}

		if (materialData)
			materialData.convertedObject[this._renderingEngine.id] = material;

		material.needsUpdate = true;

		if (material.userData) {
			material.userData.SDid = incomingData.id;
			material.userData.SDversion = incomingData.version;
		} else {
			material.userData = {
				SDid: incomingData.id,
				SDversion: incomingData.version,
			};
		}

		return material;
	}

	/**
	 * Whether a mesh material that would be physical before SS-10395 stays
	 * physical: standard data (or the default data for `null`) only when a
	 * physical feature is set. Other data under the "standard" override and
	 * everything under the "gem" override keep the physical class.
	 */
	private usesPhysicalClass(
		materialData: IMaterialAbstractData | null,
	): boolean {
		const data = materialData ?? this._defaultMaterialData;
		if (!(data instanceof MaterialStandardData)) return true;
		if (this._materialOverrideType === MATERIAL_TYPE.GEM) return true;
		return needsPhysicalMaterial(data);
	}

	private createStandardOrPhysical(
		materialData: IMaterialAbstractData | null,
		properties: ThreeJsMaterialParameterTypes,
	): THREE.MeshStandardMaterial {
		return this.usesPhysicalClass(materialData)
			? new THREE.MeshPhysicalMaterial(properties)
			: new THREE.MeshStandardMaterial(properties);
	}

	/**
	 * Whether the material was dropped because the default material changed
	 * between standard and physical, and not loaded again yet. A mesh that
	 * still shows it, or a copy of it such as a pulse effect, has to load
	 * its material again.
	 */
	public isDropped(material: THREE.Material): boolean {
		const key = material.userData.cacheKey;
		return (
			typeof key === "string" &&
			this._classSwitchedKeys.has(key) &&
			this._materialCache[key] === undefined
		);
	}

	/** A plain standard or physical material, not a gem or specular-glossiness. */
	private isStandardOrPhysical(material: THREE.Material): boolean {
		return (
			material instanceof THREE.MeshStandardMaterial &&
			!(material instanceof SpecularGlossinessMaterial) &&
			!(material instanceof GemMaterial)
		);
	}

	public emptyMaterialCache() {
		this._materialCache = {};
		this._sidePairs.clear();
		this._shaderProgramCache.clear();
		this._compiledShaderSignatures.clear();
	}

	public getMaterialProperties(
		materialData: IMaterialAbstractData | null,
		type: GEOMETRY_MATERIAL_TYPE,
		materialSettings?: MaterialSettings,
	): {
		properties: ThreeJsMaterialParameterTypes;
		mapCount: number;
	} {
		const generalProperties: ThreeJsMaterialParameterTypes = {};

		let mapCount = 0;

		// if no MaterialStandardData is provided, we return our default
		if (!materialData) {
			if (type === GEOMETRY_MATERIAL_TYPE.POINT) {
				return this.getMaterialProperties(
					this._defaultPointMaterialData,
					type,
					materialSettings,
				);
			} else if (type === GEOMETRY_MATERIAL_TYPE.LINE) {
				return this.getMaterialProperties(
					this._defaultLineMaterialData,
					type,
					materialSettings,
				);
			} else {
				if (
					materialSettings !== undefined &&
					materialSettings.useVertexColors
				) {
					const currentDefaultMaterialColor =
						this._defaultMaterialData.color;
					this._defaultMaterialData.color = "#d3d3d3";
					const properties = this.getMaterialProperties(
						this._defaultMaterialData,
						type,
						materialSettings,
					);
					this._defaultMaterialData.color =
						currentDefaultMaterialColor;
					return properties;
				} else {
					return this.getMaterialProperties(
						this._defaultMaterialData,
						type,
						materialSettings,
					);
				}
			}
		}

		/**
		 * We know evaluate properties that can be applied to all materials
		 */

		generalProperties.alphaTest = materialData.alphaCutoff;

		if (materialData.opacity !== undefined) {
			generalProperties.opacity = materialData.opacity;
			generalProperties.transparent = generalProperties.opacity < 1;
		}

		if (materialData.alphaMode === MATERIAL_ALPHA.BLEND) {
			generalProperties.transparent = true;
			generalProperties.depthWrite = false;
		} else if (!generalProperties.transparent) {
			generalProperties.transparent = false;
		}

		if (materialData.depthTest !== undefined) {
			generalProperties.depthTest = materialData.depthTest;
		}

		if (materialData.depthWrite !== undefined) {
			generalProperties.depthWrite = materialData.depthWrite;
		}

		if (materialData.transparent !== undefined) {
			generalProperties.transparent = materialData.transparent;
		}

		if (materialData.color !== undefined)
			generalProperties.color = this._renderingEngine.createThreeJsColor(
				materialData.color,
			);

		if (
			materialData.color === undefined &&
			materialData.map !== undefined &&
			materialData.map.color !== undefined
		)
			generalProperties.color = this._renderingEngine.createThreeJsColor(
				materialData.map.color,
			);

		if (
			materialData.color === undefined &&
			materialData.map !== undefined &&
			materialData.map.color === undefined &&
			!(
				materialSettings !== undefined &&
				materialSettings.useVertexColors
			)
		)
			generalProperties.color = this._renderingEngine.createThreeJsColor(
				this._renderingEngine.defaultMaterialColor,
			);

		if (
			materialSettings !== undefined &&
			materialSettings.useVertexColors &&
			(materialData.color ===
				this._converter.toHexColor(
					this._renderingEngine.defaultMaterialColor,
				) ||
				materialData.color + "ff" ===
					this._converter.toHexColor(
						this._renderingEngine.defaultMaterialColor,
					) ||
				materialData.color ===
					this._renderingEngine.defaultMaterialColor ||
				materialData.color ===
					this._renderingEngine.defaultMaterialColor + "ff" ||
				materialData.color === undefined)
		)
			generalProperties.color =
				this._renderingEngine.createThreeJsColor("#d3d3d3");

		if (materialData.side !== undefined)
			generalProperties.side =
				materialData.side === MATERIAL_SIDE.BACK
					? THREE.BackSide
					: materialData.side === MATERIAL_SIDE.FRONT
						? THREE.FrontSide
						: THREE.DoubleSide;

		/**
		 *
		 * First exit, lines ans points
		 *
		 */

		if (type === GEOMETRY_MATERIAL_TYPE.POINT) {
			if (materialData instanceof MaterialPointData) {
				const pointMaterialProperties: THREE.PointsMaterialParameters =
					generalProperties;

				pointMaterialProperties.size =
					materialData.size !== undefined
						? this._pointSize * materialData.size
						: this._pointSize;
				pointMaterialProperties.userData = {
					customPointSizeEnabled: materialData.size !== undefined,
					customPointSize: materialData.size,
				};
				pointMaterialProperties.sizeAttenuation =
					materialData.sizeAttenuation !== undefined
						? materialData.sizeAttenuation
						: true;

				if (materialData.map !== undefined) {
					pointMaterialProperties.map = this.createTexture(
						materialData.map,
					);
					mapCount++;
				}

				if (materialData.alphaMap !== undefined) {
					pointMaterialProperties.alphaMap = this.createTexture(
						materialData.alphaMap,
					);
					pointMaterialProperties.transparent = true;
					pointMaterialProperties.depthWrite = false;
					mapCount++;
				}
			} else if (materialData instanceof MaterialMultiPointData) {
				const multiPointMaterialProperties: MultiPointsMaterialParameters =
					generalProperties;

				if (materialData.materialIndexDataMap) {
					multiPointMaterialProperties.materialIndexDataTexture =
						this.createTexture(
							materialData.materialIndexDataMap,
						) as THREE.DataTexture;
				} else {
					multiPointMaterialProperties.materialIndexDataTexture =
						new THREE.DataTexture(
							new Uint8Array(
								multiPointMaterialProperties.materialIndexDataTextureSize ||
									1024,
							),
							multiPointMaterialProperties.materialIndexDataTextureSize ||
								1024,
							1,
							THREE.RedIntegerFormat,
							THREE.UnsignedIntType,
						);
					multiPointMaterialProperties.materialIndexDataTexture.internalFormat =
						"R32UI";
				}

				multiPointMaterialProperties.size_0 =
					materialData.size_0 !== undefined
						? this._pointSize * materialData.size_0
						: this._pointSize;
				multiPointMaterialProperties.size_1 =
					materialData.size_1 !== undefined
						? this._pointSize * materialData.size_1
						: this._pointSize;
				multiPointMaterialProperties.size_2 =
					materialData.size_2 !== undefined
						? this._pointSize * materialData.size_2
						: this._pointSize;
				multiPointMaterialProperties.size_3 =
					materialData.size_3 !== undefined
						? this._pointSize * materialData.size_3
						: this._pointSize;
				multiPointMaterialProperties.size_4 =
					materialData.size_4 !== undefined
						? this._pointSize * materialData.size_4
						: this._pointSize;
				multiPointMaterialProperties.size_5 =
					materialData.size_5 !== undefined
						? this._pointSize * materialData.size_5
						: this._pointSize;
				multiPointMaterialProperties.size_6 =
					materialData.size_6 !== undefined
						? this._pointSize * materialData.size_6
						: this._pointSize;
				multiPointMaterialProperties.size_7 =
					materialData.size_7 !== undefined
						? this._pointSize * materialData.size_7
						: this._pointSize;

				multiPointMaterialProperties.userData = {
					customPointSize_0Enabled: materialData.size_0 !== undefined,
					customPointSize_1Enabled: materialData.size_1 !== undefined,
					customPointSize_2Enabled: materialData.size_2 !== undefined,
					customPointSize_3Enabled: materialData.size_3 !== undefined,
					customPointSize_4Enabled: materialData.size_4 !== undefined,
					customPointSize_5Enabled: materialData.size_5 !== undefined,
					customPointSize_6Enabled: materialData.size_6 !== undefined,
					customPointSize_7Enabled: materialData.size_7 !== undefined,
					customPointSize_0: materialData.size_0,
					customPointSize_1: materialData.size_1,
					customPointSize_2: materialData.size_2,
					customPointSize_3: materialData.size_3,
					customPointSize_4: materialData.size_4,
					customPointSize_5: materialData.size_5,
					customPointSize_6: materialData.size_6,
					customPointSize_7: materialData.size_7,
				};

				multiPointMaterialProperties.sizeAttenuation_0 =
					materialData.sizeAttenuation_0 !== undefined
						? materialData.sizeAttenuation_0
						: false;
				multiPointMaterialProperties.sizeAttenuation_1 =
					materialData.sizeAttenuation_1 !== undefined
						? materialData.sizeAttenuation_1
						: false;
				multiPointMaterialProperties.sizeAttenuation_2 =
					materialData.sizeAttenuation_2 !== undefined
						? materialData.sizeAttenuation_2
						: false;
				multiPointMaterialProperties.sizeAttenuation_3 =
					materialData.sizeAttenuation_3 !== undefined
						? materialData.sizeAttenuation_3
						: false;
				multiPointMaterialProperties.sizeAttenuation_4 =
					materialData.sizeAttenuation_4 !== undefined
						? materialData.sizeAttenuation_4
						: false;
				multiPointMaterialProperties.sizeAttenuation_5 =
					materialData.sizeAttenuation_5 !== undefined
						? materialData.sizeAttenuation_5
						: false;
				multiPointMaterialProperties.sizeAttenuation_6 =
					materialData.sizeAttenuation_6 !== undefined
						? materialData.sizeAttenuation_6
						: false;
				multiPointMaterialProperties.sizeAttenuation_7 =
					materialData.sizeAttenuation_7 !== undefined
						? materialData.sizeAttenuation_7
						: false;

				if (materialData.map_0 !== undefined) {
					multiPointMaterialProperties.map_0 = this.createTexture(
						materialData.map_0,
					);
					multiPointMaterialProperties.map =
						multiPointMaterialProperties.map_0;
					mapCount++;
				}

				if (materialData.map_1 !== undefined) {
					multiPointMaterialProperties.map_1 = this.createTexture(
						materialData.map_1,
					);
					multiPointMaterialProperties.map =
						multiPointMaterialProperties.map_0;
					mapCount++;
				}

				if (materialData.map_2 !== undefined) {
					multiPointMaterialProperties.map_2 = this.createTexture(
						materialData.map_2,
					);
					multiPointMaterialProperties.map =
						multiPointMaterialProperties.map_0;
					mapCount++;
				}

				if (materialData.map_3 !== undefined) {
					multiPointMaterialProperties.map_3 = this.createTexture(
						materialData.map_3,
					);
					multiPointMaterialProperties.map =
						multiPointMaterialProperties.map_0;
					mapCount++;
				}

				if (materialData.map_4 !== undefined) {
					multiPointMaterialProperties.map_4 = this.createTexture(
						materialData.map_4,
					);
					multiPointMaterialProperties.map =
						multiPointMaterialProperties.map_0;
					mapCount++;
				}

				if (materialData.map_5 !== undefined) {
					multiPointMaterialProperties.map_5 = this.createTexture(
						materialData.map_5,
					);
					multiPointMaterialProperties.map =
						multiPointMaterialProperties.map_0;
					mapCount++;
				}

				if (materialData.map_6 !== undefined) {
					multiPointMaterialProperties.map_6 = this.createTexture(
						materialData.map_6,
					);
					multiPointMaterialProperties.map =
						multiPointMaterialProperties.map_0;
					mapCount++;
				}

				if (materialData.map_7 !== undefined) {
					multiPointMaterialProperties.map_7 = this.createTexture(
						materialData.map_7,
					);
					multiPointMaterialProperties.map =
						multiPointMaterialProperties.map_0;
					mapCount++;
				}

				if (materialData.alphaMap_0 !== undefined) {
					multiPointMaterialProperties.alphaMap_0 =
						this.createTexture(materialData.alphaMap_0);
					multiPointMaterialProperties.alphaMap =
						multiPointMaterialProperties.alphaMap_0;
					multiPointMaterialProperties.transparent = true;
					multiPointMaterialProperties.depthWrite = false;
					mapCount++;
				}

				if (materialData.alphaMap_1 !== undefined) {
					multiPointMaterialProperties.alphaMap_1 =
						this.createTexture(materialData.alphaMap_1);
					multiPointMaterialProperties.alphaMap =
						multiPointMaterialProperties.alphaMap_0;
					multiPointMaterialProperties.transparent = true;
					multiPointMaterialProperties.depthWrite = false;
					mapCount++;
				}

				if (materialData.alphaMap_2 !== undefined) {
					multiPointMaterialProperties.alphaMap_2 =
						this.createTexture(materialData.alphaMap_2);
					multiPointMaterialProperties.alphaMap =
						multiPointMaterialProperties.alphaMap_0;
					multiPointMaterialProperties.transparent = true;
					multiPointMaterialProperties.depthWrite = false;
					mapCount++;
				}

				if (materialData.alphaMap_3 !== undefined) {
					multiPointMaterialProperties.alphaMap_3 =
						this.createTexture(materialData.alphaMap_3);
					multiPointMaterialProperties.alphaMap =
						multiPointMaterialProperties.alphaMap_0;
					multiPointMaterialProperties.transparent = true;
					multiPointMaterialProperties.depthWrite = false;
					mapCount++;
				}

				if (materialData.alphaMap_4 !== undefined) {
					multiPointMaterialProperties.alphaMap_4 =
						this.createTexture(materialData.alphaMap_4);
					multiPointMaterialProperties.alphaMap =
						multiPointMaterialProperties.alphaMap_0;
					multiPointMaterialProperties.transparent = true;
					multiPointMaterialProperties.depthWrite = false;
					mapCount++;
				}

				if (materialData.alphaMap_5 !== undefined) {
					multiPointMaterialProperties.alphaMap_5 =
						this.createTexture(materialData.alphaMap_5);
					multiPointMaterialProperties.alphaMap =
						multiPointMaterialProperties.alphaMap_0;
					multiPointMaterialProperties.transparent = true;
					multiPointMaterialProperties.depthWrite = false;
					mapCount++;
				}

				if (materialData.alphaMap_6 !== undefined) {
					multiPointMaterialProperties.alphaMap_6 =
						this.createTexture(materialData.alphaMap_6);
					multiPointMaterialProperties.alphaMap =
						multiPointMaterialProperties.alphaMap_0;
					multiPointMaterialProperties.transparent = true;
					multiPointMaterialProperties.depthWrite = false;
					mapCount++;
				}

				if (materialData.alphaMap_7 !== undefined) {
					multiPointMaterialProperties.alphaMap_7 =
						this.createTexture(materialData.alphaMap_7);
					multiPointMaterialProperties.alphaMap =
						multiPointMaterialProperties.alphaMap_0;
					multiPointMaterialProperties.transparent = true;
					multiPointMaterialProperties.depthWrite = false;
					mapCount++;
				}

				if (materialData.color_0 !== undefined) {
					multiPointMaterialProperties.color_0 =
						this._renderingEngine.createThreeJsColor(
							materialData.color_0,
						);
				}

				if (materialData.color_1 !== undefined) {
					multiPointMaterialProperties.color_1 =
						this._renderingEngine.createThreeJsColor(
							materialData.color_1,
						);
				}

				if (materialData.color_2 !== undefined) {
					multiPointMaterialProperties.color_2 =
						this._renderingEngine.createThreeJsColor(
							materialData.color_2,
						);
				}

				if (materialData.color_3 !== undefined) {
					multiPointMaterialProperties.color_3 =
						this._renderingEngine.createThreeJsColor(
							materialData.color_3,
						);
				}

				if (materialData.color_4 !== undefined) {
					multiPointMaterialProperties.color_4 =
						this._renderingEngine.createThreeJsColor(
							materialData.color_4,
						);
				}

				if (materialData.color_5 !== undefined) {
					multiPointMaterialProperties.color_5 =
						this._renderingEngine.createThreeJsColor(
							materialData.color_5,
						);
				}

				if (materialData.color_6 !== undefined) {
					multiPointMaterialProperties.color_6 =
						this._renderingEngine.createThreeJsColor(
							materialData.color_6,
						);
				}

				if (materialData.color_7 !== undefined) {
					multiPointMaterialProperties.color_7 =
						this._renderingEngine.createThreeJsColor(
							materialData.color_7,
						);
				}
			} else {
				const pointMaterialProperties: THREE.PointsMaterialParameters =
					generalProperties;
				pointMaterialProperties.size = this._pointSize;
			}
			return {properties: generalProperties, mapCount};
		} else if (type === GEOMETRY_MATERIAL_TYPE.LINE) {
			return {properties: generalProperties, mapCount};
		}

		/**
		 *
		 * Second exit, the shadow material
		 *
		 */

		if (materialData instanceof MaterialShadowData)
			return {properties: generalProperties, mapCount};

		/**
		 * We know evaluate properties that can be applied to basic mesh materials (and the ones extending from them)
		 */

		const basicProperties:
			| MeshUnlitMaterialParameters
			| THREE.MeshPhysicalMaterialParameters
			| SpecularGlossinessMaterialParameters = generalProperties;

		if (materialData.alphaMap !== undefined) {
			basicProperties.alphaMap = this.createTexture(
				materialData.alphaMap,
			);
			basicProperties.transparent = true;
			basicProperties.depthWrite = false;
			mapCount++;
		}

		if (materialData.aoMap !== undefined) {
			basicProperties.aoMap = this.createTexture(materialData.aoMap);
			mapCount++;
		}

		if (materialData.aoMapIntensity !== undefined) {
			basicProperties.aoMapIntensity = materialData.aoMapIntensity;
		}

		if (materialData.map !== undefined) {
			basicProperties.map = this.createTexture(materialData.map);
			basicProperties.map.colorSpace = this._textureEncoding;
			mapCount++;
		}

		/**
		 *
		 * Third exit, the unlit material
		 *
		 */

		if (
			materialData instanceof MaterialUnlitData ||
			this._materialOverrideType === MATERIAL_TYPE.UNLIT ||
			this._materialOverrideType === MATERIAL_TYPE.LAMBERT ||
			this._materialOverrideType === MATERIAL_TYPE.PHONG
		)
			return {properties: basicProperties, mapCount};

		if (
			materialData instanceof MaterialPhongData &&
			this._materialOverrideType === undefined
		) {
			const phongProperties: THREE.MeshPhongMaterialParameters =
				basicProperties;

			phongProperties.shininess = materialData.shininess;

			if (materialData.specular !== undefined)
				phongProperties.specular =
					this._renderingEngine.createThreeJsColor(
						materialData.specular,
					);

			if (materialData.specularMap !== undefined) {
				phongProperties.specularMap = this.createTexture(
					materialData.specularMap,
				);
				mapCount++;
			}

			phongProperties.displacementBias = materialData.displacementBias;

			if (materialData.displacementMap !== undefined) {
				phongProperties.displacementMap = this.createTexture(
					materialData.displacementMap,
				);
				mapCount++;
			}

			phongProperties.displacementScale = materialData.displacementScale;

			phongProperties.reflectivity = materialData.reflectivity;

			return {properties: phongProperties, mapCount};
		}

		if (
			materialData instanceof MaterialLambertData &&
			this._materialOverrideType === undefined
		) {
			const lambertProperties: THREE.MeshLambertMaterialParameters =
				basicProperties as THREE.MeshLambertMaterialParameters;

			if (materialData.specularMap !== undefined) {
				lambertProperties.specularMap = this.createTexture(
					materialData.specularMap,
				);
				mapCount++;
			}

			lambertProperties.displacementBias = materialData.displacementBias;

			if (materialData.displacementMap !== undefined) {
				lambertProperties.displacementMap = this.createTexture(
					materialData.displacementMap,
				);
				mapCount++;
			}

			lambertProperties.displacementScale =
				materialData.displacementScale;

			lambertProperties.reflectivity = materialData.reflectivity;

			return {properties: lambertProperties, mapCount};
		}

		/**
		 * We know evaluate properties that can be applied to MeshPhysicalMaterials, SpecularGlossinessMaterials and GemMaterialParameters
		 */

		const standardProperties:
			| THREE.MeshPhysicalMaterialParameters
			| SpecularGlossinessMaterialParameters
			| GemMaterialParameters = basicProperties;

		if (materialData.shading !== undefined)
			standardProperties.flatShading = materialData.shading !== "smooth";

		if (materialData.bumpMap !== undefined) {
			standardProperties.bumpMap = this.createTexture(
				materialData.bumpMap,
			);
			mapCount++;
		}

		standardProperties.bumpScale = materialData.bumpScale;

		if (materialData.emissiveness !== undefined)
			standardProperties.emissive =
				this._renderingEngine.createThreeJsColor(
					materialData.emissiveness,
				);

		if (materialData.emissiveMap !== undefined) {
			standardProperties.emissiveMap = this.createTexture(
				materialData.emissiveMap,
			);
			standardProperties.emissiveMap.colorSpace = this._textureEncoding;
			mapCount++;
		}

		standardProperties.envMap = this._envMap;
		standardProperties.envMapIntensity = this._envMapIntensity;
		standardProperties.envMapRotation = this._environmentMapRotationEuler;

		if (materialData.normalMap !== undefined) {
			standardProperties.normalMap = this.createTexture(
				materialData.normalMap,
			);
			mapCount++;
		}

		if (materialData.normalScale !== undefined)
			standardProperties.normalScale = new THREE.Vector2(
				materialData.normalScale,
				-materialData.normalScale,
			);

		/**
		 *
		 * Fourth exit, the specular-glossiness material
		 *
		 */

		if (
			this._materialOverrideType === MATERIAL_TYPE.SPECULAR_GLOSSINESS &&
			!(materialData instanceof MaterialSpecularGlossinessData)
		)
			return {properties: standardProperties, mapCount};

		if (materialData instanceof MaterialSpecularGlossinessData) {
			const specularGlossinessProperties: SpecularGlossinessMaterialParameters =
				standardProperties;

			specularGlossinessProperties.specular =
				this._renderingEngine.createThreeJsColor(materialData.specular);
			specularGlossinessProperties.glossiness = materialData.glossiness;

			if (materialData.specularGlossinessMap !== undefined) {
				specularGlossinessProperties.specularMap2 = this.createTexture(
					materialData.specularGlossinessMap,
				);
				specularGlossinessProperties.specularMap2.colorSpace =
					THREE.SRGBColorSpace;
				specularGlossinessProperties.glossinessMap =
					specularGlossinessProperties.specularMap2;
				mapCount++;
			} else {
				if (materialData.specularMap !== undefined) {
					specularGlossinessProperties.specularMap2 =
						this.createTexture(materialData.specularMap);
					specularGlossinessProperties.specularMap2.colorSpace =
						THREE.SRGBColorSpace;
					mapCount++;
				}
				if (materialData.glossinessMap !== undefined) {
					specularGlossinessProperties.glossinessMap =
						this.createTexture(materialData.glossinessMap);
					mapCount++;
				}
			}

			return {properties: specularGlossinessProperties, mapCount};
		}

		/**
		 *
		 * Fourth exit, the gem material
		 *
		 */
		if (
			materialData instanceof MaterialGemData &&
			this._materialOverrideType === undefined
		) {
			const gemProperties: GemMaterialParameters = standardProperties;

			gemProperties.refractionIndex = materialData.refractionIndex;

			if (materialData.impurityMap !== undefined) {
				gemProperties.impurityMap = this.createTexture(
					materialData.impurityMap,
				);
				mapCount++;
			}

			gemProperties.impurityScale = materialData.impurityScale;

			if (materialData.colorTransferBegin !== undefined) {
				gemProperties.colorTransferBegin =
					this._renderingEngine.createThreeJsColor(
						materialData.colorTransferBegin,
					);
			}

			if (materialData.colorTransferEnd !== undefined) {
				gemProperties.colorTransferEnd =
					this._renderingEngine.createThreeJsColor(
						materialData.colorTransferEnd,
					);
			}

			if (materialData.attenuationColor !== undefined) {
				gemProperties.attenuationColor =
					this._renderingEngine.createThreeJsColor(
						materialData.attenuationColor,
					);
			}

			gemProperties.attenuationDistance =
				materialData.attenuationDistance;

			gemProperties.center = new THREE.Vector3(
				materialData.center[0],
				materialData.center[1],
				materialData.center[2],
			);

			gemProperties.tracingDepth = materialData.tracingDepth;

			gemProperties.radius = materialData.radius;

			gemProperties.sphericalNormalMap = <THREE.CubeTexture>(
				(<unknown>materialData.sphericalNormalMap)
			);

			gemProperties.gamma = materialData.gamma;

			gemProperties.contrast = materialData.contrast;

			gemProperties.brightness = materialData.brightness;

			gemProperties.dispersion = materialData.dispersion;

			gemProperties.tracingOpacity = materialData.tracingOpacity;

			gemProperties.roughness = 0;
			gemProperties.metalness = 1;

			gemProperties.transparent = true;
			gemProperties.opacity = 1.0;

			gemProperties.side = THREE.FrontSide;

			return {properties: gemProperties, mapCount};
		}

		/**
		 *
		 * the final exit, the MeshStandardMaterial or MeshPhysicalMaterial
		 *
		 */

		if (!(materialData instanceof MaterialStandardData))
			return {properties: standardProperties, mapCount};

		if (materialData.displacementMap !== undefined) {
			standardProperties.displacementMap = this.createTexture(
				materialData.displacementMap,
			);
			mapCount++;
		}

		standardProperties.displacementScale = materialData.displacementScale;

		standardProperties.displacementBias = materialData.displacementBias;

		standardProperties.metalness = materialData.metalness;
		standardProperties.roughness = materialData.roughness;

		if (materialData.metalnessRoughnessMap !== undefined) {
			standardProperties.metalnessMap = this.createTexture(
				materialData.metalnessRoughnessMap,
			);
			standardProperties.roughnessMap = standardProperties.metalnessMap;
			mapCount++;
		} else {
			if (materialData.metalnessMap !== undefined) {
				standardProperties.metalnessMap = this.createTexture(
					materialData.metalnessMap,
				);
				mapCount++;
			}
			if (materialData.roughnessMap !== undefined) {
				standardProperties.roughnessMap = this.createTexture(
					materialData.roughnessMap,
				);
				mapCount++;
			}
		}

		// drawn with MeshStandardMaterial: no physical keys, and no textures
		// for features three.js would not use
		if (!needsPhysicalMaterial(materialData))
			return {properties: standardProperties, mapCount};

		const meshPhysicalProperties: THREE.MeshPhysicalMaterialParameters =
			standardProperties;

		meshPhysicalProperties.clearcoat = materialData.clearcoat;

		if (materialData.clearcoatMap !== undefined) {
			meshPhysicalProperties.clearcoatMap = this.createTexture(
				materialData.clearcoatMap,
			);
			mapCount++;
		}

		if (materialData.clearcoatNormalMap !== undefined) {
			meshPhysicalProperties.clearcoatNormalMap = this.createTexture(
				materialData.clearcoatNormalMap,
			);
			mapCount++;
		}

		meshPhysicalProperties.clearcoatRoughness =
			materialData.clearcoatRoughness;

		if (materialData.clearcoatRoughnessMap !== undefined) {
			meshPhysicalProperties.clearcoatRoughnessMap = this.createTexture(
				materialData.clearcoatRoughnessMap,
			);
			mapCount++;
		}

		meshPhysicalProperties.ior = materialData.ior;

		meshPhysicalProperties.transmission = materialData.transmission;

		if (materialData.transmissionMap !== undefined) {
			meshPhysicalProperties.transmissionMap = this.createTexture(
				materialData.transmissionMap,
			);
			mapCount++;
		}

		(<THREE.MeshPhysicalMaterial>meshPhysicalProperties).thickness =
			materialData.thickness;

		if (materialData.thicknessMap !== undefined) {
			(<THREE.MeshPhysicalMaterial>meshPhysicalProperties).thicknessMap =
				this.createTexture(materialData.thicknessMap);
			mapCount++;
		}

		meshPhysicalProperties.attenuationDistance =
			materialData.attenuationDistance;
		meshPhysicalProperties.attenuationColor =
			this._renderingEngine.createThreeJsColor(
				materialData.attenuationColor,
			);

		meshPhysicalProperties.sheen = materialData.sheen;
		meshPhysicalProperties.sheenColor =
			this._renderingEngine.createThreeJsColor(materialData.sheenColor);
		meshPhysicalProperties.sheenRoughness = materialData.sheenRoughness;

		if (materialData.sheenColorMap !== undefined) {
			(<THREE.MeshPhysicalMaterial>meshPhysicalProperties).sheenColorMap =
				this.createTexture(materialData.sheenColorMap);
			mapCount++;
		}

		if (materialData.sheenRoughnessMap !== undefined) {
			(<THREE.MeshPhysicalMaterial>(
				meshPhysicalProperties
			)).sheenRoughnessMap = this.createTexture(
				materialData.sheenRoughnessMap,
			);
			mapCount++;
		}

		meshPhysicalProperties.specularIntensity =
			materialData.specularIntensity;

		if (materialData.specularIntensityMap !== undefined) {
			meshPhysicalProperties.specularIntensityMap = this.createTexture(
				materialData.specularIntensityMap,
			);
			mapCount++;
		}

		meshPhysicalProperties.specularColor =
			this._renderingEngine.createThreeJsColor(
				materialData.specularColor,
			);

		if (materialData.specularColorMap !== undefined) {
			meshPhysicalProperties.specularColorMap = this.createTexture(
				materialData.specularColorMap,
			);
			mapCount++;
		}

		return {properties: meshPhysicalProperties, mapCount};
	}

	public init(): void {}

	/**
	 * Get a shader signature based on properties that affect shader compilation.
	 * Materials with the same signature can share compiled shader programs.
	 */
	private getShaderSignature(
		type: GEOMETRY_MATERIAL_TYPE,
		materialData: IMaterialAbstractData | null,
		materialSettings: MaterialSettings | undefined,
		materialClass: string,
		envMapType: ENVIRONMENT_MAP_TYPE = this._envMapType,
	): string {
		// Use a simple string concatenation for better performance than JSON.stringify
		return `${type}_${materialData?.constructor.name || "default"}_${materialClass}_${this._materialOverrideType || "none"}_${materialSettings?.useVertexColors ? "vc" : ""}_${materialSettings?.useFlatShading ? "fs" : ""}_${materialSettings?.useMorphTargets ? "mt" : ""}_${envMapType}`;
	}

	/**
	 * Precompile shaders for a batch of materials to avoid runtime compilation costs.
	 * This should be called during initialization or loading phases.
	 */
	public precompileShaders(
		materials: THREE.Material[],
		scene: THREE.Scene,
		camera: THREE.Camera,
	): void {
		if (!this._renderingEngine.renderer) return;

		const compiler = this._renderingEngine.renderer;
		const dummyGeometry = new THREE.PlaneGeometry(1, 1);

		for (const material of materials) {
			// Skip if already compiled
			const signature = material.userData.shaderSignature;
			if (signature && this._compiledShaderSignatures.has(signature)) {
				continue;
			}

			const dummyMesh = new THREE.Mesh(dummyGeometry, material);
			scene.add(dummyMesh);
			compiler.compile(scene, camera);
			scene.remove(dummyMesh);

			if (signature) {
				this._compiledShaderSignatures.add(signature);
			}
		}

		dummyGeometry.dispose();
	}

	/**
	 * Create a material object with the provided material data.
	 *
	 * @param material the material data
	 * @param gemShapeKey for gem material data: the stone shape (normal map,
	 * center, radius) the data was just prepared for. Stones of different
	 * shapes that share one gem material data each get their own material.
	 * @returns the material object
	 */
	public load(
		incomingData: IMaterialAbstractData | GeometryData,
		materialSettings?: MaterialSettings,
		gemShapeKey?: string,
	): THREE.Material {
		let materialData: IMaterialAbstractData | null = null;
		if (!(incomingData instanceof GeometryData))
			materialData = incomingData;

		// evaluate which type of material properties we are constructing
		let type: GEOMETRY_MATERIAL_TYPE;
		if (materialSettings && materialSettings.mode === 0) {
			type = GEOMETRY_MATERIAL_TYPE.POINT;
		} else if (
			materialSettings &&
			(materialSettings.mode === 1 ||
				materialSettings.mode === 2 ||
				materialSettings.mode === 3)
		) {
			type = GEOMETRY_MATERIAL_TYPE.LINE;
		} else {
			type = GEOMETRY_MATERIAL_TYPE.MESH;
		}

		let cacheKey = this.createDataKeyFromMaterial(
			incomingData,
			type,
			materialSettings,
		);
		if (gemShapeKey !== undefined)
			cacheKey += "_" + btoaCustom(gemShapeKey);

		// Check material cache first
		if (this._materialCache[cacheKey]) {
			return this._materialCache[cacheKey].material;
		}

		// Create new material
		const material = this.createMaterial(
			type,
			incomingData,
			materialData,
			materialSettings,
		);

		// Track shader signature for potential future optimizations
		const shaderSignature = this.getShaderSignature(
			type,
			materialData,
			materialSettings,
			material.type,
			this._gemMapMaterials.has(material)
				? this._gemEnvMapType
				: this._envMapType,
		);
		material.userData.cacheKey = cacheKey;
		material.userData.shaderSignature = shaderSignature;

		// Store in shader program cache for precompilation tracking
		if (!this._shaderProgramCache.has(shaderSignature)) {
			this._shaderProgramCache.set(shaderSignature, material);
		}

		this._materialCache[cacheKey] = {
			material,
			materialData,
			materialSettings,
		};

		return material;
	}

	/**
	 * Loads the environment maps that materials define themselves again, for
	 * example after a change of the environment map filtering. The loader
	 * caches each map per filtering.
	 */
	public reloadOwnedEnvironmentMaps(): void {
		const filtering = this._renderingEngine.environmentMapFiltering;
		for (const key in this._materialCache) {
			const entry = this._materialCache[key];
			const materialData = entry.materialData;
			if (
				!(
					materialData instanceof MaterialStandardData ||
					materialData instanceof MaterialGemData ||
					materialData instanceof MaterialSpecularGlossinessData ||
					materialData instanceof MaterialUnlitData ||
					materialData instanceof MaterialLambertData ||
					materialData instanceof MaterialPhongData
				) ||
				materialData.envMap === undefined
			)
				continue;
			this._renderingEngine.environmentMapLoader
				.loadEnvMap(materialData.envMap)
				.map.then((envMap) => {
					// a later change of the filtering loads its own maps
					if (
						this._renderingEngine.environmentMapFiltering !==
						filtering
					)
						return;
					this.applyOwnedEnvMap(entry.material, envMap);
					// the map may arrive after the viewport stopped rendering
					this._renderingEngine.renderingManager.render();
				})
				// a map that fails to load keeps the previous one
				.catch(() => undefined);
		}
	}

	private applyOwnedEnvMap(
		material: THREE.Material,
		envMap: THREE.CubeTexture | THREE.Texture | null,
	): void {
		if (
			(material instanceof THREE.MeshBasicMaterial ||
				material instanceof THREE.MeshLambertMaterial ||
				material instanceof THREE.MeshPhongMaterial) &&
			this._renderingEngine.environmentMapForUnlitMaterials === false
		)
			return;
		if (
			!(
				material instanceof THREE.MeshPhysicalMaterial ||
				material instanceof THREE.MeshStandardMaterial ||
				material instanceof THREE.MeshBasicMaterial ||
				material instanceof THREE.MeshLambertMaterial ||
				material instanceof THREE.MeshPhongMaterial
			)
		)
			return;

		material.envMap = envMap;
		const envMapType =
			envMap instanceof THREE.CubeTexture
				? ENVIRONMENT_MAP_TYPE.LDR
				: ENVIRONMENT_MAP_TYPE.HDR;
		for (const d in material.defines) {
			if (d.startsWith("ENVMAP_TYPE_")) delete material.defines[d];
		}
		if (material.defines)
			material.defines["ENVMAP_TYPE_" + envMapType.toUpperCase()] = "";
		material.needsUpdate = true;
	}

	/**
	 * The material cache entry for a three.js material, including a pulse
	 * clone. The clone keeps the source cache key and drops onBeforeCompile.
	 */
	public recordFor(material: THREE.Material):
		| {
				material: ThreeJsMaterialTypes;
				materialData: IMaterialAbstractData | null;
		  }
		| undefined {
		const key = material.userData?.cacheKey;
		if (typeof key !== "string") return undefined;
		const record = this._materialCache[key];
		if (!record) return undefined;
		return {material: record.material, materialData: record.materialData};
	}

	/**
	 * Register a material that is not produced by {@link load} (GPU-instance
	 * batch clones) so environment-map updates still reach it.
	 */
	public trackMaterial(
		cacheKey: string,
		material: THREE.Material,
		materialData: IMaterialAbstractData | null = null,
		materialSettings?: MaterialSettings,
	): void {
		// A clone made by GPU instancing comes without material data. Material.copy
		// copies userData, so its cache key still points at the source's entry,
		// which is read before the entries are overwritten. Only the gem map
		// decision uses it: a gem with an own envMap keeps it.
		let gemSourceData = materialData;
		if (!gemSourceData && material instanceof GemMaterial) {
			const sourceKey = material.userData?.cacheKey;
			const source =
				typeof sourceKey === "string"
					? this._materialCache[sourceKey]
					: undefined;
			gemSourceData =
				source?.materialData ??
				(source
					? this._cloneSourceData.get(source.material)
					: undefined) ??
				null;
			if (gemSourceData)
				this._cloneSourceData.set(material, gemSourceData);
		}
		this._materialCache[cacheKey] = {
			material,
			materialData,
			materialSettings,
		};
		material.userData.cacheKey = cacheKey;
		// a gem clone on the gem map: the mirror below follows the gem map
		const onGemMap = this.usesGemEnvMap(material, gemSourceData);
		if (onGemMap) this._gemMapMaterials.add(material);
		else this._gemMapMaterials.delete(material);
		// Material.copy resets the defines of a clone (GPU instancing)
		this.assignIrradianceMirrorToMaterial(material);
		// Material.clone does not copy the loader's onBeforeCompile, so a clone
		// has no screen AO patch. Chain it once. three shares programs by the
		// hook's source text, so the program key stays the original hook's
		// text; all AO code is behind SDV_SCREEN_AO, which is part of the key.
		if (!this._screenAOHooked.has(material)) {
			this._screenAOHooked.add(material);
			const before = material.onBeforeCompile;
			const programKey = material.customProgramCacheKey();
			material.onBeforeCompile = (
				shader: THREE.WebGLProgramParametersWithUniforms,
				renderer: THREE.WebGLRenderer,
			) => {
				before.call(material, shader, renderer);
				this.patchScreenSpaceAmbientOcclusion(shader);
			};
			material.customProgramCacheKey = () => programKey;
			material.needsUpdate = true;
		}
		this.assignScreenAOToMaterial(material);
		this.assignSoftShadowsToMaterial(material);
		if (
			(material instanceof THREE.MeshPhysicalMaterial ||
				material instanceof THREE.MeshStandardMaterial) &&
			!(materialData && "envMap" in materialData && materialData.envMap)
		) {
			material.envMap = this._envMap;
			material.envMapIntensity = this._envMapIntensity;
			if (onGemMap)
				this.applyGemEnvMapToMaterial(material as GemMaterial);
			material.needsUpdate = true;
		}
	}

	/** Whether the material is the one the cache holds under its key. */
	public isInMaterialCache(material: THREE.Material): boolean {
		const key = material.userData.cacheKey;
		return (
			key !== undefined && this._materialCache[key]?.material === material
		);
	}

	public removeFromMaterialCache(cacheKey: string): void {
		if (!this._materialCache[cacheKey]) return;
		this.removeSidePair(this._materialCache[cacheKey].material);
		this._materialCache[cacheKey].material.dispose();
		delete this._materialCache[cacheKey];
	}

	public updateMaterials(): void {
		for (const cacheKey in this._materialCache)
			this._materialCache[cacheKey].material.needsUpdate = true;
		this.programsChanged();
	}

	/**
	 * A setting changed the program keys of the cached materials: the
	 * animation loop compiles the programs before the next frame, instead of
	 * the frame linking them one after the other. Not for material creation,
	 * which the scene update compiles for the objects it touched.
	 */
	private programsChanged(): void {
		this._renderingEngine.renderingManager?.requestFullCompile();
	}

	public updateSoftShadow(lightSizeUV: number, blending: number) {
		// Only this method writes these uniforms, so every compiled material
		// already holds the stored values, and a material compiled later reads
		// them in its compile hook. Nothing to do when they did not change.
		if (lightSizeUV === this._lightSizeUV && blending === this._blending)
			return;
		this._lightSizeUV = lightSizeUV;
		this._blending = blending;
		for (const cacheKey in this._materialCache) {
			const uniforms =
				this._materialCache[cacheKey].material.userData.shader
					?.uniforms;
			if (!uniforms?.lightSizeUV || !uniforms.blending) continue;
			uniforms.lightSizeUV.value = lightSizeUV;
			uniforms.blending.value = blending;
		}
	}

	// #endregion Public Methods (18)

	// #region Private Methods (4)

	private assignTextureEncoding() {
		for (const cacheKey in this._materialCache) {
			if (
				this._materialCache[cacheKey].material instanceof
					THREE.MeshPhysicalMaterial ||
				this._materialCache[cacheKey].material instanceof
					THREE.MeshStandardMaterial
			) {
				const material:
					| THREE.MeshPhysicalMaterial
					| THREE.MeshStandardMaterial = <
					THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial
				>this._materialCache[cacheKey].material;
				if (material.emissiveMap) {
					material.emissiveMap!.colorSpace = this._textureEncoding;
					material.emissiveMap!.needsUpdate = true;
				}
				if (material.map) {
					material.map!.colorSpace = this._textureEncoding;
					material.map!.needsUpdate = true;
				}
				material.needsUpdate = true;
			}
		}
	}

	private createDataKeyFromMap(map: IMapData): string {
		let id = "";
		if (map.asData === true) {
			id = map.id;
		} else if (map.image instanceof HTMLImageElement) {
			id = map.image.src;
		} else if (map.image instanceof ImageBitmap) {
			id = map.image.id;
		} else {
			id = String(map.data);
		}
		return btoaCustom(
			`${id}_${map.center}_${map.color}_${map.flipY}_${map.magFilter}_${map.minFilter}_${map.offset}_${map.repeat}_${map.rotation}_${map.texCoord}_${map.wrapS}_${map.wrapT}`,
		);
	}

	private createDataKeyFromMaterial(
		data: ITreeNodeData,
		type: GEOMETRY_MATERIAL_TYPE,
		materialSettings?: MaterialSettings,
	): string {
		return btoaCustom(
			data.id +
				"_" +
				data.version +
				"_" +
				type +
				"_" +
				JSON.stringify(materialSettings),
		);
	}

	private createTexture(map: IMapData): THREE.Texture {
		if (map.image instanceof ArrayBuffer) return new THREE.Texture();

		const key = this.createDataKeyFromMap(map);

		// texture in this structure are only stored until the next scene tree update call
		// therefore no cache management is needed, as these textures need to be created either way
		// the cache is cleared in updateSceneTree
		if (this._threeJsTextureCache[key]) {
			this._threeJsTextureCache[key].usage++;
			this._dirtyTextureKeys.add(key);
			return this._threeJsTextureCache[key].texture;
		}

		let texture: THREE.Texture;
		if (map.asData === true) {
			texture = new THREE.DataTexture(
				new Uint32Array(map.data!),
				map.data!.length,
				1,
				THREE.RedIntegerFormat,
				THREE.UnsignedIntType,
			);
			texture.internalFormat = "R32UI";
		} else {
			texture = new THREE.Texture(map.image);
			texture.format = THREE.RGBAFormat;
			texture.minFilter = (() => {
				switch (map.minFilter) {
					case TEXTURE_FILTERING.NEAREST:
						return THREE.NearestFilter;
					case TEXTURE_FILTERING.NEAREST_MIPMAP_NEAREST:
						return THREE.NearestMipMapNearestFilter;
					case TEXTURE_FILTERING.LINEAR_MIPMAP_NEAREST:
						return THREE.LinearMipMapNearestFilter;
					case TEXTURE_FILTERING.NEAREST_MIPMAP_LINEAR:
						return THREE.NearestMipMapLinearFilter;
					case TEXTURE_FILTERING.LINEAR:
						return THREE.LinearFilter;
					case TEXTURE_FILTERING.LINEAR_MIPMAP_LINEAR:
					default:
						return THREE.LinearMipMapLinearFilter;
				}
			})();
			texture.magFilter = (() => {
				switch (map.magFilter) {
					case TEXTURE_FILTERING.NEAREST:
						return THREE.NearestFilter;
					case TEXTURE_FILTERING.LINEAR:
					default:
						return THREE.LinearFilter;
				}
			})();
			texture.wrapS = (() => {
				switch (map.wrapS) {
					case TEXTURE_WRAPPING.CLAMP_TO_EDGE:
						return THREE.ClampToEdgeWrapping;
					case TEXTURE_WRAPPING.MIRRORED_REPEAT:
						return THREE.MirroredRepeatWrapping;
					case TEXTURE_WRAPPING.REPEAT:
					default:
						return THREE.RepeatWrapping;
				}
			})();
			texture.wrapT = (() => {
				switch (map.wrapT) {
					case TEXTURE_WRAPPING.CLAMP_TO_EDGE:
						return THREE.ClampToEdgeWrapping;
					case TEXTURE_WRAPPING.MIRRORED_REPEAT:
						return THREE.MirroredRepeatWrapping;
					case TEXTURE_WRAPPING.REPEAT:
					default:
						return THREE.RepeatWrapping;
				}
			})();

			texture.center = new THREE.Vector2(map.center[0], map.center[1]);
			texture.offset = new THREE.Vector2(map.offset[0], map.offset[1]);
			texture.repeat = new THREE.Vector2(map.repeat[0], map.repeat[1]);
			texture.rotation = map.rotation;
			if (map.texCoord !== undefined) texture.channel = map.texCoord;

			texture.flipY = map.flipY;
		}

		texture.needsUpdate = true;

		texture.userData.cacheKey = key;

		this._threeJsTextureCache[key] = {
			texture,
			usage: 1,
			initialized: false,
		};
		this._dirtyTextureKeys.add(key);
		return this._threeJsTextureCache[key].texture;
	}

	// #endregion Private Methods (4)
}

// #endregion Classes (1)

// #region Enums (1)

/* eslint-disable @typescript-eslint/no-empty-function */
enum GEOMETRY_MATERIAL_TYPE {
	POINT = "point",
	LINE = "line",
	MESH = "mesh",
}

// #endregion Enums (1)

// #region Variables (1)

const replaceShaderFunction = (
	shader: string,
	signature: string,
	replacement: string,
): string => {
	const start = shader.lastIndexOf(signature);
	if (start === -1) return shader;

	const bodyStart = shader.indexOf("{", start);
	if (bodyStart === -1) return shader;

	let depth = 0;
	for (let i = bodyStart; i < shader.length; i++) {
		if (shader[i] === "{") depth++;
		else if (shader[i] === "}") {
			depth--;
			if (depth === 0) {
				return (
					shader.substring(0, start) +
					replacement +
					shader.substring(i + 1)
				);
			}
		}
	}

	return shader;
};

export const adaptShaders = () => {
	let shader = THREE.ShaderChunk.shadowmap_pars_fragment;
	if (!shader.includes("PCSS implementation")) {
		const getShadowSignature =
			"float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord )";
		const adaptedShader = replaceShaderFunction(
			shader,
			getShadowSignature,
			getShadow,
		);

		if (adaptedShader !== shader) {
			shader = adaptedShader.replace(
				"#ifdef USE_SHADOWMAP",
				"#ifdef USE_SHADOWMAP" + main,
			);
			THREE.ShaderChunk.shadowmap_pars_fragment = shader;
		}
	}

	if (
		!THREE.ShaderChunk.envmap_physical_pars_fragment.includes(
			ENVIRONMENT_MAP_PBR_MODE.LEGACY,
		)
	) {
		// SDV_SQUARED_ROUGHNESS_BEND: the roughness² bend of the legacy mode (three.js r162 and older) on its own
		const legacyEnvironmentMapPbrMix = `
			#if defined( ${ENVIRONMENT_MAP_PBR_MODE.LEGACY} ) || defined( SDV_SQUARED_ROUGHNESS_BEND )
				float sdvEnvironmentMapPbrMix = roughness * roughness;
			#else
				float sdvEnvironmentMapPbrMix = roughness * roughness * roughness * roughness;
			#endif
			reflectVec = normalize( mix( reflectVec, normal, sdvEnvironmentMapPbrMix ) );`;

		THREE.ShaderChunk.envmap_physical_pars_fragment =
			THREE.ShaderChunk.envmap_physical_pars_fragment.replace(
				"reflectVec = normalize( mix( reflectVec, normal, pow4( roughness ) ) );",
				legacyEnvironmentMapPbrMix,
			);
		THREE.ShaderChunk.envmap_physical_pars_fragment =
			THREE.ShaderChunk.envmap_physical_pars_fragment.replace(
				"reflectVec = normalize( mix( reflectVec, normal, roughness * roughness) );",
				legacyEnvironmentMapPbrMix,
			);
	}

	// In legacy PBR mode, restore the analytical DFG approximation from three.js r162
	// instead of the DFG lookup texture introduced in r181.
	if (
		!THREE.ShaderChunk.lights_physical_pars_fragment.includes(
			"SDV_LEGACY_DFG_APPROX",
		)
	) {
		// Restore the DFGApprox function that was removed in r181
		const dfgApproxFunction = `
			#if defined( SDV_LEGACY_DFG_APPROX ) || defined( SDV_ANALYTIC_DFG )
			vec2 DFGApprox( const in vec3 normal, const in vec3 viewDir, const in float roughness ) {
				float dotNV = saturate( dot( normal, viewDir ) );
				const vec4 c0 = vec4( - 1, - 0.0275, - 0.572, 0.022 );
				const vec4 c1 = vec4( 1, 0.0425, 1.04, - 0.04 );
				vec4 r = roughness * c0 + c1;
				float a004 = min( r.x * r.x, exp2( - 9.28 * dotNV ) ) * r.x + r.y;
				vec2 fab = vec2( - 1.04, 1.04 ) * a004 + r.zw;
				return fab;
			}
			#endif`;

		// Inject DFGApprox function right before EnvironmentBRDF
		THREE.ShaderChunk.lights_physical_pars_fragment =
			THREE.ShaderChunk.lights_physical_pars_fragment.replace(
				"vec3 EnvironmentBRDF( const in vec3 normal, const in vec3 viewDir, const in vec3 specularColor, const in float specularF90, const in float roughness ) {",
				dfgApproxFunction +
					"\n\nvec3 EnvironmentBRDF( const in vec3 normal, const in vec3 viewDir, const in vec3 specularColor, const in float specularF90, const in float roughness ) {",
			);

		// Replace the dfgLUT lookup in EnvironmentBRDF with a legacy/modern branch
		THREE.ShaderChunk.lights_physical_pars_fragment =
			THREE.ShaderChunk.lights_physical_pars_fragment.replace(
				"\tvec2 fab = texture2D( dfgLUT, vec2( roughness, dotNV ) ).rg;\n\treturn specularColor * fab.x + specularF90 * fab.y;",
				`\t#if defined( SDV_LEGACY_DFG_APPROX ) || defined( SDV_ANALYTIC_DFG )
				vec2 fab = DFGApprox( normal, viewDir, roughness );
			#else
				vec2 fab = texture2D( dfgLUT, vec2( roughness, dotNV ) ).rg;
			#endif
				return specularColor * fab.x + specularF90 * fab.y;`,
			);

		// Replace the dfgLUT lookup in computeMultiscattering with a legacy/modern branch
		THREE.ShaderChunk.lights_physical_pars_fragment =
			THREE.ShaderChunk.lights_physical_pars_fragment.replace(
				"\tfloat dotNV = saturate( dot( normal, viewDir ) );\n\tvec2 fab = texture2D( dfgLUT, vec2( roughness, dotNV ) ).rg;\n\t#ifdef USE_IRIDESCENCE",
				`\tfloat dotNV = saturate( dot( normal, viewDir ) );
			#if defined( SDV_LEGACY_DFG_APPROX ) || defined( SDV_ANALYTIC_DFG )
				vec2 fab = DFGApprox( normal, viewDir, roughness );
			#else
				vec2 fab = texture2D( dfgLUT, vec2( roughness, dotNV ) ).rg;
			#endif
			#ifdef USE_IRIDESCENCE`,
			);

		// In legacy mode, skip the multi-scattering energy compensation for direct lighting
		// that was added in r181. In r162, RE_Direct_Physical just used BRDF_GGX without compensation.
		THREE.ShaderChunk.lights_physical_pars_fragment =
			THREE.ShaderChunk.lights_physical_pars_fragment.replace(
				"reflectedLight.directSpecular += irradiance * BRDF_GGX_Multiscatter( directLight.direction, geometryViewDir, geometryNormal, material );",
				`#ifdef SDV_LEGACY_DFG_APPROX
				reflectedLight.directSpecular += irradiance * BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );
			#else
				reflectedLight.directSpecular += irradiance * BRDF_GGX_Multiscatter( directLight.direction, geometryViewDir, geometryNormal, material );
			#endif`,
			);

		// In legacy mode, replace RE_IndirectSpecular_Physical with the r162 single-call approach.
		// r184 splits into dielectric/metallic paths and mixes by metalness, which produces brighter results.
		const legacyIndirectSpecular = `void RE_IndirectSpecular_Physical( const in vec3 radiance, const in vec3 irradiance, const in vec3 clearcoatRadiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
	#ifdef USE_CLEARCOAT
		clearcoatSpecularIndirect += clearcoatRadiance * EnvironmentBRDF( geometryClearcoatNormal, geometryViewDir, material.clearcoatF0, material.clearcoatF90, material.clearcoatRoughness );
	#endif
	#ifdef USE_SHEEN
		#ifdef SDV_LEGACY_DFG_APPROX
			sheenSpecularIndirect += irradiance * material.sheenColor * IBLSheenBRDF( geometryNormal, geometryViewDir, material.sheenRoughness );
		#else
			sheenSpecularIndirect += irradiance * material.sheenColor * IBLSheenBRDF( geometryNormal, geometryViewDir, material.sheenRoughness ) * RECIPROCAL_PI;
		#endif
 	#endif
	#ifdef SDV_LEGACY_DFG_APPROX
		vec3 singleScattering = vec3( 0.0 );
		vec3 multiScattering = vec3( 0.0 );
		vec3 cosineWeightedIrradiance = irradiance * RECIPROCAL_PI;
		#ifdef USE_IRIDESCENCE
			computeMultiscatteringIridescence( geometryNormal, geometryViewDir, material.specularColorBlended, material.specularF90, material.iridescence, material.iridescenceFresnelDielectric, material.roughness, singleScattering, multiScattering );
		#else
			computeMultiscattering( geometryNormal, geometryViewDir, material.specularColorBlended, material.specularF90, material.roughness, singleScattering, multiScattering );
		#endif
		vec3 totalScattering = singleScattering + multiScattering;
		vec3 diffuse = material.diffuseContribution * ( 1.0 - max( max( totalScattering.r, totalScattering.g ), totalScattering.b ) );
		reflectedLight.indirectSpecular += radiance * singleScattering;
		reflectedLight.indirectSpecular += multiScattering * cosineWeightedIrradiance;
		reflectedLight.indirectDiffuse += diffuse * cosineWeightedIrradiance;
	#else
		vec3 singleScatteringDielectric = vec3( 0.0 );
		vec3 multiScatteringDielectric = vec3( 0.0 );
		vec3 singleScatteringMetallic = vec3( 0.0 );
		vec3 multiScatteringMetallic = vec3( 0.0 );
		#ifdef USE_IRIDESCENCE
			computeMultiscatteringIridescence( geometryNormal, geometryViewDir, material.specularColor, material.specularF90, material.iridescence, material.iridescenceFresnelDielectric, material.roughness, singleScatteringDielectric, multiScatteringDielectric );
			computeMultiscatteringIridescence( geometryNormal, geometryViewDir, material.diffuseColor, material.specularF90, material.iridescence, material.iridescenceFresnelMetallic, material.roughness, singleScatteringMetallic, multiScatteringMetallic );
		#else
			computeMultiscattering( geometryNormal, geometryViewDir, material.specularColor, material.specularF90, material.roughness, singleScatteringDielectric, multiScatteringDielectric );
			computeMultiscattering( geometryNormal, geometryViewDir, material.diffuseColor, material.specularF90, material.roughness, singleScatteringMetallic, multiScatteringMetallic );
		#endif
		vec3 singleScattering = mix( singleScatteringDielectric, singleScatteringMetallic, material.metalness );
		vec3 multiScattering = mix( multiScatteringDielectric, multiScatteringMetallic, material.metalness );
		vec3 totalScatteringDielectric = singleScatteringDielectric + multiScatteringDielectric;
		vec3 diffuse = material.diffuseContribution * ( 1.0 - totalScatteringDielectric );
		vec3 cosineWeightedIrradiance = irradiance * RECIPROCAL_PI;
		vec3 indirectSpecular = radiance * singleScattering;
		indirectSpecular += multiScattering * cosineWeightedIrradiance;
		vec3 indirectDiffuse = diffuse * cosineWeightedIrradiance;
		#ifdef USE_SHEEN
			float sheenAlbedo = IBLSheenBRDF( geometryNormal, geometryViewDir, material.sheenRoughness );
			float sheenEnergyComp = 1.0 - max3( material.sheenColor ) * sheenAlbedo;
			indirectSpecular *= sheenEnergyComp;
			indirectDiffuse *= sheenEnergyComp;
		#endif
		reflectedLight.indirectSpecular += indirectSpecular;
		reflectedLight.indirectDiffuse += indirectDiffuse;
	#endif
}`;

		THREE.ShaderChunk.lights_physical_pars_fragment = replaceShaderFunction(
			THREE.ShaderChunk.lights_physical_pars_fragment,
			"void RE_IndirectSpecular_Physical",
			legacyIndirectSpecular,
		);

		// In legacy mode, use the r162 IBLSheenBRDF formula (piecewise curve-fit
		// with PI normalization). r184 changed to a different curve-fit without it.
		THREE.ShaderChunk.lights_physical_pars_fragment = replaceShaderFunction(
			THREE.ShaderChunk.lights_physical_pars_fragment,
			"float IBLSheenBRDF",
			`float IBLSheenBRDF( const in vec3 normal, const in vec3 viewDir, const in float roughness ) {
	float dotNV = saturate( dot( normal, viewDir ) );
	#ifdef SDV_LEGACY_DFG_APPROX
		float r2 = roughness * roughness;
		float a = roughness < 0.25 ? -339.2 * r2 + 161.4 * roughness - 25.9 : -8.48 * r2 + 14.3 * roughness - 9.95;
		float b = roughness < 0.25 ? 44.0 * r2 - 23.7 * roughness + 3.26 : 1.97 * r2 - 3.27 * roughness + 0.72;
		float DG = exp( a * dotNV + b ) + ( roughness < 0.25 ? 0.0 : 0.1 * ( roughness - 0.25 ) );
		return saturate( DG * RECIPROCAL_PI );
	#else
		float r2 = roughness * roughness;
		float rInv = 1.0 / ( roughness + 0.1 );
		float a = -1.9362 + 1.0678 * roughness + 0.4573 * r2 - 0.8469 * rInv;
		float b = -0.6014 + 0.5538 * roughness - 0.4670 * r2 - 0.1255 * rInv;
		float DG = exp( a * dotNV + b );
		return saturate( DG );
	#endif
}`,
		);

		// In legacy mode, skip sheen energy compensation in RE_Direct_Physical
		// that was added in r181. r162 had no sheen energy comp for direct lights.
		THREE.ShaderChunk.lights_physical_pars_fragment =
			THREE.ShaderChunk.lights_physical_pars_fragment.replace(
				"\tfloat sheenAlbedoV = IBLSheenBRDF( geometryNormal, geometryViewDir, material.sheenRoughness );",
				"#ifndef SDV_LEGACY_DFG_APPROX\n\t\tfloat sheenAlbedoV = IBLSheenBRDF( geometryNormal, geometryViewDir, material.sheenRoughness );",
			);
		// In legacy mode, restore the r162 sheen assembly in meshphysical_frag.
		// r162 multiplied outgoingLight by sheenEnergyComp before adding sheen,
		// r184 moved energy comp into RE_Direct/RE_Indirect and removed it here.
		THREE.ShaderChunk.meshphysical_frag =
			THREE.ShaderChunk.meshphysical_frag.replace(
				"outgoingLight = outgoingLight + sheenSpecularDirect + sheenSpecularIndirect;",
				`#ifdef SDV_LEGACY_DFG_APPROX
				float sheenEnergyComp = 1.0 - 0.157 * max3( material.sheenColor );
				outgoingLight = outgoingLight * sheenEnergyComp + sheenSpecularDirect + sheenSpecularIndirect;
			#else
				outgoingLight = outgoingLight + sheenSpecularDirect + sheenSpecularIndirect;
			#endif`,
			);

		THREE.ShaderChunk.lights_physical_pars_fragment =
			THREE.ShaderChunk.lights_physical_pars_fragment.replace(
				"\t\tirradiance *= sheenEnergyComp;",
				"\t\tirradiance *= sheenEnergyComp;\n\t\t#endif",
			);
	}

	// here we replace in the background cube fragment shader the y component of the reflection vector with the negative y component in the case of a LDR environment map
	// older and newer three.js versions set up the background rotation matrix differently, so we patch both shader variants
	THREE.ShaderChunk.backgroundCube_frag =
		THREE.ShaderChunk.backgroundCube_frag
			.replace(
				"vec4 texColor = textureCube( envMap, backgroundRotation * vec3( flipEnvMap * vWorldDirection.x, vWorldDirection.yz ) );",
				"vec4 texColor = textureCube( envMap, inverse(backgroundRotation) * vec3( flipEnvMap * vWorldDirection.x, -vWorldDirection.y, vWorldDirection.z ) );",
			)
			.replace(
				"vec4 texColor = textureCube( envMap, backgroundRotation * vWorldDirection );",
				`
			vec3 rotatedBackgroundDir = backgroundRotation * vec3( -vWorldDirection.x, -vWorldDirection.y, vWorldDirection.z );
			vec4 texColor = textureCube( envMap, vec3( -rotatedBackgroundDir.x, rotatedBackgroundDir.y, rotatedBackgroundDir.z ) );
			`,
			);
	THREE.ShaderLib.backgroundCube.fragmentShader =
		THREE.ShaderChunk.backgroundCube_frag;

	// here we replace in the envmap_physical_pars_fragment the z component of the reflection vector with the negative z component in the case of a LDR environment map
	// console.log(THREE.ShaderChunk.envmap_physical_pars_fragment, THREE.ShaderChunk.envmap_physical_pars_fragment.includes('vec4 envMapColor = textureCubeUV( envMap, envMapRotation * worldNormal, 1.0 );'));
	THREE.ShaderChunk.envmap_physical_pars_fragment =
		THREE.ShaderChunk.envmap_physical_pars_fragment.replace(
			"vec4 envMapColor = textureCubeUV( envMap, envMapRotation * worldNormal, 1.0 );",
			`
            #ifdef ENVMAP_TYPE_LDR
                vec3 rotatedReflectVec = vec3(envMapRotation * worldNormal).xzy;
                vec4 envMapColor = textureCubeUV( envMap, vec3(rotatedReflectVec.xy, -rotatedReflectVec.z), 1.0 );
            #else
                vec3 rotatedReflectVec = vec3(envMapRotation * worldNormal);
                #ifdef SDV_IRRADIANCE_NO_MIRROR
                    vec4 envMapColor = textureCubeUV( envMap, rotatedReflectVec, 1.0 );
                #else
                    vec4 envMapColor = textureCubeUV( envMap, vec3(-rotatedReflectVec.x, rotatedReflectVec.y, rotatedReflectVec.z), 1.0 );
                #endif
            #endif
            `,
		);

	// here we replace in the envmap_fragment the z component of the reflection vector with the negative z component in the case of a LDR environment map
	// console.log(THREE.ShaderChunk.envmap_physical_pars_fragment, THREE.ShaderChunk.envmap_physical_pars_fragment.includes('vec4 envMapColor = textureCubeUV( envMap, envMapRotation * reflectVec, roughness );'));
	THREE.ShaderChunk.envmap_physical_pars_fragment =
		THREE.ShaderChunk.envmap_physical_pars_fragment.replace(
			"vec4 envMapColor = textureCubeUV( envMap, envMapRotation * reflectVec, roughness );",
			`
            #ifdef ENVMAP_TYPE_LDR
                vec3 rotatedReflectVec = vec3(envMapRotation * reflectVec).xzy;
                vec4 envMapColor = textureCubeUV( envMap, vec3(rotatedReflectVec.xy, -rotatedReflectVec.z), roughness );
            #else
                vec3 rotatedReflectVec = vec3(envMapRotation * reflectVec);
                vec4 envMapColor = textureCubeUV( envMap, vec3(rotatedReflectVec.x, rotatedReflectVec.y, rotatedReflectVec.z), roughness );
            #endif
            `,
		);

	// here we replace in the envmap_fragment the z component of the reflection vector with the negative z component in the case of a LDR environment map
	THREE.ShaderChunk.envmap_fragment = THREE.ShaderChunk.envmap_fragment
		.replace(
			"vec4 envColor = textureCube( envMap, envMapRotation * vec3( flipEnvMap * reflectVec.x, reflectVec.yz ) );",
			`
        #ifdef ENVMAP_TYPE_LDR
            vec4 envColor = textureCube( envMap, envMapRotation * vec3(flipEnvMap * reflectVec.x, reflectVec.y, -reflectVec.z ) );
        #else
            vec4 envColor = textureCube( envMap, envMapRotation * vec3(flipEnvMap * reflectVec.x, reflectVec.zy ) );
        #endif
        `,
		)
		.replace(
			"vec4 envColor = textureCube( envMap, envMapRotation * reflectVec );",
			`
        #ifdef ENVMAP_TYPE_LDR
            vec3 rotatedReflectVec = envMapRotation * vec3( -reflectVec.x, reflectVec.y, -reflectVec.z );
            vec4 envColor = textureCube( envMap, vec3( -rotatedReflectVec.x, rotatedReflectVec.y, rotatedReflectVec.z ) );
        #else
            vec4 envColor = textureCube( envMap, envMapRotation * reflectVec );
        #endif
        `,
		);

	// here we replace the z and y component of the sampleDir in the cube_uv_reflection_fragment
	// console.log(THREE.ShaderChunk.cube_uv_reflection_fragment.includes('vec3 color0 = bilinearCubeUV( envMap, sampleDir, mipInt );'))
	THREE.ShaderChunk.cube_uv_reflection_fragment =
		THREE.ShaderChunk.cube_uv_reflection_fragment.replace(
			"vec3 color0 = bilinearCubeUV( envMap, sampleDir, mipInt );",
			`
        #ifdef ENVMAP_TYPE_LDR
            vec3 color0 = bilinearCubeUV( envMap, sampleDir.xzy, mipInt );
        #else
            vec3 color0 = bilinearCubeUV( envMap, vec3(sampleDir.y, sampleDir.z, sampleDir.x), mipInt );
        #endif
        `,
		);

	// here we replace the z and y component of the sampleDir in the cube_uv_reflection_fragment
	// console.log(THREE.ShaderChunk.cube_uv_reflection_fragment)
	THREE.ShaderChunk.cube_uv_reflection_fragment =
		THREE.ShaderChunk.cube_uv_reflection_fragment.replace(
			"vec3 color1 = bilinearCubeUV( envMap, sampleDir, mipInt + 1.0 );",
			`
        #ifdef ENVMAP_TYPE_LDR
            vec3 color1 = bilinearCubeUV( envMap, sampleDir.xzy, mipInt + 1.0 );
        #else
            vec3 color1 = bilinearCubeUV( envMap, vec3(sampleDir.y, sampleDir.z, sampleDir.x), mipInt + 1.0 );
        #endif
        `,
		);

	// here we create a new case in the lights_fragment_maps for the case of ENVMAP_TYPE_NONE
	if (!THREE.ShaderChunk.lights_fragment_maps.includes("vec3 reflectVec")) {
		const index =
			THREE.ShaderChunk.lights_fragment_maps.lastIndexOf("#endif");
		THREE.ShaderChunk.lights_fragment_maps =
			THREE.ShaderChunk.lights_fragment_maps.substring(0, index) +
			`#else
            #ifdef ENVMAP_TYPE_NONE
                vec3 reflectVec = reflect( -geometryViewDir, geometryNormal );
                reflectVec = inverseTransformDirection( reflectVec, viewMatrix );
                vec4 adjustedEnvReflectVector = vec4(reflectVec, 1.0);
                radiance += (vec3((adjustedEnvReflectVector.z + 1.0) / 2.0) + 0.5) / 1.5;
            #endif
        #endif
        ` +
			THREE.ShaderChunk.lights_fragment_maps.substring(
				index + "#endif".length,
			);
	}
};

// #endregion Variables (1)
