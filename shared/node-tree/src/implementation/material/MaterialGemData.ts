import {
	type Color,
	type IMapData,
	type IMaterialGemData,
	type IMaterialGemDataProperties,
	MATERIAL_ALPHA,
	MATERIAL_SHADING,
	MATERIAL_SIDE,
} from "@shapediver/viewer.shared.types";
import {vec3} from "gl-matrix";
import {AbstractMaterialData} from "./AbstractMaterialData";

export class MaterialGemData
	extends AbstractMaterialData
	implements IMaterialGemData
{
	// #region Properties (5)

	private _refractionIndex: number = 2.4;
	private _impurityMap?: IMapData;
	private _impurityScale: number = 1.0;
	private _colorTransferBegin: Color = "#ffffff";
	private _colorTransferEnd: Color = "#ffffff";
	private _attenuationColor: Color = "#ffffff";
	private _attenuationDistance: number = Infinity;
	private _center: vec3 = vec3.create();
	private _radius: number = 1;
	private _sphericalNormalMap?: IMapData;
	private _gamma: number = 1;
	private _contrast: number = 1;
	private _brightness: number = 0;
	private _dispersion: number = 0;
	private _tracingDepth: number = 5;
	private _tracingOpacity: number = 0;
	private _envMap?: string | string[];
	private _normalMapResolution?: number;

	// #endregion Properties (5)

	// #region Constructors (1)

	/**
	 * Creates a material data object.
	 *
	 * @param _attributes the attributes of the material
	 * @param id the id
	 */
	constructor(
		properties?: IMaterialGemDataProperties,
		id?: string,
		version?: string,
	) {
		super(properties, id, version);
		if (!properties) return;

		if (properties.refractionIndex !== undefined)
			this.refractionIndex = properties.refractionIndex;
		if (properties.impurityMap !== undefined)
			this.impurityMap = properties.impurityMap;
		if (properties.impurityScale !== undefined)
			this.impurityScale = properties.impurityScale;
		if (properties.colorTransferBegin !== undefined)
			this.colorTransferBegin = properties.colorTransferBegin;
		if (properties.colorTransferEnd !== undefined)
			this.colorTransferEnd = properties.colorTransferEnd;
		if (properties.attenuationColor !== undefined)
			this.attenuationColor = properties.attenuationColor;
		if (properties.attenuationDistance !== undefined)
			this.attenuationDistance = properties.attenuationDistance;
		if (properties.center !== undefined) this.center = properties.center;
		if (properties.tracingDepth !== undefined)
			this.tracingDepth = properties.tracingDepth;
		if (properties.radius !== undefined) this.radius = properties.radius;
		if (properties.sphericalNormalMap !== undefined)
			this.sphericalNormalMap = properties.sphericalNormalMap;
		if (properties.gamma !== undefined) this.gamma = properties.gamma;
		if (properties.contrast !== undefined)
			this.contrast = properties.contrast;
		if (properties.brightness !== undefined)
			this.brightness = properties.brightness;
		if (properties.dispersion !== undefined)
			this.dispersion = properties.dispersion;
		if (properties.tracingOpacity !== undefined)
			this.tracingOpacity = properties.tracingOpacity;
		if (properties.envMap !== undefined) this.envMap = properties.envMap;
		if (properties.normalMapResolution !== undefined)
			this.normalMapResolution = properties.normalMapResolution;
	}

	// #endregion Constructors (1)

	// #region Public Accessors (10)

	public get refractionIndex(): number {
		return this._refractionIndex;
	}

	public set refractionIndex(value: number) {
		this._refractionIndex = value;
	}

	public get impurityMap(): IMapData | undefined {
		return this._impurityMap;
	}

	public set impurityMap(value: IMapData | undefined) {
		this._impurityMap = value;
	}

	public get impurityScale(): number {
		return this._impurityScale;
	}

	public set impurityScale(value: number) {
		this._impurityScale = value;
	}

	public get colorTransferBegin(): Color {
		return this._colorTransferBegin;
	}

	public set colorTransferBegin(value: Color) {
		this._colorTransferBegin = value;
	}

	public get colorTransferEnd(): Color {
		return this._colorTransferEnd;
	}

	public set colorTransferEnd(value: Color) {
		this._colorTransferEnd = value;
	}

	/**
	 * The color that white light takes on after it has traveled
	 * {@link attenuationDistance} through the stone. Default white.
	 */
	public get attenuationColor(): Color {
		return this._attenuationColor;
	}

	public set attenuationColor(value: Color) {
		this._attenuationColor = value;
	}

	/**
	 * The distance, in model units, after which light inside the stone has the
	 * {@link attenuationColor}. Default `Infinity`: no absorption.
	 */
	public get attenuationDistance(): number {
		return this._attenuationDistance;
	}

	public set attenuationDistance(value: number) {
		this._attenuationDistance = value;
	}

	public get center(): vec3 {
		return this._center;
	}

	public set center(value: vec3) {
		this._center = value;
	}

	public get tracingDepth(): number {
		return this._tracingDepth;
	}

	public set tracingDepth(value: number) {
		this._tracingDepth = value;
	}

	public get radius(): number {
		return this._radius;
	}

	public set radius(value: number) {
		this._radius = value;
	}

	public get sphericalNormalMap(): IMapData | undefined {
		return this._sphericalNormalMap;
	}

	public set sphericalNormalMap(value: IMapData | undefined) {
		this._sphericalNormalMap = value;
	}

	public get gamma(): number {
		return this._gamma;
	}

	public set gamma(value: number) {
		this._gamma = value;
	}

	public get contrast(): number {
		return this._contrast;
	}

	public set contrast(value: number) {
		this._contrast = value;
	}

	public get brightness(): number {
		return this._brightness;
	}

	public set brightness(value: number) {
		this._brightness = value;
	}

	public get dispersion(): number {
		return this._dispersion;
	}

	public set dispersion(value: number) {
		this._dispersion = value;
	}

	public get tracingOpacity(): number {
		return this._tracingOpacity;
	}

	public set tracingOpacity(value: number) {
		this._tracingOpacity = value;
	}

	public get envMap(): string | string[] | undefined {
		return this._envMap;
	}

	public set envMap(value: string | string[] | undefined) {
		this._envMap = value;
	}

	/**
	 * Resolution per cube face of the map that captures the facets of the gem
	 * (256, 512 or 1024). When not set, the viewport's `gemNormalMapResolution`
	 * is used (default 1024).
	 */
	public get normalMapResolution(): number | undefined {
		return this._normalMapResolution;
	}

	public set normalMapResolution(value: number | undefined) {
		this._normalMapResolution = value;
	}

	// #endregion Public Accessors (10)

	// #region Public Methods (3)

	public clone(): IMaterialGemData {
		return new MaterialGemData(
			{
				alphaMap: this.alphaMap,
				alphaCutoff: this.alphaCutoff,
				alphaMode: this.alphaMode,
				aoMap: this.aoMap,
				aoMapIntensity: this.aoMapIntensity,
				bumpMap: this.bumpMap,
				bumpScale: this.bumpScale,
				color: this.color,
				depthTest: this.depthTest,
				depthWrite: this.depthWrite,
				emissiveMap: this.emissiveMap,
				emissiveness: this.emissiveness,
				shading: this.shading,
				map: this.map,
				name: this.name,
				normalMap: this.normalMap,
				normalScale: this.normalScale,
				opacity: this.opacity,
				side: this.side,
				transparent: this.transparent,
				refractionIndex: this.refractionIndex,
				impurityMap: this.impurityMap,
				impurityScale: this.impurityScale,
				colorTransferBegin: this.colorTransferBegin,
				colorTransferEnd: this.colorTransferEnd,
				attenuationColor: this.attenuationColor,
				attenuationDistance: this.attenuationDistance,
				center: this.center,
				tracingDepth: this.tracingDepth,
				radius: this.radius,
				sphericalNormalMap: this.sphericalNormalMap,
				gamma: this.gamma,
				contrast: this.contrast,
				brightness: this.brightness,
				dispersion: this.dispersion,
				tracingOpacity: this.tracingOpacity,
				envMap: this.envMap,
				normalMapResolution: this.normalMapResolution,
			},
			this.id,
			this.version,
		);
	}

	public copy(source: MaterialGemData): void {
		this.alphaCutoff = source.alphaCutoff;
		this.alphaMap = source.alphaMap;
		this.alphaMode = source.alphaMode;
		this.aoMap = source.aoMap;
		this.aoMapIntensity = source.aoMapIntensity;
		this.bumpMap = source.bumpMap;
		this.bumpScale = source.bumpScale;
		this.color = source.color;
		this.depthTest = source.depthTest;
		this.depthWrite = source.depthWrite;
		this.emissiveMap = source.emissiveMap;
		this.emissiveness = source.emissiveness;
		this.materialOutput = source.materialOutput;
		this.map = source.map;
		this.normalMap = source.normalMap;
		this.normalScale = source.normalScale;
		this.opacity = source.opacity;
		this.shading = source.shading;
		this.side = source.side;
		this.transparent = source.transparent;

		this.refractionIndex = source.refractionIndex;
		this.impurityMap = source.impurityMap;
		this.impurityScale = source.impurityScale;
		this.colorTransferBegin = source.colorTransferBegin;
		this.colorTransferEnd = source.colorTransferEnd;
		this.attenuationColor = source.attenuationColor;
		this.attenuationDistance = source.attenuationDistance;
		this.center = source.center;
		this.tracingDepth = source.tracingDepth;
		this.radius = source.radius;
		this.sphericalNormalMap = source.sphericalNormalMap;
		this.gamma = source.gamma;
		this.contrast = source.contrast;
		this.brightness = source.brightness;
		this.dispersion = source.dispersion;
		this.tracingOpacity = source.tracingOpacity;
		this.envMap = source.envMap;
		this.normalMapResolution = source.normalMapResolution;
	}

	public reset(): void {
		this.alphaCutoff = 0;
		this.alphaMap = undefined;
		this.alphaMode = MATERIAL_ALPHA.OPAQUE;
		this.aoMap = undefined;
		this.aoMapIntensity = 1.0;
		this.bumpMap = undefined;
		this.bumpScale = 1.0;
		this.color = "#ffffff";
		this.depthTest = undefined;
		this.depthWrite = undefined;
		this.emissiveMap = undefined;
		this.emissiveness = "#000000";
		this.materialOutput = false;
		this.map = undefined;
		this.normalMap = undefined;
		this.normalScale = 1.0;
		this.opacity = 1.0;
		this.shading = MATERIAL_SHADING.SMOOTH;
		this.side = MATERIAL_SIDE.DOUBLE;
		this.transparent = undefined;

		this.refractionIndex = 2.4;
		this.impurityMap = undefined;
		this.impurityScale = 1.0;
		this.colorTransferBegin = "#ffffff";
		this.colorTransferEnd = "#ffffff";
		this.attenuationColor = "#ffffff";
		this.attenuationDistance = Infinity;
		this.center = vec3.create();
		this.radius = 1;
		this.sphericalNormalMap = undefined;
		this.gamma = 1;
		this.contrast = 1;
		this.brightness = 0;
		this.dispersion = 0;
		this.tracingDepth = 5;
		this.tracingOpacity = 0;
		this.envMap = undefined;
		this.normalMapResolution = undefined;
	}

	// #endregion Public Methods (3)
}
