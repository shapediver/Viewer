import {
	type Color,
	type IMapData,
	type SDImageBitmap,
	TEXTURE_FILTERING,
	TEXTURE_WRAPPING,
} from "@shapediver/viewer.shared.types";
import {vec2} from "gl-matrix";
import {AbstractTreeNodeData} from "../AbstractTreeNodeData";

export class MapData extends AbstractTreeNodeData implements IMapData {
	// #region Properties (15)

	private _asData: boolean = false;
	private _blob?: Blob;
	private _center: vec2 = vec2.fromValues(0, 0);
	private _color?: Color;
	private _data?: number[];
	private _flipY: boolean = true;
	private _image: HTMLImageElement | SDImageBitmap | ArrayBuffer;
	private _magFilter: TEXTURE_FILTERING = TEXTURE_FILTERING.NONE;
	private _minFilter: TEXTURE_FILTERING = TEXTURE_FILTERING.NONE;
	private _offset: vec2 = vec2.fromValues(0, 0);
	private _repeat: vec2 = vec2.fromValues(1, 1);
	private _rotation: number = 0;
	private _texCoord?: number;
	private _wrapS: TEXTURE_WRAPPING = TEXTURE_WRAPPING.REPEAT;
	private _wrapT: TEXTURE_WRAPPING = TEXTURE_WRAPPING.REPEAT;

	// #endregion Properties (15)

	// #region Constructors (1)

	constructor(
		image: HTMLImageElement | SDImageBitmap | ArrayBuffer,
		properties?: {
			asData?: boolean;
			data?: number[];
			blob?: Blob;
			wrapS?: TEXTURE_WRAPPING;
			wrapT?: TEXTURE_WRAPPING;
			minFilter?: TEXTURE_FILTERING;
			magFilter?: TEXTURE_FILTERING;
			center?: vec2;
			color?: Color;
			offset?: vec2;
			repeat?: vec2;
			rotation?: number;
			texCoord?: number;
			flipY?: boolean;
		},
		id?: string,
		version?: string,
	) {
		super(id, version);
		this._image = image;
		this._asData =
			properties && properties.asData !== undefined
				? properties.asData
				: false;
		this._data = properties ? properties.data : undefined;
		this._blob = properties ? properties.blob : undefined;
		this._wrapS =
			properties && properties.wrapS !== undefined
				? properties.wrapS
				: TEXTURE_WRAPPING.REPEAT;
		this._wrapT =
			properties && properties.wrapT !== undefined
				? properties.wrapT
				: TEXTURE_WRAPPING.REPEAT;
		this._minFilter =
			properties && properties.minFilter !== undefined
				? properties.minFilter
				: TEXTURE_FILTERING.NONE;
		this._magFilter =
			properties && properties.magFilter !== undefined
				? properties.magFilter
				: TEXTURE_FILTERING.NONE;
		this._center =
			properties && properties.center !== undefined
				? properties.center
				: vec2.fromValues(0, 0);
		this._color = properties ? properties.color : undefined;
		this._offset =
			properties && properties.offset !== undefined
				? properties.offset
				: vec2.fromValues(0, 0);
		this._repeat =
			properties && properties.repeat !== undefined
				? properties.repeat
				: vec2.fromValues(1, 1);
		this._rotation =
			properties && properties.rotation !== undefined
				? properties.rotation
				: 0;
		this._texCoord = properties ? properties.texCoord : undefined;
		this._flipY =
			properties && properties.flipY !== undefined
				? properties.flipY
				: true;
	}

	// #endregion Constructors (1)

	// #region Public Getters And Setters (30)

	public get asData(): boolean {
		return this._asData;
	}

	public set asData(value: boolean) {
		this._asData = value;
	}

	public get blob(): Blob | undefined {
		return this._blob;
	}

	public set blob(value: Blob | undefined) {
		this._blob = value;
	}

	public get center(): vec2 {
		return this._center;
	}

	public set center(value: vec2) {
		this._center = value;
	}

	public get color(): Color | undefined {
		return this._color;
	}

	public set color(value: Color | undefined) {
		this._color = value;
	}

	public get data(): number[] | undefined {
		return this._data;
	}

	public set data(value: number[] | undefined) {
		this._data = value;
	}

	public get flipY(): boolean {
		return this._flipY;
	}

	public set flipY(value: boolean) {
		this._flipY = value;
	}

	public get image(): HTMLImageElement | SDImageBitmap | ArrayBuffer {
		return this._image;
	}

	public set image(value: HTMLImageElement | SDImageBitmap | ArrayBuffer) {
		this._image = value;
	}

	public get magFilter(): TEXTURE_FILTERING {
		return this._magFilter;
	}

	public set magFilter(value: TEXTURE_FILTERING) {
		this._magFilter = value;
	}

	public get minFilter(): TEXTURE_FILTERING {
		return this._minFilter;
	}

	public set minFilter(value: TEXTURE_FILTERING) {
		this._minFilter = value;
	}

	public get offset(): vec2 {
		return this._offset;
	}

	public set offset(value: vec2) {
		this._offset = value;
	}

	public get repeat(): vec2 {
		return this._repeat;
	}

	public set repeat(value: vec2) {
		this._repeat = value;
	}

	public get rotation(): number {
		return this._rotation;
	}

	public set rotation(value: number) {
		this._rotation = value;
	}

	public get texCoord(): number | undefined {
		return this._texCoord;
	}

	public set texCoord(value: number | undefined) {
		this._texCoord = value;
	}

	public get wrapS(): TEXTURE_WRAPPING {
		return this._wrapS;
	}

	public set wrapS(value: TEXTURE_WRAPPING) {
		this._wrapS = value;
	}

	public get wrapT(): TEXTURE_WRAPPING {
		return this._wrapT;
	}

	public set wrapT(value: TEXTURE_WRAPPING) {
		this._wrapT = value;
	}

	// #endregion Public Getters And Setters (30)

	// #region Public Methods (1)

	public clone(): IMapData {
		return new MapData(
			<HTMLImageElement | SDImageBitmap | ArrayBuffer>this.image,
			{
				asData: this.asData,
				data: this.data,
				blob: this.blob,
				wrapS: this.wrapS,
				wrapT: this.wrapT,
				minFilter: this.minFilter,
				magFilter: this.magFilter,
				center: this.center,
				color: this.color,
				offset: this.offset,
				repeat: this.repeat,
				rotation: this.rotation,
				texCoord: this.texCoord,
				flipY: this.flipY,
			},
			this.id,
			this.version,
		);
	}

	// #endregion Public Methods (1)
}
