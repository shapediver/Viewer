import {Box, type IBox} from "@shapediver/viewer.shared.math";
import {
	type Color,
	type IAttributeData,
	type IGeometryData,
	type IMaterialAbstractData,
	type IPrimitiveData,
	type IPulseEffectDefinition,
	PRIMITIVE_MODE,
} from "@shapediver/viewer.shared.types";
import {mat4, quat, vec3} from "gl-matrix";
import {AbstractTreeNodeData} from "../AbstractTreeNodeData";

export class AttributeData
	extends AbstractTreeNodeData
	implements IAttributeData
{
	private readonly _array:
		| Int8Array
		| Uint8Array
		| Int16Array
		| Uint16Array
		| Uint32Array
		| Float32Array;
	private readonly _byteOffset: number;
	private readonly _byteStride?: number;
	private readonly _count: number;
	private readonly _elementBytes: number;
	private readonly _itemBytes: number;
	private readonly _itemSize: number;
	private readonly _max: number[] = [];
	private readonly _min: number[] = [];
	private readonly _morphAttributeData: IAttributeData[] = [];
	private readonly _normalized: boolean;
	private readonly _sparse?: boolean;
	private readonly _sparseIndices?:
		| Int8Array
		| Uint8Array
		| Int16Array
		| Uint16Array
		| Uint32Array
		| Float32Array;
	private readonly _sparseValues?:
		| Int8Array
		| Uint8Array
		| Int16Array
		| Uint16Array
		| Uint32Array
		| Float32Array;
	private readonly _target?: number;

	/**
	 * Creates an attribute data object.
	 *
	 * @param _array the array of the data
	 * @param _itemSize the size
	 * @param _hasOffset notifier if there is an offset
	 * @param _offset the offset
	 * @param _stride the stride
	 * @param _normalized boolean if the data is normalized
	 */
	constructor(
		array:
			| Int8Array
			| Uint8Array
			| Int16Array
			| Uint16Array
			| Uint32Array
			| Float32Array,
		itemSize: number,
		itemBytes: number,
		byteOffset: number,
		elementBytes: number,
		normalized: boolean,
		count: number,
		min: number[] = [],
		max: number[] = [],
		byteStride?: number,
		target?: number,
		sparse?: boolean,
		sparseIndices?:
			| Int8Array
			| Uint8Array
			| Int16Array
			| Uint16Array
			| Uint32Array
			| Float32Array,
		sparseValues?:
			| Int8Array
			| Uint8Array
			| Int16Array
			| Uint16Array
			| Uint32Array
			| Float32Array,
		morphAttributeData: IAttributeData[] = [],
		id?: string,
		version?: string,
	) {
		super(id, version);
		this._array = array;
		this._itemSize = itemSize;
		this._itemBytes = itemBytes;
		this._byteOffset = byteOffset;
		this._elementBytes = elementBytes;
		this._normalized = normalized;
		this._count = count;
		this._min = min;
		this._max = max;
		this._byteStride = byteStride;
		this._target = target;
		this._sparse = sparse;
		this._sparseIndices = sparseIndices;
		this._sparseValues = sparseValues;
		this._morphAttributeData = morphAttributeData;
	}

	public get array():
		| Int8Array
		| Uint8Array
		| Int16Array
		| Uint16Array
		| Uint32Array
		| Float32Array {
		return this._array;
	}

	public get byteOffset(): number {
		return this._byteOffset;
	}

	public get byteStride(): number | undefined {
		return this._byteStride;
	}

	public get count(): number {
		return this._count;
	}

	public get elementBytes(): number {
		return this._elementBytes;
	}

	public get itemBytes(): number {
		return this._itemBytes;
	}

	public get itemSize(): number {
		return this._itemSize;
	}

	public get max(): number[] {
		return this._max;
	}

	public get min(): number[] {
		return this._min;
	}

	public get morphAttributeData(): IAttributeData[] {
		return this._morphAttributeData;
	}

	public get normalized(): boolean {
		return this._normalized;
	}

	public get sparse(): boolean | undefined {
		return this._sparse;
	}

	public get sparseIndices():
		| Int8Array
		| Uint8Array
		| Int16Array
		| Uint16Array
		| Uint32Array
		| Float32Array
		| undefined {
		return this._sparseIndices;
	}

	public get sparseValues():
		| Int8Array
		| Uint8Array
		| Int16Array
		| Uint16Array
		| Uint32Array
		| Float32Array
		| undefined {
		return this._sparseValues;
	}

	public get target(): number | undefined {
		return this._target;
	}

	/**
	 * Clones the attribute data.
	 */
	public clone(): IAttributeData {
		return new AttributeData(
			this._array,
			this._itemSize,
			this._itemBytes,
			this._byteOffset,
			this._elementBytes,
			this._normalized,
			this._count,
			this._min,
			this._max,
			this._byteStride,
			this._target,
			this._sparse,
			this._sparseIndices,
			this._sparseValues,
			this._morphAttributeData,
			this.id,
			this.version,
		);
	}
}

export class GeometryData
	extends AbstractTreeNodeData
	implements IGeometryData
{
	private readonly _mode: PRIMITIVE_MODE = PRIMITIVE_MODE.TRIANGLES;
	private readonly _primitive: IPrimitiveData;

	private _attributeMaterial: IMaterialAbstractData | null = null;
	private _batchable: boolean = true;
	private _boundingBox: IBox = new Box();
	private _castShadow: boolean = true;
	private _effectMaterials: IGeometryData["effectMaterials"] = [];
	private _effectPulses: {effect: IPulseEffectDefinition; token: string}[] =
		[];
	private _instanceColors: Color[] = [];
	private _instanceHash?: string;
	private _instanceOffsetMatrix?: number[];
	private _instantiable: boolean = false;
	private _material: IMaterialAbstractData | null = null;
	private _materialVariants: {
		material: IMaterialAbstractData;
		variant: number;
	}[] = [];
	private _morphWeights: number[] = [];
	private _receiveShadow: boolean = true;
	private _renderOrder: number = 0;
	private _standardMaterial: IMaterialAbstractData | null = null;

	/**
	 * Creates a geometry data object.
	 *
	 * @param _primitive the primitive
	 * @param id the id
	 */
	constructor(
		primitive: IPrimitiveData,
		mode: PRIMITIVE_MODE = PRIMITIVE_MODE.TRIANGLES,
		material: IMaterialAbstractData | null = null,
		morphWeights: number[] = [],
		attributeMaterial: IMaterialAbstractData | null = null,
		castShadow?: boolean,
		receiveShadow: boolean = true,
		id?: string,
		version?: string,
	) {
		super(id, version);
		this._primitive = primitive;
		// SS-10683: a line or a point casts a one-pixel shadow at most, so only
		// triangles cast by default
		this._castShadow =
			castShadow ??
			(mode === PRIMITIVE_MODE.TRIANGLES ||
				mode === PRIMITIVE_MODE.TRIANGLE_STRIP ||
				mode === PRIMITIVE_MODE.TRIANGLE_FAN);
		this._boundingBox = this.primitive.boundingBox.clone();
		this._morphWeights = morphWeights;
		this._receiveShadow = receiveShadow;

		this._mode = mode;
		this._material = material;
		this._standardMaterial = material;
		this._attributeMaterial = attributeMaterial;
	}

	public get attributeMaterial(): IMaterialAbstractData | null {
		return this._attributeMaterial;
	}

	public set attributeMaterial(value: IMaterialAbstractData | null) {
		this._attributeMaterial = value;
	}

	public get boundingBox(): IBox {
		return this._boundingBox;
	}

	public get batchable(): boolean {
		return this._batchable;
	}

	public set batchable(value: boolean) {
		this._batchable = value;
	}

	public get castShadow(): boolean {
		return this._castShadow;
	}

	public set castShadow(value: boolean) {
		this._castShadow = value;
	}

	public get effectMaterials(): IGeometryData["effectMaterials"] {
		return this._effectMaterials;
	}

	/**
	 * The effect material shown by the occurrence under the given node: the
	 * last entry for that node, or the last entry without a node (an entry
	 * pushed directly applies to every occurrence).
	 */
	public effectMaterialFor(
		nodeId?: string,
	): IMaterialAbstractData | undefined {
		for (let i = this._effectMaterials.length - 1; i >= 0; i--) {
			const entry = this._effectMaterials[i];
			if (entry.nodeId === undefined || entry.nodeId === nodeId)
				return entry.material;
		}
		return undefined;
	}

	public get effectPulses(): {
		effect: IPulseEffectDefinition;
		token: string;
	}[] {
		return this._effectPulses;
	}

	public get instanceColors(): Color[] {
		return this._instanceColors;
	}

	public set instanceColors(value: Color[]) {
		this._instanceColors = value;
	}

	public get instanceHash(): string | undefined {
		return this._instanceHash;
	}

	public set instanceHash(value: string | undefined) {
		this._instanceHash = value;
	}

	public get instanceOffsetMatrix(): number[] | undefined {
		return this._instanceOffsetMatrix;
	}

	public set instanceOffsetMatrix(value: number[] | undefined) {
		this._instanceOffsetMatrix = value;
	}

	public get instantiable(): boolean {
		return this._instantiable;
	}

	public set instantiable(value: boolean) {
		this._instantiable = value;
	}

	public get material(): IMaterialAbstractData | null {
		return this._material;
	}

	public set material(value: IMaterialAbstractData | null) {
		this._material = value;
		for (const entry of this._effectMaterials) {
			if (entry.remerge) entry.material = entry.remerge(value);
		}
	}

	public get materialVariants(): {
		material: IMaterialAbstractData;
		variant: number;
	}[] {
		return this._materialVariants;
	}

	public get mode(): PRIMITIVE_MODE {
		return this._mode;
	}

	public get morphWeights(): number[] {
		return this._morphWeights;
	}

	public set morphWeights(value: number[]) {
		this._morphWeights = value;
	}

	public get primitive(): IPrimitiveData {
		return this._primitive;
	}

	public get receiveShadow(): boolean {
		return this._receiveShadow;
	}

	public set receiveShadow(value: boolean) {
		this._receiveShadow = value;
	}

	public get renderOrder(): number {
		return this._renderOrder;
	}

	public set renderOrder(value: number) {
		this._renderOrder = value;
	}

	public get standardMaterial(): IMaterialAbstractData | null {
		return this._standardMaterial;
	}

	public set standardMaterial(value: IMaterialAbstractData | null) {
		this._standardMaterial = value;
	}

	/**
	 * Clones the scene graph data.
	 */
	public clone(): IGeometryData {
		const geometryData = new GeometryData(
			this._primitive,
			this._mode,
			this._material,
			this._morphWeights,
			this._attributeMaterial,
			this._castShadow,
			this._receiveShadow,
		);
		geometryData.batchable = this._batchable;
		geometryData.instantiable = this._instantiable;
		geometryData.instanceHash = this._instanceHash;
		geometryData.instanceOffsetMatrix = this._instanceOffsetMatrix;
		geometryData.instanceColors = this._instanceColors;
		return geometryData;
	}

	public intersect(origin: vec3, direction: vec3): number | null {
		if (this.mode !== PRIMITIVE_MODE.TRIANGLES) return null;
		return this.boundingBox.intersect(origin, direction);
	}
}

export class PrimitiveData
	extends AbstractTreeNodeData
	implements IPrimitiveData
{
	private readonly _attributes: {
		[key: string]: IAttributeData;
	} = {};

	private _boundingBoxes: {
		matrix: mat4;
		boundingBox: IBox;
	}[] = [];
	private _identityBoundingBox?: IBox;
	private _indices: IAttributeData | null = null;

	/**
	 * Creates a primitive data object.
	 *
	 * @param _attributes the attributes as key-value pairs
	 * @param _indices the indices
	 */
	constructor(
		attributes: {
			[key: string]: IAttributeData;
		} = {},
		indices: IAttributeData | null = null,
		id?: string,
		version?: string,
	) {
		super(id, version);
		this._attributes = attributes;
		this._indices = indices;
	}

	public get attributes(): {
		[key: string]: IAttributeData;
	} {
		return this._attributes;
	}

	public get boundingBox(): IBox {
		if (this._identityBoundingBox) return this._identityBoundingBox;
		const boundingBox = this.computeBoundingBox(mat4.create());
		// Kept as long as the cache of computeBoundingBox is: a primitive
		// without a position has no cached box either.
		if (this._attributes["POSITION"])
			this._identityBoundingBox = boundingBox;
		return boundingBox;
	}

	public get indices(): IAttributeData | null {
		return this._indices;
	}

	public set indices(value: IAttributeData | null) {
		this._indices = value;
	}

	/**
	 * Clones the primitive data.
	 */
	public clone(): IPrimitiveData {
		const attributes: {
			[key: string]: IAttributeData;
		} = {};
		for (const attribute in this._attributes)
			attributes[attribute] = <IAttributeData>(
				this._attributes[attribute].clone()
			);

		return new PrimitiveData(
			attributes,
			<AttributeData>this._indices,
			this.id,
			this.version,
		);
	}

	public clearBoundingBoxCache(): void {
		this._boundingBoxes.length = 0;
		this._identityBoundingBox = undefined;
	}

	public updateVersion(): void {
		this.clearBoundingBoxCache();
		super.updateVersion();
	}

	public computeBoundingBox(matrix: mat4): IBox {
		const res = this._boundingBoxes.find((b) =>
			mat4.equals(matrix, b.matrix),
		);
		if (res) return res.boundingBox;

		if (this._attributes["POSITION"]) {
			if (
				this._attributes["POSITION"].min.length === 3 &&
				this._attributes["POSITION"].max.length === 3 &&
				mat4.equals(matrix, mat4.create())
			) {
				const boundingBox = new Box(
					vec3.fromValues(
						this._attributes["POSITION"].min[0],
						this._attributes["POSITION"].min[1],
						this._attributes["POSITION"].min[2],
					),
					vec3.fromValues(
						this._attributes["POSITION"].max[0],
						this._attributes["POSITION"].max[1],
						this._attributes["POSITION"].max[2],
					),
				);
				this._boundingBoxes.push({
					boundingBox,
					matrix: mat4.clone(matrix),
				});
				return boundingBox;
			} else if (mat4.equals(matrix, mat4.create())) {
				const boundingBox = new Box();
				boundingBox.setFromAttributeArray(
					this._attributes["POSITION"].array,
					this._attributes["POSITION"].byteStride,
					this._attributes["POSITION"].itemBytes,
				);
				this._boundingBoxes.push({
					boundingBox,
					matrix: mat4.clone(matrix),
				});
				return boundingBox;
			} else if (
				quat.equals(
					mat4.getRotation(quat.create(), matrix),
					quat.create(),
				)
			) {
				const identityBB = this.computeBoundingBox(mat4.create());
				const boundingBox = identityBB.clone().applyMatrix(matrix);
				this._boundingBoxes.push({
					boundingBox,
					matrix: mat4.clone(matrix),
				});
				return boundingBox;
			} else {
				const boundingBox = new Box();
				boundingBox.setFromAttributeArray(
					this._attributes["POSITION"].array,
					this._attributes["POSITION"].byteStride,
					this._attributes["POSITION"].itemBytes,
					matrix,
				);
				this._boundingBoxes.push({
					boundingBox,
					matrix: mat4.clone(matrix),
				});
				return boundingBox;
			}
		}
		return new Box();
	}
}
