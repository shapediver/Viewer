import * as THREE from "three";
import {
	buildDrawRanges,
	canPatchBatchMaterial,
	countGeometryUsers,
	isBatchRangeMaterial,
	markBatchRangeMaterial,
	RangeGeometry,
	SHARED_VERTEX,
} from "./batchDrawRanges";
import {TypedCopyBatchedMesh} from "./TypedCopyBatchedMesh";

interface Internals {
	_geometryCount: number;
	_maxVertexCount: number;
	_maxInstanceCount: number;
	_instanceInfo: {
		active: boolean;
		visible: boolean;
		geometryIndex: number;
	}[];
	_geometryInfo: {
		active: boolean;
		vertexStart: number;
		reservedVertexCount: number;
		reservedIndexCount: number;
		start: number;
		count: number;
	}[];
	_multiDrawStarts: Int32Array;
	_multiDrawCounts: Int32Array;
	_multiDrawCount: number;
	_indirectTexture: THREE.DataTexture | null;
}

type RenderArguments = Parameters<THREE.BatchedMesh["onBeforeRender"]>;

function integerTexture(side: number, fill: number): THREE.DataTexture {
	const data = new Uint32Array(side * side);
	if (fill !== 0) data.fill(fill);
	const texture = new THREE.DataTexture(
		data,
		side,
		side,
		THREE.RedIntegerFormat,
		THREE.UnsignedIntType,
	);
	texture.needsUpdate = true;
	return texture;
}

/**
 * A static batch that draws neighbouring visible members as one range
 * (SS-10682).
 *
 * three.js draws one sub-draw per visible member, and for a blended batch it
 * also tests, sorts and uploads every member on every frame. Here the draw
 * list is built once per scene change, in buffer order. The shader of a
 * batch material reads the member of a vertex from `vertexMembers`, so a
 * sub-draw may hold several members.
 *
 * A pass whose material does not carry that shader patch (shadow depth, the
 * normal pass, outline) keeps three.js's own list.
 */
export class SDBatchedMesh extends TypedCopyBatchedMesh {
	/**
	 * Draw ranges. False restores three.js's per-member list. The table stays
	 * current either way, because the shader always reads it.
	 */
	public useRanges = true;
	/** Goes up whenever membership, visibility or the geometry of a member changes. */
	public listVersion = 0;
	/** Range lists built so far. Counted by the tests. */
	public rangeRebuilds = 0;
	/** The member of each vertex. `sdVertexMembers` of the batch shader. */
	public readonly vertexMembersUniform: {value: THREE.DataTexture};

	private _tableVersion = -1;
	private _rangesVersion = -1;
	private _tableSide = 0;
	private _tableData: Uint32Array;
	/** What the table holds for a geometry: its first vertex, size and member. */
	private _written = new Map<
		number,
		{start: number; size: number; owner: number}
	>();
	private _rangeStarts: Int32Array;
	private _rangeCounts: Int32Array;
	private _rangeElements: number[] = [];
	private _rangeBytes = 0;
	private _rangeCount = 0;
	private _rangeIndirect: THREE.DataTexture;
	private _rangeIndirectSide: number;
	private _saved: {
		starts: Int32Array;
		counts: Int32Array;
		count: number;
		indirect: THREE.DataTexture | null;
	} | null = null;

	constructor(
		maxInstanceCount: number,
		maxVertexCount: number,
		maxIndexCount: number,
		material?: THREE.Material,
	) {
		super(maxInstanceCount, maxVertexCount, maxIndexCount, material);
		this._tableSide = Math.max(1, Math.ceil(Math.sqrt(maxVertexCount)));
		const table = integerTexture(this._tableSide, SHARED_VERTEX);
		this._tableData = table.image.data as unknown as Uint32Array;
		this.vertexMembersUniform = {value: table};
		this._rangeStarts = new Int32Array(maxInstanceCount);
		this._rangeCounts = new Int32Array(maxInstanceCount);
		this._rangeIndirectSide = Math.max(
			1,
			Math.ceil(Math.sqrt(maxInstanceCount)),
		);
		this._rangeIndirect = integerTexture(this._rangeIndirectSide, 0);
		// A material that cannot take the patch stays on three.js's list.
		if (material && canPatchBatchMaterial(material))
			markBatchRangeMaterial(material);
	}

	override addInstance(geometryId: number): number {
		const id = super.addInstance(geometryId);
		this.listVersion++;
		return id;
	}

	override deleteInstance(instanceId: number): this {
		super.deleteInstance(instanceId);
		this.listVersion++;
		return this;
	}

	override setVisibleAt(instanceId: number, visible: boolean): this {
		if (this.getVisibleAt(instanceId) !== visible) this.listVersion++;
		return super.setVisibleAt(instanceId, visible);
	}

	override setGeometryIdAt(instanceId: number, geometryId: number): this {
		super.setGeometryIdAt(instanceId, geometryId);
		this.listVersion++;
		return this;
	}

	override setGeometryAt(
		geometryId: number,
		geometry: THREE.BufferGeometry,
	): number {
		const id = super.setGeometryAt(geometryId, geometry);
		this.listVersion++;
		return id;
	}

	override deleteGeometry(geometryId: number): this {
		super.deleteGeometry(geometryId);
		this.listVersion++;
		return this;
	}

	override optimize(): this {
		super.optimize();
		this.listVersion++;
		return this;
	}

	override setGeometrySize(
		maxVertexCount: number,
		maxIndexCount: number,
	): void {
		this.restoreList();
		super.setGeometrySize(maxVertexCount, maxIndexCount);
		this.listVersion++;
		const side = Math.max(1, Math.ceil(Math.sqrt(maxVertexCount)));
		if (side !== this._tableSide) {
			const old = this.vertexMembersUniform.value;
			this._tableSide = side;
			const table = integerTexture(side, SHARED_VERTEX);
			this._tableData = table.image.data as unknown as Uint32Array;
			this.vertexMembersUniform.value = table;
			this._written.clear();
			old.dispose();
		}
	}

	override setInstanceCount(maxInstanceCount: number): void {
		this.restoreList();
		super.setInstanceCount(maxInstanceCount);
		this.listVersion++;
		this._rangeStarts = new Int32Array(maxInstanceCount);
		this._rangeCounts = new Int32Array(maxInstanceCount);
		this._rangeIndirect.dispose();
		this._rangeIndirectSide = Math.max(
			1,
			Math.ceil(Math.sqrt(maxInstanceCount)),
		);
		this._rangeIndirect = integerTexture(this._rangeIndirectSide, 0);
		this._rangesVersion = -1;
	}

	/** Whether a draw with the batch's own material uses the range list. */
	public get drawsRanges(): boolean {
		const material = this.material as THREE.Material & {
			wireframe?: boolean;
		};
		return (
			this.useRanges &&
			isBatchRangeMaterial(material) &&
			!material.wireframe
		);
	}

	/** Ranges in the current draw list, as of the last draw with the range shader. */
	public get drawRangeCount(): number {
		return this._rangeCount;
	}

	/** Free the textures of the table and the range list. */
	public disposeRangeTextures(): void {
		this.restoreList();
		this.vertexMembersUniform.value.dispose();
		this._rangeIndirect.dispose();
	}

	override dispose(): this {
		this.restoreList();
		super.dispose();
		this.disposeRangeTextures();
		return this;
	}

	override onBeforeRender(...args: RenderArguments): void {
		const [, , , geometry, material] = args;
		if (!isBatchRangeMaterial(material)) {
			this.restoreList();
			super.onBeforeRender(...args);
			return;
		}
		this.syncTable();
		if (
			!this.useRanges ||
			(material as THREE.Material & {wireframe?: boolean}).wireframe
		) {
			this.restoreList();
			super.onBeforeRender(...args);
			return;
		}
		this.syncRanges(geometry);
		if (this._saved) return;
		const internals = this as unknown as Internals;
		this._saved = {
			starts: internals._multiDrawStarts,
			counts: internals._multiDrawCounts,
			count: internals._multiDrawCount,
			indirect: internals._indirectTexture,
		};
		internals._multiDrawStarts = this._rangeStarts;
		internals._multiDrawCounts = this._rangeCounts;
		internals._multiDrawCount = this._rangeCount;
		internals._indirectTexture = this._rangeIndirect;
	}

	override onAfterRender(): void {
		this.restoreList();
	}

	/** Point three.js back at its own per-member list. */
	private restoreList(): void {
		if (!this._saved) return;
		const internals = this as unknown as Internals;
		internals._multiDrawStarts = this._saved.starts;
		internals._multiDrawCounts = this._saved.counts;
		internals._multiDrawCount = this._saved.count;
		internals._indirectTexture = this._saved.indirect;
		this._saved = null;
	}

	/** Write the vertex table rows of geometries whose member changed. */
	private syncTable(): void {
		if (this._tableVersion === this.listVersion) return;
		this._tableVersion = this.listVersion;
		const internals = this as unknown as Internals;
		const geometries = internals._geometryInfo;
		const instances = internals._instanceInfo;
		const users = countGeometryUsers(instances, geometries.length);
		const owners = new Array<number>(geometries.length).fill(SHARED_VERTEX);
		for (let i = 0; i < instances.length; i++) {
			const instance = instances[i];
			if (instance.active && users[instance.geometryIndex] === 1)
				owners[instance.geometryIndex] = i;
		}
		let changed = false;
		for (let g = 0; g < geometries.length; g++) {
			const info = geometries[g];
			if (!info.active) {
				this._written.delete(g);
				continue;
			}
			const owner = owners[g];
			const row = this._written.get(g);
			if (
				row &&
				row.start === info.vertexStart &&
				row.size === info.reservedVertexCount &&
				row.owner === owner
			)
				continue;
			this._tableData.fill(
				owner,
				info.vertexStart,
				info.vertexStart + info.reservedVertexCount,
			);
			this._written.set(g, {
				start: info.vertexStart,
				size: info.reservedVertexCount,
				owner,
			});
			changed = true;
		}
		if (changed) this.vertexMembersUniform.value.needsUpdate = true;
	}

	/** Rebuild the range list when the list version moved. */
	private syncRanges(batchGeometry: THREE.BufferGeometry): void {
		const index = batchGeometry.getIndex();
		const bytes = index ? index.array.BYTES_PER_ELEMENT : 1;
		if (
			this._rangesVersion === this.listVersion &&
			this._rangeBytes === bytes
		)
			return;
		const internals = this as unknown as Internals;
		const indexed = index !== null;
		if (this._rangesVersion !== this.listVersion) {
			const geometries: RangeGeometry[] = internals._geometryInfo.map(
				(info) => ({
					active: info.active,
					start: info.start,
					count: info.count,
					reserved: indexed
						? info.reservedIndexCount
						: info.reservedVertexCount,
				}),
			);
			const ranges = buildDrawRanges(
				internals._instanceInfo,
				geometries,
				indexed,
			);
			const indirect = this._rangeIndirect.image
				.data as unknown as Uint32Array;
			this._rangeElements = [];
			for (let r = 0; r < ranges.starts.length; r++) {
				this._rangeElements.push(ranges.starts[r]);
				this._rangeCounts[r] = ranges.counts[r];
				indirect[r] = ranges.firsts[r];
			}
			this._rangeCount = ranges.starts.length;
			this._rangeIndirect.needsUpdate = true;
			this._rangesVersion = this.listVersion;
			this.rangeRebuilds++;
		}
		for (let r = 0; r < this._rangeCount; r++)
			this._rangeStarts[r] = this._rangeElements[r] * bytes;
		this._rangeBytes = bytes;
		// A pass in progress keeps pointing at these arrays.
		if (this._saved)
			(this as unknown as Internals)._multiDrawCount = this._rangeCount;
	}
}
