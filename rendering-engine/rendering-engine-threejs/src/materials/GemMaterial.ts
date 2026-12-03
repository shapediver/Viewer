import * as THREE from "three";
import {MeshPhysicalMaterial, MeshPhysicalMaterialParameters} from "three";
import {frag, vert} from "../shaders/gem";

/**
 * Which lights shade a gem.
 * "all": point, spot, directional, rect-area, ambient and hemisphere lights
 * and the environment map, on every surface the traced ray hits.
 * "firstSurface": the direct lights only on the first surface; the internal
 * bounces use the environment and ambient light. This makes the shader smaller.
 * "environment": no scene lights at all; the environment map lights the first
 * surface and the bounces.
 */
export type GemLighting = "all" | "firstSurface" | "environment";

const GEM_LIGHTING_DEFINES: {[key in GemLighting]?: string} = {
	firstSurface: "GEM_LIGHTING_FIRST_SURFACE",
	environment: "GEM_LIGHTING_ENVIRONMENT",
};

/**
 * How a ray bends when it leaves a gem.
 * "legacy": with 1 / IOR, the look tuned by eye.
 * "physical": with the IOR, by Snell's law.
 */
export type GemExitRefraction = "legacy" | "physical";

/** How a gem looks up the environment map, see {@link GemMaterial.environmentMapLookup}. */
export type GemEnvironmentMapLookup = "metal" | "mirrored";

/**
 * How a gem finds the point and facet where a ray leaves the stone.
 * "legacy": two plane steps, normal of the last plane kept (the legacy look).
 * "reference": two plane steps, then the facet normal is read again at the hit
 * point, as other gem renderers do; more facets get dark.
 * "exact": eight plane steps, closer to the exact exit point, more texture
 * reads per bounce.
 * Only has an effect with plane tracing (a half-float normal map, see
 * {@link GemMaterial.exitPointSearch}).
 */
export type GemExitPointSearch = "legacy" | "reference" | "exact";

/**
 * How a gem splits white light into colours, see {@link GemMaterial.dispersionMode}.
 * "path": each colour channel traces its own path with its own IOR (the legacy look).
 * "exit": one path with one IOR for all colours; the colours split only where the
 * light leaves the stone, by a fraction of the material's `dispersion`.
 * Only has an effect with a `dispersion` other than 0.
 */
export type GemDispersionMode = "path" | "exit";

/**
 * How light is weighted inside a gem.
 * "legacy": Schlick Fresnel weights; after the last bounce the rest of the
 * light always continues along the reflected direction.
 * "lossy": Fresnel weights from an approximation of the environment BRDF at
 * roughness 0; the share carried on at each bounce is the reflectance of the
 * reflected direction, so light is lost at every bounce, and after the last
 * bounce only totally reflected light continues, along its unreflected
 * direction. Replaces the weights of `physicalFresnel`.
 */
export type GemInternalLight = "legacy" | "lossy";

export interface GemMaterialParameters extends MeshPhysicalMaterialParameters {
	// #region Properties (4)

	refractionIndex?: number | undefined;
	impurityMap?: THREE.Texture | null | undefined;
	impurityScale?: number | undefined;
	colorTransferBegin?: THREE.Color | undefined;
	colorTransferEnd?: THREE.Color | undefined;
	center?: THREE.Vector3 | undefined;
	radius?: number | undefined;
	sphericalNormalMap?: THREE.CubeTexture | null | undefined;
	gamma?: number | undefined;
	contrast?: number | undefined;
	brightness?: number | undefined;
	/** See {@link GemMaterial.dispersion}. */
	dispersion?: number | undefined;
	/** See {@link GemMaterial.physicalDispersion}. */
	physicalDispersion?: boolean | undefined;
	/** See {@link GemMaterial.physicalFresnel}. */
	physicalFresnel?: boolean | undefined;
	/** See {@link GemMaterial.exitRefraction}. */
	exitRefraction?: GemExitRefraction | undefined;
	/** See {@link GemMaterial.environmentMapLookup}. */
	environmentMapLookup?: GemEnvironmentMapLookup | undefined;
	/** See {@link GemMaterial.exitPointSearch}. */
	exitPointSearch?: GemExitPointSearch | undefined;
	/** See {@link GemMaterial.dispersionMode}. */
	dispersionMode?: GemDispersionMode | undefined;
	/** See {@link GemMaterial.internalLight}. */
	internalLight?: GemInternalLight | undefined;
	/** See {@link GemMaterial.lighting}. */
	lighting?: GemLighting | undefined;
	/** See {@link GemMaterial.sceneRefraction}. */
	sceneRefraction?: boolean | undefined;
	/** See {@link GemMaterial.gemEnvMapIntensity}. */
	gemEnvMapIntensity?: number | undefined;
	tracingDepth?: number | undefined;
	tracingOpacity?: number | undefined;

	// #endregion Properties (4)
}

export class GemMaterial extends MeshPhysicalMaterial {
	// #region Properties (1)

	/** Shared by all gem materials. Set to 1 by the post-processing manager while it renders into half-float (HDR) buffers, so traced colors may exceed 1. */
	public static readonly hdrOutputUniform: {value: number} = {value: 0};
	/** Shared by all gem materials. 1 (the legacy look) clamps traced colors at 1 outside the HDR composer, 0 lets them exceed 1 so that tone mapping can bring highlights to white. Set by `RenderingEngine.gemClampColor`. */
	public static readonly clampColorUniform: {value: number} = {value: 1};

	public isGemMaterial: boolean;

	public refractionIndex: number = 2.4;
	public impurityMap: THREE.Texture | null = null;
	public impurityScale: number = 1.0;
	public colorTransferBegin: THREE.Color = new THREE.Color(0xffffff);
	public colorTransferEnd: THREE.Color = new THREE.Color(0xffffff);
	public center: THREE.Vector3 = new THREE.Vector3(0, 0, 0);
	public tracingDepth: number = 5;
	public radius: number = 1.0;
	public sphericalNormalMap: THREE.CubeTexture | null = null;
	public gamma: number = 1.0;
	public contrast: number = 1.0;
	public brightness: number = 0.0;
	/**
	 * Legacy mode (physicalDispersion false): per-channel offset of 1/IOR by
	 * dispersion * 0.025, applied at entry only.
	 * Physical mode (physicalDispersion true): the difference n(G line) - n(B line),
	 * 0.044 for diamond, see {@link physicalDispersion}.
	 */
	public dispersion: number = 0.0;
	/**
	 * Legacy mode (false): see {@link dispersion}.
	 * Physical mode (true): refractionIndex is the IOR at the D line, dispersion is
	 * n(G line) - n(B line) (diamond 0.044), and each color channel uses its own IOR
	 * at entry, inside the stone and at exit.
	 */
	public physicalDispersion: boolean = false;
	/**
	 * How much of the light inside the stone leaves at each facet it hits.
	 * Legacy mode (false): the Fresnel reflectance, so most light keeps bouncing
	 * and the facet pattern gets finer.
	 * Physical mode (true): 1 - Fresnel reflectance, so most light leaves at the
	 * first facet it can pass.
	 */
	public physicalFresnel: boolean = false;
	/** How a ray bends when it leaves the stone, see {@link GemExitRefraction}. */
	public exitRefraction: GemExitRefraction = "legacy";
	/**
	 * How the stone looks up the environment map. "metal": like the metal next to it. "mirrored": the outer reflection looks up the opposite direction and light leaving the stone has its vertical component negated.
	 */
	public environmentMapLookup: GemEnvironmentMapLookup = "metal";
	/**
	 * How the stone finds the point and facet where a ray leaves it, see {@link GemExitPointSearch}.
	 * Only has an effect with plane tracing (a half-float `sphericalNormalMap`, the define `GEM_PLANE_TRACING`).
	 */
	public exitPointSearch: GemExitPointSearch = "legacy";
	/**
	 * How the stone splits colours, see {@link GemDispersionMode}.
	 * "exit" traces one path instead of one per colour channel.
	 */
	public dispersionMode: GemDispersionMode = "path";
	/** How light is weighted inside the stone, see {@link GemInternalLight}. */
	public internalLight: GemInternalLight = "legacy";
	/** Which lights shade the gem, see {@link GemLighting}. */
	public lighting: GemLighting = "all";
	/**
	 * Whether light leaving the stone shows the opaque scene behind it
	 * (prongs, bezel, band), in screen space, instead of only the environment
	 * map. Sets `transmission` to 1, so three.js draws the opaque objects into
	 * its transmission texture before the stone; other gems and the background
	 * color are not in it, there the environment map is used. Needs a renderer
	 * clear alpha below 1, see `RenderingEngine.rendererClearAlpha`. The stone
	 * is then drawn from three.js's transmissive render list (after the opaque
	 * objects, before the transparent ones), and three.js keeps its
	 * transmission texture per camera until the renderer is disposed.
	 */
	public sceneRefraction: boolean = false;
	/** Factor on the environment reflections the gem traces, on top of envMapIntensity. */
	public gemEnvMapIntensity: number = 1.0;
	public tracingOpacity: number = 0.0;

	// #endregion Properties (1)

	// #region Constructors (1)

	constructor(params: GemMaterialParameters = {}) {
		super();

		this.isGemMaterial = true;

		const uniforms: {[key: string]: {value: any}} = {
			refractionIndex: {value: 2.4},
			impurityMap: {value: null},
			impurityScale: {value: 1.0},
			colorTransferBegin: {value: new THREE.Color(0xffffff)},
			colorTransferEnd: {value: new THREE.Color(0xffffff)},
			center: {value: new THREE.Vector3(0, 0, 0)},
			tracingDepth: {value: 5},
			radius: {value: 1.0},
			sphericalNormalMap: {value: null},
			gamma: {value: 1.0},
			contrast: {value: 1.0},
			brightness: {value: 0.0},
			dispersion: {value: 0.0},
			tracingOpacity: {value: 0.0},
			gemEnvMapIntensity: {value: 1.0},
			// not "attenuationColor" / "attenuationDistance": those are the
			// uniforms of three.js transmission, which gems do not use
			gemAttenuationColor: {value: new THREE.Color(0xffffff)},
			gemAttenuationDistance: {value: Infinity},
			hdrOutput: GemMaterial.hdrOutputUniform,
			clampColor: GemMaterial.clampColorUniform,
		};

		let physicalDispersion = false;
		let physicalFresnel = false;
		let exitRefraction: GemExitRefraction = "legacy";
		let environmentMapLookup: GemEnvironmentMapLookup = "metal";
		let exitPointSearch: GemExitPointSearch = "legacy";
		let dispersionMode: GemDispersionMode = "path";
		let internalLight: GemInternalLight = "legacy";
		let lighting: GemLighting = "all";
		let sceneRefraction = false;

		(<any>this)._extraUniforms = uniforms;

		this.onBeforeCompile = function (shader) {
			for (const uniformName in uniforms) {
				shader.uniforms[uniformName] = uniforms[uniformName];
			}
			shader.vertexShader = vert;
			shader.fragmentShader = frag;
		};

		Object.defineProperties(this, {
			tracingDepth: {
				get: function () {
					return uniforms.tracingDepth.value;
				},
				set: function (v) {
					uniforms.tracingDepth.value = v;

					if (v) {
						this.defines.TRACING_DEPTH = Math.floor(v);
					} else {
						delete this.defines.TRACING_DEPTH;
					}
				},
			},
			refractionIndex: {
				get: function () {
					return uniforms.refractionIndex.value;
				},
				set: function (v) {
					uniforms.refractionIndex.value = v;
				},
			},
			impurityMap: {
				get: function () {
					return uniforms.impurityMap.value;
				},
				set: function (v) {
					uniforms.impurityMap.value = v;

					if (v) {
						this.defines.USE_IMPURITYMAP = "";
						this.defines.USE_UV = "";
					} else {
						delete this.defines.USE_IMPURITYMAP;
						delete this.defines.USE_UV;
					}
				},
			},
			impurityScale: {
				get: function () {
					return uniforms.impurityScale.value;
				},
				set: function (v) {
					uniforms.impurityScale.value = v;
				},
			},
			colorTransferBegin: {
				get: function () {
					return uniforms.colorTransferBegin.value;
				},
				set: function (v) {
					uniforms.colorTransferBegin.value = v;
				},
			},
			colorTransferEnd: {
				get: function () {
					return uniforms.colorTransferEnd.value;
				},
				set: function (v) {
					uniforms.colorTransferEnd.value = v;
				},
			},
			center: {
				get: function () {
					return uniforms.center.value;
				},
				set: function (v) {
					uniforms.center.value = v;
				},
			},
			radius: {
				get: function () {
					return uniforms.radius.value;
				},
				set: function (v) {
					uniforms.radius.value = v;
				},
			},
			sphericalNormalMap: {
				get: function () {
					return uniforms.sphericalNormalMap.value;
				},
				set: function (v) {
					uniforms.sphericalNormalMap.value = v;

					if (v) {
						this.defines.USE_UV = "";
					} else {
						delete this.defines.USE_UV;
					}

					const hadPlaneTracing =
						this.defines.GEM_PLANE_TRACING !== undefined;
					const hasPlaneTracing =
						!!v && v.type === THREE.HalfFloatType;
					if (hasPlaneTracing) {
						this.defines.GEM_PLANE_TRACING = "";
					} else {
						delete this.defines.GEM_PLANE_TRACING;
					}
					if (hadPlaneTracing !== hasPlaneTracing)
						this.needsUpdate = true;
				},
			},
			gamma: {
				get: function () {
					return uniforms.gamma.value;
				},
				set: function (v) {
					uniforms.gamma.value = v;
				},
			},
			contrast: {
				get: function () {
					return uniforms.contrast.value;
				},
				set: function (v) {
					uniforms.contrast.value = v;
				},
			},
			brightness: {
				get: function () {
					return uniforms.brightness.value;
				},
				set: function (v) {
					uniforms.brightness.value = v;
				},
			},
			dispersion: {
				get: function () {
					return uniforms.dispersion.value;
				},
				set: function (v) {
					uniforms.dispersion.value = v;
					if (v !== 0) {
						this.defines.DISPERSION = "";
					} else {
						delete this.defines.DISPERSION;
					}
				},
			},
			physicalDispersion: {
				get: function () {
					return physicalDispersion;
				},
				set: function (v) {
					physicalDispersion = !!v;
					// compare with the define, not the old value: copy()
					// replaces the defines before it sets this property
					const defined = "PHYSICAL_DISPERSION" in this.defines;
					if (physicalDispersion === defined) return;
					if (physicalDispersion) {
						this.defines.PHYSICAL_DISPERSION = "";
					} else {
						delete this.defines.PHYSICAL_DISPERSION;
					}
					this.needsUpdate = true;
				},
			},
			physicalFresnel: {
				get: function () {
					return physicalFresnel;
				},
				set: function (v) {
					physicalFresnel = !!v;
					// compare with the define, see physicalDispersion
					const defined = "PHYSICAL_FRESNEL" in this.defines;
					if (physicalFresnel === defined) return;
					if (physicalFresnel) {
						this.defines.PHYSICAL_FRESNEL = "";
					} else {
						delete this.defines.PHYSICAL_FRESNEL;
					}
					this.needsUpdate = true;
				},
			},
			exitRefraction: {
				get: function () {
					return exitRefraction;
				},
				set: function (v) {
					exitRefraction = v === "physical" ? "physical" : "legacy";
					// compare with the define, see physicalDispersion
					const wanted = exitRefraction === "physical";
					const defined = "GEM_PHYSICAL_EXIT" in this.defines;
					if (wanted === defined) return;
					if (wanted) {
						this.defines.GEM_PHYSICAL_EXIT = "";
					} else {
						delete this.defines.GEM_PHYSICAL_EXIT;
					}
					this.needsUpdate = true;
				},
			},
			environmentMapLookup: {
				get: function () {
					return environmentMapLookup;
				},
				set: function (v) {
					environmentMapLookup =
						v === "mirrored" ? "mirrored" : "metal";
					// compare with the define, see physicalDispersion
					const wanted = environmentMapLookup === "mirrored";
					const defined = "GEM_MIRRORED_LOOKUP" in this.defines;
					if (wanted === defined) return;
					if (wanted) {
						this.defines.GEM_MIRRORED_LOOKUP = "";
					} else {
						delete this.defines.GEM_MIRRORED_LOOKUP;
					}
					this.needsUpdate = true;
				},
			},
			dispersionMode: {
				get: function () {
					return dispersionMode;
				},
				set: function (v) {
					dispersionMode = v === "exit" ? "exit" : "path";
					// compare with the define, see physicalDispersion
					const wanted = dispersionMode === "exit";
					const defined = "GEM_DISPERSION_EXIT" in this.defines;
					if (wanted === defined) return;
					if (wanted) {
						this.defines.GEM_DISPERSION_EXIT = "";
					} else {
						delete this.defines.GEM_DISPERSION_EXIT;
					}
					this.needsUpdate = true;
				},
			},
			exitPointSearch: {
				get: function () {
					return exitPointSearch;
				},
				set: function (v) {
					exitPointSearch =
						v === "reference" || v === "exact" ? v : "legacy";
					// compare with the defines, see physicalDispersion
					const wanted =
						exitPointSearch === "reference"
							? "GEM_EXIT_SEARCH_REFERENCE"
							: exitPointSearch === "exact"
								? "GEM_EXIT_SEARCH_EXACT"
								: undefined;
					let changed = false;
					for (const name of [
						"GEM_EXIT_SEARCH_REFERENCE",
						"GEM_EXIT_SEARCH_EXACT",
					]) {
						const defined = name in this.defines;
						if (name === wanted) {
							if (!defined) {
								this.defines[name] = "";
								changed = true;
							}
						} else if (defined) {
							delete this.defines[name];
							changed = true;
						}
					}
					if (changed) this.needsUpdate = true;
				},
			},
			internalLight: {
				get: function () {
					return internalLight;
				},
				set: function (v) {
					internalLight = v === "lossy" ? "lossy" : "legacy";
					// compare with the define, see physicalDispersion
					const wanted = internalLight === "lossy";
					const defined = "GEM_LOSSY_INTERNAL_LIGHT" in this.defines;
					if (wanted === defined) return;
					if (wanted) {
						this.defines.GEM_LOSSY_INTERNAL_LIGHT = "";
					} else {
						delete this.defines.GEM_LOSSY_INTERNAL_LIGHT;
					}
					this.needsUpdate = true;
				},
			},
			lighting: {
				get: function () {
					return lighting;
				},
				set: function (v) {
					lighting =
						v === "firstSurface" || v === "environment" ? v : "all";
					// compare with the defines, see physicalDispersion
					let changed = false;
					for (const key in GEM_LIGHTING_DEFINES) {
						const define =
							GEM_LIGHTING_DEFINES[key as GemLighting]!;
						const wanted = key === lighting;
						if (wanted === define in this.defines) continue;
						if (wanted) {
							this.defines[define] = "";
						} else {
							delete this.defines[define];
						}
						changed = true;
					}
					if (changed) this.needsUpdate = true;
				},
			},
			sceneRefraction: {
				get: function () {
					return sceneRefraction;
				},
				set: function (v) {
					sceneRefraction = !!v;
					// three.js runs its transmission pass for materials with
					// transmission > 0 (and recompiles when that changes)
					this.transmission = sceneRefraction ? 1 : 0;
					// compare with the define, see physicalDispersion
					const defined = "GEM_SCENE_REFRACTION" in this.defines;
					if (sceneRefraction === defined) return;
					if (sceneRefraction) {
						this.defines.GEM_SCENE_REFRACTION = "";
					} else {
						delete this.defines.GEM_SCENE_REFRACTION;
					}
					this.needsUpdate = true;
				},
			},
			gemEnvMapIntensity: {
				get: function () {
					return uniforms.gemEnvMapIntensity.value;
				},
				set: function (v) {
					uniforms.gemEnvMapIntensity.value = v;
				},
			},
			tracingOpacity: {
				get: function () {
					return uniforms.tracingOpacity.value;
				},
				set: function (v) {
					uniforms.tracingOpacity.value = v;
				},
			},
			// These two replace the properties of MeshPhysicalMaterial with
			// the same names and meaning: light inside the stone takes on
			// attenuationColor after attenuationDistance (world units), per
			// channel (Beer-Lambert). Infinity (the default) turns it off.
			attenuationColor: {
				get: function () {
					return uniforms.gemAttenuationColor.value;
				},
				set: function (v) {
					uniforms.gemAttenuationColor.value = v;
				},
			},
			attenuationDistance: {
				get: function () {
					return uniforms.gemAttenuationDistance.value;
				},
				set: function (v) {
					uniforms.gemAttenuationDistance.value = v;
					// absorption is off (and its shader code left out) unless
					// the distance is finite and positive
					const wanted = Number.isFinite(v) && v > 0;
					// compare with the define, see physicalDispersion
					const defined = "GEM_ATTENUATION" in this.defines;
					if (wanted === defined) return;
					if (wanted) {
						this.defines.GEM_ATTENUATION = "";
					} else {
						delete this.defines.GEM_ATTENUATION;
					}
					this.needsUpdate = true;
				},
			},
		});

		this.refractionIndex = params.refractionIndex || 2.4;
		this.impurityMap = params.impurityMap || null;
		this.impurityScale = params.impurityScale || 1;
		this.colorTransferBegin.copy(
			params.colorTransferBegin || new THREE.Color(0xffffff),
		);
		this.colorTransferEnd.copy(
			params.colorTransferEnd || new THREE.Color(0xffffff),
		);
		this.center.copy(params.center || new THREE.Vector3(0, 0, 0));
		this.tracingDepth = params.tracingDepth || 5;
		this.radius = params.radius || 1;
		this.sphericalNormalMap = params.sphericalNormalMap || null;
		this.gamma = params.gamma || 1;
		this.contrast = params.contrast || 1;
		this.brightness = params.brightness || 0;
		this.dispersion = params.dispersion || 0;
		this.physicalDispersion = params.physicalDispersion || false;
		this.physicalFresnel = params.physicalFresnel || false;
		this.exitRefraction = params.exitRefraction || "legacy";
		this.environmentMapLookup = params.environmentMapLookup || "metal";
		this.exitPointSearch = params.exitPointSearch || "legacy";
		this.dispersionMode = params.dispersionMode || "path";
		this.internalLight = params.internalLight || "legacy";
		this.lighting = params.lighting || "all";
		this.sceneRefraction = params.sceneRefraction || false;
		this.gemEnvMapIntensity = params.gemEnvMapIntensity ?? 1;
		this.tracingOpacity = params.tracingOpacity || 0;
		this.attenuationColor.copy(
			params.attenuationColor instanceof THREE.Color
				? params.attenuationColor
				: new THREE.Color(0xffffff),
		);
		this.attenuationDistance = params.attenuationDistance ?? Infinity;

		this.setValues(params);
	}

	// #endregion Constructors (1)

	// #region Public Methods (1)

	public copy(s: THREE.Material) {
		super.copy(s);

		const source = s as GemMaterial;

		this.refractionIndex = source.refractionIndex;
		this.impurityMap = source.impurityMap;
		this.impurityScale = source.impurityScale;
		this.colorTransferBegin.copy(source.colorTransferBegin);
		this.colorTransferEnd.copy(source.colorTransferEnd);
		this.center.copy(source.center);
		this.tracingDepth = source.tracingDepth;
		this.radius = source.radius;
		this.sphericalNormalMap = source.sphericalNormalMap;
		this.gamma = source.gamma;
		this.contrast = source.contrast;
		this.brightness = source.brightness;
		this.dispersion = source.dispersion;
		this.physicalDispersion = source.physicalDispersion;
		this.physicalFresnel = source.physicalFresnel;
		this.exitRefraction = source.exitRefraction;
		this.environmentMapLookup = source.environmentMapLookup;
		this.exitPointSearch = source.exitPointSearch;
		this.dispersionMode = source.dispersionMode;
		this.internalLight = source.internalLight;
		this.lighting = source.lighting;
		this.sceneRefraction = source.sceneRefraction;
		this.gemEnvMapIntensity = source.gemEnvMapIntensity;
		this.tracingOpacity = source.tracingOpacity;
		// MeshPhysicalMaterial.copy already sets both after it replaces the
		// defines; set them here too so GEM_ATTENUATION does not depend on
		// that order
		this.attenuationColor.copy(source.attenuationColor);
		this.attenuationDistance = source.attenuationDistance;

		return this;
	}

	// #endregion Public Methods (1)
}
