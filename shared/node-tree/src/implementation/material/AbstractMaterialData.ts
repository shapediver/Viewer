import {
	type Color,
	type IMapData,
	type IMaterialAbstractData,
	type IMaterialAbstractDataProperties,
	MATERIAL_ALPHA,
	MATERIAL_SHADING,
	MATERIAL_SIDE,
} from "@shapediver/viewer.shared.types";
import {AbstractTreeNodeData} from "../AbstractTreeNodeData";

export abstract class AbstractMaterialData
	extends AbstractTreeNodeData
	implements IMaterialAbstractData
{
	// #region Properties (21)

	private _alphaCutoff: number = 0;
	private _alphaMap?: IMapData;
	private _alphaMode: MATERIAL_ALPHA = MATERIAL_ALPHA.OPAQUE;
	private _aoMap?: IMapData;
	private _aoMapIntensity: number = 1.0;
	private _bumpMap?: IMapData;
	private _bumpScale: number = 1.0;
	private _color: Color = "#ffffff";
	private _depthTest?: boolean;
	private _depthWrite?: boolean;
	private _emissiveMap?: IMapData;
	private _emissiveness: Color = "#000000";
	private _map?: IMapData;
	private _materialOutput: boolean = false;
	private _name?: string;
	private _normalMap?: IMapData;
	private _normalScale: number = 1.0;
	private _opacity = 1.0;
	private _shading: MATERIAL_SHADING = MATERIAL_SHADING.SMOOTH;
	private _side: MATERIAL_SIDE = MATERIAL_SIDE.DOUBLE;
	private _transparent?: boolean;

	// #endregion Properties (21)

	// #region Constructors (1)

	/**
	 * Creates a material data object.
	 *
	 * @param _attributes the attributes of the material
	 * @param id the id
	 */
	constructor(
		properties?: IMaterialAbstractDataProperties,
		id?: string,
		version?: string,
	) {
		super(id, version);
		if (!properties) return;
		if (properties.alphaMap !== undefined)
			this.alphaMap = properties.alphaMap;
		if (properties.alphaCutoff !== undefined)
			this.alphaCutoff = properties.alphaCutoff;
		if (properties.alphaMode !== undefined)
			this.alphaMode = properties.alphaMode;
		if (properties.aoMap !== undefined) this.aoMap = properties.aoMap;
		if (properties.aoMapIntensity !== undefined)
			this.aoMapIntensity = properties.aoMapIntensity;
		if (properties.bumpMap !== undefined) this.bumpMap = properties.bumpMap;
		if (properties.bumpScale !== undefined)
			this.bumpScale = properties.bumpScale;
		if (properties.color !== undefined) this.color = properties.color;
		if (properties.depthTest !== undefined)
			this.depthTest = properties.depthTest;
		if (properties.depthWrite !== undefined)
			this.depthWrite = properties.depthWrite;
		if (properties.emissiveMap !== undefined)
			this.emissiveMap = properties.emissiveMap;
		if (properties.emissiveness !== undefined)
			this.emissiveness = properties.emissiveness;
		if (properties.shading !== undefined) this.shading = properties.shading;
		if (properties.map !== undefined) this.map = properties.map;
		if (properties.name !== undefined) this.name = properties.name;
		if (properties.normalMap !== undefined)
			this.normalMap = properties.normalMap;
		if (properties.normalScale !== undefined)
			this.normalScale = properties.normalScale;
		if (properties.opacity !== undefined) this.opacity = properties.opacity;
		if (properties.side !== undefined) this.side = properties.side;
		if (properties.transparent !== undefined)
			this.transparent = properties.transparent;
	}

	// #endregion Constructors (1)

	// #region Public Getters And Setters (42)

	public get alphaCutoff(): number {
		return this._alphaCutoff;
	}

	public set alphaCutoff(value: number) {
		this._alphaCutoff = value;
	}

	public get alphaMap(): IMapData | undefined {
		return this._alphaMap;
	}

	public set alphaMap(value: IMapData | undefined) {
		this._alphaMap = value;
	}

	public get alphaMode(): MATERIAL_ALPHA {
		return this._alphaMode;
	}

	public set alphaMode(value: MATERIAL_ALPHA) {
		this._alphaMode = value;
	}

	public get aoMap(): IMapData | undefined {
		return this._aoMap;
	}

	public set aoMap(value: IMapData | undefined) {
		this._aoMap = value;
	}

	public get aoMapIntensity(): number {
		return this._aoMapIntensity;
	}

	public set aoMapIntensity(value: number) {
		this._aoMapIntensity = value;
	}

	public get bumpMap(): IMapData | undefined {
		return this._bumpMap;
	}

	public set bumpMap(value: IMapData | undefined) {
		this._bumpMap = value;
	}

	public get bumpScale(): number {
		return this._bumpScale;
	}

	public set bumpScale(value: number) {
		this._bumpScale = value;
	}

	public get color(): Color {
		return this._color;
	}

	public set color(value: Color) {
		this._color = value;
	}

	public get depthTest(): boolean | undefined {
		return this._depthTest;
	}

	public set depthTest(value: boolean | undefined) {
		this._depthTest = value;
	}

	public get depthWrite(): boolean | undefined {
		return this._depthWrite;
	}

	public set depthWrite(value: boolean | undefined) {
		this._depthWrite = value;
	}

	public get emissiveMap(): IMapData | undefined {
		return this._emissiveMap;
	}

	public set emissiveMap(value: IMapData | undefined) {
		this._emissiveMap = value;
	}

	public get emissiveness(): Color {
		return this._emissiveness;
	}

	public set emissiveness(value: Color) {
		this._emissiveness = value;
	}

	public get map(): IMapData | undefined {
		return this._map;
	}

	public set map(value: IMapData | undefined) {
		this._map = value;
	}

	public get materialOutput(): boolean {
		return this._materialOutput;
	}

	public set materialOutput(value: boolean) {
		this._materialOutput = value;
	}

	public get name(): string | undefined {
		return this._name;
	}

	public set name(value: string | undefined) {
		this._name = value;
	}

	public get normalMap(): IMapData | undefined {
		return this._normalMap;
	}

	public set normalMap(value: IMapData | undefined) {
		this._normalMap = value;
	}

	public get normalScale(): number {
		return this._normalScale;
	}

	public set normalScale(value: number) {
		this._normalScale = value;
	}

	public get opacity(): number {
		return this._opacity;
	}

	public set opacity(value: number) {
		this._opacity = value;
	}

	public get shading(): MATERIAL_SHADING {
		return this._shading;
	}

	public set shading(value: MATERIAL_SHADING) {
		this._shading = value;
	}

	public get side(): MATERIAL_SIDE {
		return this._side;
	}

	public set side(value: MATERIAL_SIDE) {
		this._side = value;
	}

	public get transparent(): boolean | undefined {
		return this._transparent;
	}

	public set transparent(value: boolean | undefined) {
		this._transparent = value;
	}

	// #endregion Public Getters And Setters (42)

	// #region Public Abstract Methods (3)

	/**
	 * Clones the scene graph data.
	 */
	public abstract clone(): IMaterialAbstractData;
	/**
	 * Copy all properties of another material data object.
	 *
	 * @param source
	 */
	public abstract copy(source: IMaterialAbstractData): void;
	/**
	 * Reset the material data.
	 */
	public abstract reset(): void;

	// #endregion Public Abstract Methods (3)
}
