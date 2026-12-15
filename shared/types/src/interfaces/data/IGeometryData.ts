import {mat4} from "gl-matrix";
import {type Color} from "../..";
import {type IBox} from "../math/IBox";
import {type IPulseEffectDefinition} from "../renderingEngine/IPulseEffectDefinition";
import {type ITreeNode} from "../tree-node/ITreeNode";
import {type ITreeNodeData} from "../tree-node/ITreeNodeData";
import {type IMaterialAbstractData} from "./material/IMaterialAbstractData";

export enum PRIMITIVE_MODE {
	POINTS = 0,
	LINES = 1,
	LINE_LOOP = 2,
	LINE_STRIP = 3,
	TRIANGLES = 4,
	TRIANGLE_STRIP = 5,
	TRIANGLE_FAN = 6,
}

export interface IAttributeData extends ITreeNodeData {
	// #region Properties (15)

	readonly array:
		| Int8Array
		| Uint8Array
		| Int16Array
		| Uint16Array
		| Uint32Array
		| Float32Array;
	readonly byteOffset: number;
	readonly byteStride?: number;
	readonly count: number;
	readonly elementBytes: number;
	readonly itemBytes: number;
	readonly itemSize: number;
	readonly max: number[];
	readonly min: number[];
	readonly morphAttributeData: IAttributeData[];
	readonly normalized: boolean;
	readonly sparse?: boolean;
	readonly sparseIndices?:
		| Int8Array
		| Uint8Array
		| Int16Array
		| Uint16Array
		| Uint32Array
		| Float32Array;
	readonly sparseValues?:
		| Int8Array
		| Uint8Array
		| Int16Array
		| Uint16Array
		| Uint32Array
		| Float32Array;
	readonly target: number | undefined;

	// #endregion Properties (15)

	// #region Public Methods (1)

	clone(): IAttributeData;

	// #endregion Public Methods (1)
}

export interface IPrimitiveData extends ITreeNodeData {
	// #region Properties (3)

	readonly attributes: {
		[key: string]: IAttributeData;
	};

	boundingBox: IBox;
	indices: IAttributeData | null;

	// #endregion Properties (3)

	// #region Public Methods (2)

	clone(): IPrimitiveData;
	computeBoundingBox(matrix: mat4): IBox;

	// #endregion Public Methods (2)
}

export interface IGeometryData extends ITreeNodeData {
	// #region Properties (11)

	readonly mode: PRIMITIVE_MODE;
	readonly primitive: IPrimitiveData;

	attributeMaterial: IMaterialAbstractData | null;
	/**
	 * Whether the viewer may draw the geometry as part of a static batch
	 * together with other geometry (default: true).
	 *
	 * Set it to false for geometry whose vertices are changed in place
	 * between scene updates, such as the lines of the drawing tools: a batch
	 * holds a copy of the vertices.
	 *
	 * Set it before the geometry is added to the scene. To change it later,
	 * call `updateVersion()` afterwards, so the batches are built again.
	 */
	batchable: boolean;
	boundingBox: IBox;
	/**
	 * Whether the geometry draws into the shadow map.
	 * (default: true for triangle primitives, false for lines and points)
	 *
	 * Set it to true to let a line or point geometry cast a shadow, then call `updateVersion()`.
	 */
	castShadow: boolean;
	instantiable: boolean;
	instanceHash?: string;
	/**
	 * Column-major 4x4 matrix positioning this occurrence relative to the
	 * shared instance geometry. Set when the occurrence was detected as a
	 * baked-transform copy of another primitive: this geometry then shares
	 * the source primitive, and rendering applies worldMatrix * offset.
	 */
	instanceOffsetMatrix?: number[];
	instanceColors: Color[];
	/**
	 * Effect materials, the last one is drawn.
	 * An entry with `remerge` is a merge of the geometry's own material:
	 * when `material` of the geometry is set, `remerge` computes the entry's material again.
	 */
	effectMaterials: {
		material: IMaterialAbstractData;
		token: string;
		/** Set: the effect applies to the occurrence under this node only. */
		nodeId?: string;
		/** The node of `nodeId`, so a general update can find the occurrence again. */
		node?: ITreeNode;
		remerge?: (
			original: IMaterialAbstractData | null,
		) => IMaterialAbstractData;
	}[];
	effectPulses: {effect: IPulseEffectDefinition; token: string}[];
	material: IMaterialAbstractData | null;
	materialVariants: {material: IMaterialAbstractData; variant: number}[];
	morphWeights: number[];
	receiveShadow: boolean;
	renderOrder: number;
	standardMaterial: IMaterialAbstractData | null;

	// #endregion Properties (11)

	// #region Public Methods (1)

	clone(): IGeometryData;

	// #endregion Public Methods (1)
}
