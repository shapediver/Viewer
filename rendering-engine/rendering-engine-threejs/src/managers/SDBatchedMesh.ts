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

/** Members in a leaf of the pick tree. */
const PICK_LEAF_SIZE = 4;

const _pickMesh = new THREE.Mesh();
const _pickIntersects: THREE.Intersection[] = [];
const _pickRay = new THREE.Ray();
const _pickInverse = new THREE.Matrix4();
const _pickMatrix = new THREE.Matrix4();
const _pickBox = new THREE.Box3();
const _pickMemberBox = new THREE.Box3();
const _storedMatrix = new THREE.Matrix4();

/** Put the element at `nth` of `perm[from, to)` where a sort by `key` would, smaller keys before it. */
function selectNth(
	perm: Int32Array,
	from: number,
	to: number,
	nth: number,
	key: (k: number) => number,
): void {
	let lo = from;
	let hi = to - 1;
	while (lo < hi) {
		const pivot = key(perm[(lo + hi) >> 1]);
		let i = lo;
		let j = hi;
		while (i <= j) {
			while (key(perm[i]) < pivot) i++;
			while (key(perm[j]) > pivot) j--;
			if (i <= j) {
				const t = perm[i];
				perm[i] = perm[j];
				perm[j] = t;
				i++;
				j--;
			}
		}
		if (nth <= j) hi = j;
		else if (nth >= i) lo = i;
		else return;
	}
}

/** A box tree over the members of a batch, in the local space of the batch. */
interface PickTree {
	/** min x, y, z, max x, y, z per member, by position in `order`. */
	memberBoxes: Float64Array;
	/** Member ids, grouped by leaf. */
	order: Int32Array;
	/** min x, y, z, max x, y, z per node. */
	nodeBoxes: Float64Array;
	/** Index of the left child, -1 for a leaf. */
	nodeLeft: Int32Array;
	nodeRight: Int32Array;
	/** First position in `order` and count, for a leaf. */
	nodeStart: Int32Array;
	nodeCount: Int32Array;
}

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
	/** Pick trees built so far. Counted by the tests. */
	public pickTreeBuilds = 0;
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
	/**
	 * Goes up when membership or the box of a member changes. Not for
	 * visibility, which the pick filters, so a hover does not rebuild the tree.
	 */
	private _pickVersion = 0;
	private _pickTree: PickTree | null = null;
	private _pickTreeVersion = -1;
	/** `_pickVersion` at the previous pick that found the tree stale. */
	private _pickSeenVersion = -1;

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
		this._pickVersion++;
		return id;
	}

	override deleteInstance(instanceId: number): this {
		super.deleteInstance(instanceId);
		this.listVersion++;
		this._pickVersion++;
		return this;
	}

	override setVisibleAt(instanceId: number, visible: boolean): this {
		if (this.getVisibleAt(instanceId) !== visible) this.listVersion++;
		return super.setVisibleAt(instanceId, visible);
	}

	override setMatrixAt(instanceId: number, matrix: THREE.Matrix4): this {
		// Moves a pick box, not the draw list: `listVersion` stays. A matrix
		// that is already stored (a hover writes it back) moves nothing. The
		// store holds float32. NaN equals NaN here, so a broken matrix written
		// back does not rebuild the tree either.
		const stored = this.getMatrixAt(instanceId, _storedMatrix).elements;
		const next = matrix.elements;
		for (let k = 0; k < 16; k++) {
			const value = Math.fround(next[k]);
			if (
				stored[k] !== value &&
				!(Number.isNaN(stored[k]) && Number.isNaN(value))
			) {
				this._pickVersion++;
				break;
			}
		}
		return super.setMatrixAt(instanceId, matrix);
	}

	override setGeometryIdAt(instanceId: number, geometryId: number): this {
		super.setGeometryIdAt(instanceId, geometryId);
		this.listVersion++;
		this._pickVersion++;
		return this;
	}

	override setGeometryAt(
		geometryId: number,
		geometry: THREE.BufferGeometry,
	): number {
		const id = super.setGeometryAt(geometryId, geometry);
		this.listVersion++;
		this._pickVersion++;
		return id;
	}

	override deleteGeometry(geometryId: number): this {
		super.deleteGeometry(geometryId);
		this.listVersion++;
		this._pickVersion++;
		return this;
	}

	override optimize(): this {
		super.optimize();
		this.listVersion++;
		this._pickVersion++;
		return this;
	}

	override setGeometrySize(
		maxVertexCount: number,
		maxIndexCount: number,
	): void {
		this.restoreList();
		super.setGeometrySize(maxVertexCount, maxIndexCount);
		this.listVersion++;
		this._pickVersion++;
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
		this._pickVersion++;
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

	/**
	 * `BatchedMesh.raycast` tests every member: it rebuilds a matrix, a box and
	 * a sphere for each one and calls `Mesh.raycast`, so a hover over a batch
	 * of thousands of members costs thousands of tests. Here a box tree, built
	 * once the batch held still for a pick (see `syncPickTree`), finds the
	 * members whose box the ray hits, and only those run three.js's per-member test, in the same order,
	 * so the hits are the same.
	 */
	override raycast(
		raycaster: THREE.Raycaster,
		intersects: THREE.Intersection[],
	): void {
		_pickInverse.copy(this.matrixWorld);
		if (_pickInverse.determinant() === 0) {
			super.raycast(raycaster, intersects);
			return;
		}
		_pickInverse.invert();
		const tree = this.syncPickTree();
		if (!tree) {
			super.raycast(raycaster, intersects);
			return;
		}
		_pickRay.copy(raycaster.ray).applyMatrix4(_pickInverse);

		const ids: number[] = [];
		const stack = [0];
		while (stack.length > 0) {
			const node = stack.pop() as number;
			const b = tree.nodeBoxes;
			_pickBox.min.set(b[node * 6], b[node * 6 + 1], b[node * 6 + 2]);
			_pickBox.max.set(b[node * 6 + 3], b[node * 6 + 4], b[node * 6 + 5]);
			if (!_pickRay.intersectsBox(_pickBox)) continue;
			if (tree.nodeLeft[node] >= 0) {
				stack.push(tree.nodeLeft[node], tree.nodeRight[node]);
				continue;
			}
			const start = tree.nodeStart[node];
			for (let k = start; k < start + tree.nodeCount[node]; k++) {
				const m = tree.memberBoxes;
				_pickBox.min.set(m[k * 6], m[k * 6 + 1], m[k * 6 + 2]);
				_pickBox.max.set(m[k * 6 + 3], m[k * 6 + 4], m[k * 6 + 5]);
				if (_pickRay.intersectsBox(_pickBox)) ids.push(tree.order[k]);
			}
		}
		if (ids.length === 0) return;
		ids.sort((a, b) => a - b);

		const internals = this as unknown as Internals;
		const instances = internals._instanceInfo;
		const geometries = internals._geometryInfo;
		const batchGeometry = this.geometry;
		_pickMesh.material = this.material;
		_pickMesh.geometry.index = batchGeometry.index;
		_pickMesh.geometry.attributes = batchGeometry.attributes;
		if (_pickMesh.geometry.boundingBox === null)
			_pickMesh.geometry.boundingBox = new THREE.Box3();
		if (_pickMesh.geometry.boundingSphere === null)
			_pickMesh.geometry.boundingSphere = new THREE.Sphere();

		for (const i of ids) {
			const instance = instances[i];
			if (!instance.visible || !instance.active) continue;
			const geometryId = instance.geometryIndex;
			const info = geometries[geometryId];
			_pickMesh.geometry.setDrawRange(info.start, info.count);
			this.getMatrixAt(i, _pickMesh.matrixWorld).premultiply(
				this.matrixWorld,
			);
			this.getBoundingBoxAt(geometryId, _pickMesh.geometry.boundingBox);
			this.getBoundingSphereAt(
				geometryId,
				_pickMesh.geometry.boundingSphere,
			);
			_pickMesh.raycast(raycaster, _pickIntersects);
			for (let j = 0; j < _pickIntersects.length; j++) {
				const intersect = _pickIntersects[j];
				intersect.object = this;
				intersect.batchId = i;
				intersects.push(intersect);
			}
			_pickIntersects.length = 0;
		}

		_pickMesh.material = null as unknown as THREE.Material;
		_pickMesh.geometry.index = null;
		_pickMesh.geometry.attributes = {};
		_pickMesh.geometry.setDrawRange(0, Infinity);
	}

	/**
	 * The pick tree, rebuilt when a member or its box changed. A stale tree is
	 * built only when the batch held still since the previous pick; otherwise
	 * (an animated batch, moving every pick) this returns null and the pick
	 * uses three.js's linear pass, which is cheaper than a rebuild per pick.
	 */
	private syncPickTree(): PickTree | null {
		if (this._pickTree && this._pickTreeVersion === this._pickVersion)
			return this._pickTree;
		const held = this._pickSeenVersion === this._pickVersion;
		this._pickSeenVersion = this._pickVersion;
		if (!held) return null;
		const internals = this as unknown as Internals;
		const instances = internals._instanceInfo;
		const ids: number[] = [];
		const boxes: number[] = [];
		for (let i = 0; i < instances.length; i++) {
			const instance = instances[i];
			if (!instance.active) continue;
			if (!this.getBoundingBoxAt(instance.geometryIndex, _pickMemberBox))
				continue;
			if (_pickMemberBox.isEmpty()) continue;
			this.getMatrixAt(i, _pickMatrix);
			_pickMemberBox.applyMatrix4(_pickMatrix);
			const {min, max} = _pickMemberBox;
			// A NaN would poison every ancestor box. three.js's sphere test
			// does not take a non-finite box either, so it is skipped.
			if (!Number.isFinite(min.x + min.y + min.z + max.x + max.y + max.z))
				continue;
			// Rounding differs from three.js's member-space test. The pad covers
			// both the size of the member and the size of its coordinates.
			const magnitude = Math.max(
				Math.abs(min.x),
				Math.abs(min.y),
				Math.abs(min.z),
				Math.abs(max.x),
				Math.abs(max.y),
				Math.abs(max.z),
			);
			const pad =
				1e-6 * Math.hypot(max.x - min.x, max.y - min.y, max.z - min.z) +
				1e-9 +
				1e-12 * magnitude;
			ids.push(i);
			boxes.push(
				min.x - pad,
				min.y - pad,
				min.z - pad,
				max.x + pad,
				max.y + pad,
				max.z + pad,
			);
		}

		const n = ids.length;
		const perm = new Int32Array(n);
		for (let k = 0; k < n; k++) perm[k] = k;
		const maxNodes = Math.max(1, 2 * n);
		const tree: PickTree = {
			memberBoxes: new Float64Array(n * 6),
			order: new Int32Array(n),
			nodeBoxes: new Float64Array(maxNodes * 6),
			nodeLeft: new Int32Array(maxNodes).fill(-1),
			nodeRight: new Int32Array(maxNodes).fill(-1),
			nodeStart: new Int32Array(maxNodes),
			nodeCount: new Int32Array(maxNodes),
		};
		let nodeCount = 0;
		// A node to fill: its slot and the range of `perm` it covers.
		const work: [number, number, number][] = [[nodeCount++, 0, n]];
		while (work.length > 0) {
			const [node, from, to] = work.pop() as [number, number, number];
			const nb = tree.nodeBoxes;
			let minX = Infinity,
				minY = Infinity,
				minZ = Infinity,
				maxX = -Infinity,
				maxY = -Infinity,
				maxZ = -Infinity;
			for (let p = from; p < to; p++) {
				const o = perm[p] * 6;
				minX = Math.min(minX, boxes[o]);
				minY = Math.min(minY, boxes[o + 1]);
				minZ = Math.min(minZ, boxes[o + 2]);
				maxX = Math.max(maxX, boxes[o + 3]);
				maxY = Math.max(maxY, boxes[o + 4]);
				maxZ = Math.max(maxZ, boxes[o + 5]);
			}
			nb[node * 6] = minX;
			nb[node * 6 + 1] = minY;
			nb[node * 6 + 2] = minZ;
			nb[node * 6 + 3] = maxX;
			nb[node * 6 + 4] = maxY;
			nb[node * 6 + 5] = maxZ;
			if (to - from <= PICK_LEAF_SIZE) {
				tree.nodeStart[node] = from;
				tree.nodeCount[node] = to - from;
				continue;
			}
			// Median split on the longest axis of the box.
			const dx = maxX - minX;
			const dy = maxY - minY;
			const dz = maxZ - minZ;
			const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2;
			const centre = (k: number) =>
				boxes[k * 6 + axis] + boxes[k * 6 + 3 + axis];
			const mid = (from + to) >> 1;
			selectNth(perm, from, to, mid, centre);
			const left = nodeCount++;
			const right = nodeCount++;
			tree.nodeLeft[node] = left;
			tree.nodeRight[node] = right;
			work.push([left, from, mid], [right, mid, to]);
		}
		for (let p = 0; p < n; p++) {
			const k = perm[p];
			tree.order[p] = ids[k];
			for (let c = 0; c < 6; c++)
				tree.memberBoxes[p * 6 + c] = boxes[k * 6 + c];
		}

		this._pickTree = tree;
		this._pickTreeVersion = this._pickVersion;
		this.pickTreeBuilds++;
		return tree;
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
