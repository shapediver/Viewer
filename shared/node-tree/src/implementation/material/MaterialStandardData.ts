import {
	type Color,
	type IMapData,
	type IMaterialStandardData,
	type IMaterialStandardDataProperties,
	MATERIAL_ALPHA,
	MATERIAL_SHADING,
	MATERIAL_SIDE,
} from "@shapediver/viewer.shared.types";
import {AbstractMaterialData} from "./AbstractMaterialData";

export class MaterialStandardData
	extends AbstractMaterialData
	implements IMaterialStandardData
{
	// #region Properties (26)

	private _attenuationColor: Color = "#ffffff";
	private _attenuationDistance = Infinity;
	private _clearcoat: number = 0;
	private _clearcoatMap?: IMapData;
	private _clearcoatNormalMap?: IMapData;
	private _clearcoatRoughness: number = 0;
	private _clearcoatRoughnessMap?: IMapData;
	private _displacementMap?: IMapData;
	private _displacementScale: number = 1;
	private _displacementBias: number = 0;
	private _envMap?: string | string[];
	private _ior: number = 1.5;
	private _metalness = 1.0;
	private _metalnessMap?: IMapData;
	private _metalnessRoughnessMap?: IMapData;
	private _receiveScreenSpaceReflections?: boolean;
	private _roughness = 1.0;
	private _roughnessMap?: IMapData;
	private _sheen = 0.0;
	private _sheenColor: Color = "#ffffff";
	private _sheenColorMap?: IMapData;
	private _sheenRoughness = 1.0;
	private _sheenRoughnessMap?: IMapData;
	private _specularColor: Color = "#ffffff";
	private _specularColorMap?: IMapData;
	private _specularIntensity = 1.0;
	private _specularIntensityMap?: IMapData;
	private _thickness = 0.0;
	private _thicknessMap?: IMapData;
	private _transmission = 0.0;
	private _transmissionMap?: IMapData;

	// #endregion Properties (26)

	// #region Constructors (1)

	/**
	 * Creates a material data object.
	 *
	 * @param _attributes the attributes of the material
	 * @param id the id
	 */
	constructor(
		properties?: IMaterialStandardDataProperties,
		id?: string,
		version?: string,
	) {
		super(properties, id, version);
		if (!properties) return;
		if (properties.metalness !== undefined)
			this.metalness = properties.metalness;
		if (properties.metalnessMap !== undefined)
			this.metalnessMap = properties.metalnessMap;
		if (properties.metalnessRoughnessMap !== undefined)
			this.metalnessRoughnessMap = properties.metalnessRoughnessMap;
		if (properties.receiveScreenSpaceReflections !== undefined)
			this.receiveScreenSpaceReflections =
				properties.receiveScreenSpaceReflections;
		if (properties.roughness !== undefined)
			this.roughness = properties.roughness;
		if (properties.roughnessMap !== undefined)
			this.roughnessMap = properties.roughnessMap;
		if (properties.clearcoat !== undefined)
			this.clearcoat = properties.clearcoat;
		if (properties.clearcoatMap !== undefined)
			this.clearcoatMap = properties.clearcoatMap;
		if (properties.clearcoatNormalMap !== undefined)
			this.clearcoatNormalMap = properties.clearcoatNormalMap;
		if (properties.clearcoatRoughness !== undefined)
			this.clearcoatRoughness = properties.clearcoatRoughness;
		if (properties.clearcoatRoughnessMap !== undefined)
			this.clearcoatRoughnessMap = properties.clearcoatRoughnessMap;
		if (properties.displacementMap !== undefined)
			this.displacementMap = properties.displacementMap;
		if (properties.displacementScale !== undefined)
			this.displacementScale = properties.displacementScale;
		if (properties.displacementBias !== undefined)
			this.displacementBias = properties.displacementBias;
		if (properties.ior !== undefined) this.ior = properties.ior;
		if (properties.transmission !== undefined)
			this.transmission = properties.transmission;
		if (properties.transmissionMap !== undefined)
			this.transmissionMap = properties.transmissionMap;
		if (properties.thickness !== undefined)
			this.thickness = properties.thickness;
		if (properties.thicknessMap !== undefined)
			this.thicknessMap = properties.thicknessMap;
		if (properties.attenuationDistance !== undefined)
			this.attenuationDistance = properties.attenuationDistance;
		if (properties.attenuationColor !== undefined)
			this.attenuationColor = properties.attenuationColor;
		if (properties.sheen !== undefined) this.sheen = properties.sheen;
		if (properties.sheenColor !== undefined)
			this.sheenColor = properties.sheenColor;
		if (properties.sheenRoughness !== undefined)
			this.sheenRoughness = properties.sheenRoughness;
		if (properties.sheenColorMap !== undefined)
			this.sheenColorMap = properties.sheenColorMap;
		if (properties.sheenRoughnessMap !== undefined)
			this.sheenRoughnessMap = properties.sheenRoughnessMap;
		if (properties.specularColor !== undefined)
			this.specularColor = properties.specularColor;
		if (properties.specularColorMap !== undefined)
			this.specularColorMap = properties.specularColorMap;
		if (properties.specularIntensity !== undefined)
			this.specularIntensity = properties.specularIntensity;
		if (properties.specularIntensityMap !== undefined)
			this.specularIntensityMap = properties.specularIntensityMap;
		if (properties.envMap !== undefined) this.envMap = properties.envMap;
	}

	// #endregion Constructors (1)

	// #region Public Accessors (52)

	public get attenuationColor(): Color {
		return this._attenuationColor;
	}

	public set attenuationColor(value: Color) {
		this._attenuationColor = value;
	}

	public get attenuationDistance(): number {
		return this._attenuationDistance;
	}

	public set attenuationDistance(value: number) {
		this._attenuationDistance = value;
	}

	public get clearcoat(): number {
		return this._clearcoat;
	}

	public set clearcoat(value: number) {
		this._clearcoat = value;
	}

	public get clearcoatMap(): IMapData | undefined {
		return this._clearcoatMap;
	}

	public set clearcoatMap(value: IMapData | undefined) {
		this._clearcoatMap = value;
	}

	public get clearcoatNormalMap(): IMapData | undefined {
		return this._clearcoatNormalMap;
	}

	public set clearcoatNormalMap(value: IMapData | undefined) {
		this._clearcoatNormalMap = value;
	}

	public get clearcoatRoughness(): number {
		return this._clearcoatRoughness;
	}

	public set clearcoatRoughness(value: number) {
		this._clearcoatRoughness = value;
	}

	public get clearcoatRoughnessMap(): IMapData | undefined {
		return this._clearcoatRoughnessMap;
	}

	public set clearcoatRoughnessMap(value: IMapData | undefined) {
		this._clearcoatRoughnessMap = value;
	}

	public get displacementMap(): IMapData | undefined {
		return this._displacementMap;
	}

	public set displacementMap(value: IMapData | undefined) {
		this._displacementMap = value;
	}

	public get displacementScale(): number {
		return this._displacementScale;
	}

	public set displacementScale(value: number) {
		this._displacementScale = value;
	}

	public get displacementBias(): number {
		return this._displacementBias;
	}

	public set displacementBias(value: number) {
		this._displacementBias = value;
	}

	public get envMap(): string | string[] | undefined {
		return this._envMap;
	}

	public set envMap(value: string | string[] | undefined) {
		this._envMap = value;
	}

	public get ior(): number {
		return this._ior;
	}

	public set ior(value: number) {
		this._ior = value;
	}

	public get metalness(): number {
		return this._metalness;
	}

	public set metalness(value: number) {
		this._metalness = value;
	}

	public get metalnessMap(): IMapData | undefined {
		return this._metalnessMap;
	}

	public set metalnessMap(value: IMapData | undefined) {
		this._metalnessMap = value;
	}

	public get metalnessRoughnessMap(): IMapData | undefined {
		return this._metalnessRoughnessMap;
	}

	public set metalnessRoughnessMap(value: IMapData | undefined) {
		this._metalnessRoughnessMap = value;
	}

	public get receiveScreenSpaceReflections(): boolean | undefined {
		return this._receiveScreenSpaceReflections;
	}

	public set receiveScreenSpaceReflections(value: boolean | undefined) {
		this._receiveScreenSpaceReflections = value;
	}

	public get roughness(): number {
		return this._roughness;
	}

	public set roughness(value: number) {
		this._roughness = value;
	}

	public get roughnessMap(): IMapData | undefined {
		return this._roughnessMap;
	}

	public set roughnessMap(value: IMapData | undefined) {
		this._roughnessMap = value;
	}

	public get sheen(): number {
		return this._sheen;
	}

	public set sheen(value: number) {
		this._sheen = value;
	}

	public get sheenColor(): Color {
		return this._sheenColor;
	}

	public set sheenColor(value: Color) {
		this._sheenColor = value;
	}

	public get sheenColorMap(): IMapData | undefined {
		return this._sheenColorMap;
	}

	public set sheenColorMap(value: IMapData | undefined) {
		this._sheenColorMap = value;
	}

	public get sheenRoughness(): number {
		return this._sheenRoughness;
	}

	public set sheenRoughness(value: number) {
		this._sheenRoughness = value;
	}

	public get sheenRoughnessMap(): IMapData | undefined {
		return this._sheenRoughnessMap;
	}

	public set sheenRoughnessMap(value: IMapData | undefined) {
		this._sheenRoughnessMap = value;
	}

	public get specularColor(): Color {
		return this._specularColor;
	}

	public set specularColor(value: Color) {
		this._specularColor = value;
	}

	public get specularColorMap(): IMapData | undefined {
		return this._specularColorMap;
	}

	public set specularColorMap(value: IMapData | undefined) {
		this._specularColorMap = value;
	}

	public get specularIntensity(): number {
		return this._specularIntensity;
	}

	public set specularIntensity(value: number) {
		this._specularIntensity = value;
	}

	public get specularIntensityMap(): IMapData | undefined {
		return this._specularIntensityMap;
	}

	public set specularIntensityMap(value: IMapData | undefined) {
		this._specularIntensityMap = value;
	}

	public get thickness(): number {
		return this._thickness;
	}

	public set thickness(value: number) {
		this._thickness = value;
	}

	public get thicknessMap(): IMapData | undefined {
		return this._thicknessMap;
	}

	public set thicknessMap(value: IMapData | undefined) {
		this._thicknessMap = value;
	}

	public get transmission(): number {
		return this._transmission;
	}

	public set transmission(value: number) {
		this._transmission = value;
	}

	public get transmissionMap(): IMapData | undefined {
		return this._transmissionMap;
	}

	public set transmissionMap(value: IMapData | undefined) {
		this._transmissionMap = value;
	}

	// #endregion Public Accessors (52)

	// #region Public Methods (1)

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

		this.attenuationColor = "#ffffff";
		this.attenuationDistance = Infinity;
		this.clearcoat = 0;
		this.clearcoatMap = undefined;
		this.clearcoatNormalMap = undefined;
		this.clearcoatRoughness = 0;
		this.clearcoatRoughnessMap = undefined;
		this.displacementMap = undefined;
		this.displacementScale = 1;
		this.displacementBias = 0;
		this.envMap = undefined;
		this.ior = 1;
		this.metalness = 0;
		this.metalnessMap = undefined;
		this.metalnessRoughnessMap = undefined;
		this.receiveScreenSpaceReflections = undefined;
		this.roughness = 0.5;
		this.roughnessMap = undefined;
		this.sheen = 0;
		this.sheenColor = "#ffffff";
		this.sheenColorMap = undefined;
		this.sheenRoughness = 0;
		this.sheenRoughnessMap = undefined;
		this.specularColor = "#ffffff";
		this.specularColorMap = undefined;
		this.specularIntensity = 1;
		this.specularIntensityMap = undefined;
		this.thickness = 0.1;
		this.thicknessMap = undefined;
		this.transmission = 0;
		this.transmissionMap = undefined;
	}

	public clone(): IMaterialStandardData {
		return new MaterialStandardData(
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
				metalness: this.metalness,
				metalnessMap: this.metalnessMap,
				metalnessRoughnessMap: this.metalnessRoughnessMap,
				receiveScreenSpaceReflections:
					this.receiveScreenSpaceReflections,
				name: this.name,
				normalMap: this.normalMap,
				normalScale: this.normalScale,
				opacity: this.opacity,
				roughness: this.roughness,
				roughnessMap: this.roughnessMap,
				side: this.side,
				transparent: this.transparent,
				clearcoat: this.clearcoat,
				clearcoatMap: this.clearcoatMap,
				clearcoatNormalMap: this.clearcoatNormalMap,
				clearcoatRoughness: this.clearcoatRoughness,
				clearcoatRoughnessMap: this.clearcoatRoughnessMap,
				displacementMap: this.displacementMap,
				displacementScale: this.displacementScale,
				displacementBias: this.displacementBias,
				envMap: this.envMap,
				ior: this.ior,
				transmission: this.transmission,
				transmissionMap: this.transmissionMap,
				thickness: this.thickness,
				thicknessMap: this.thicknessMap,
				attenuationDistance: this.attenuationDistance,
				attenuationColor: this.attenuationColor,
				sheen: this.sheen,
				sheenColor: this.sheenColor,
				sheenColorMap: this.sheenColorMap,
				sheenRoughness: this.sheenRoughness,
				sheenRoughnessMap: this.sheenRoughnessMap,
				specularColor: this.specularColor,
				specularColorMap: this.specularColorMap,
				specularIntensity: this.specularIntensity,
				specularIntensityMap: this.specularIntensityMap,
			},
			this.id,
			this.version,
		);
	}

	public copy(source: MaterialStandardData): void {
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

		this.attenuationColor = source.attenuationColor;
		this.attenuationDistance = source.attenuationDistance;
		this.clearcoat = source.clearcoat;
		this.clearcoatMap = source.clearcoatMap;
		this.clearcoatNormalMap = source.clearcoatNormalMap;
		this.clearcoatRoughness = source.clearcoatRoughness;
		this.clearcoatRoughnessMap = source.clearcoatRoughnessMap;
		this.displacementMap = source.displacementMap;
		this.displacementScale = source.displacementScale;
		this.displacementBias = source.displacementBias;
		this.envMap = source.envMap;
		this.ior = source.ior;
		this.metalness = source.metalness;
		this.metalnessMap = source.metalnessMap;
		this.metalnessRoughnessMap = source.metalnessRoughnessMap;
		this.receiveScreenSpaceReflections =
			source.receiveScreenSpaceReflections;
		this.roughness = source.roughness;
		this.roughnessMap = source.roughnessMap;
		this.sheen = source.sheen;
		this.sheenColor = source.sheenColor;
		this.sheenColorMap = source.sheenColorMap;
		this.sheenRoughness = source.sheenRoughness;
		this.sheenRoughnessMap = source.sheenRoughnessMap;
		this.specularColor = source.specularColor;
		this.specularColorMap = source.specularColorMap;
		this.specularIntensity = source.specularIntensity;
		this.specularIntensityMap = source.specularIntensityMap;
		this.thickness = source.thickness;
		this.thicknessMap = source.thicknessMap;
		this.transmission = source.transmission;
		this.transmissionMap = source.transmissionMap;
	}

	// #endregion Public Methods (1)
}
