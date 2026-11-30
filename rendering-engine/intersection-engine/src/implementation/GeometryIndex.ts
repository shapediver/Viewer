import * as THREE from "three";
import {MeshBVH} from "three-mesh-bvh";

/** Geometries under this many triangles get no index (SS-10640). */
export const MIN_INDEXED_TRIANGLES = 1000;
/** Point objects under this many points get no index. */
export const MIN_INDEXED_POINTS = 4096;
/** Points per chunk of the point index. */
export const POINTS_PER_CHUNK = 256;
/** The point index packs the slot into 23 bits of a sort key. */
const MAX_INDEXED_POINTS = 1 << 23;

type PositionAttribute =
	| THREE.BufferAttribute
	| THREE.InterleavedBufferAttribute;

interface IPointIndex {
	position: PositionAttribute;
	indexAttribute: THREE.BufferAttribute | null;
	/** The geometry's `position.version`, `index.version` and draw range. */
	positionVersion: number;
	indexVersion: number;
	start: number;
	end: number;
	/** Slots (positions in the index buffer, or point numbers), chunk by chunk. */
	order: Uint32Array;
	/** Where each chunk starts in `order`; one more entry ends the last. */
	starts: Uint32Array;
	/** `xmin, ymin, zmin, xmax, ymax, zmax` of each chunk, in local space. */
	boxes: Float64Array;
}

interface IMeshIndex {
	position: PositionAttribute;
	indexAttribute: THREE.BufferAttribute | null;
	positionVersion: number;
	indexVersion: number;
	tree: MeshBVH;
}

type Stats = {
	geometryIndexesBuilt?: number;
	geometryIndexesPending?: number;
};

const stats = (): Stats | undefined =>
	(globalThis as {__nodeBoundsStats?: Stats}).__nodeBoundsStats;

const _box = new THREE.Box3();
const _inverse = new THREE.Matrix4();
const _localRay = new THREE.Ray();
const _position = new THREE.Vector3();
const _sphere = new THREE.Sphere();

/**
 * Order `order[lo..hi]` so that the entry at `nth` is the one a full sort by
 * the coordinate `axis` would put there, smaller ones before it and larger
 * ones after it (quickselect).
 */
function selectNth(
	order: Uint32Array,
	xyz: Float32Array,
	axis: number,
	lo: number,
	hi: number,
	nth: number,
): void {
	while (lo < hi) {
		const pivot = xyz[order[(lo + hi) >> 1] * 3 + axis];
		let i = lo,
			j = hi;
		while (i <= j) {
			while (xyz[order[i] * 3 + axis] < pivot) i++;
			while (xyz[order[j] * 3 + axis] > pivot) j--;
			if (i <= j) {
				const t = order[i];
				order[i] = order[j];
				order[j] = t;
				i++;
				j--;
			}
		}
		if (nth <= j) hi = j;
		else if (nth >= i) lo = i;
		else return;
	}
}

/** The version of an attribute (an interleaved one keeps it on its buffer). */
function versionOf(attribute: PositionAttribute | null): number {
	if (!attribute) return -1;
	return (
		(attribute as THREE.InterleavedBufferAttribute).data?.version ??
		(attribute as THREE.BufferAttribute).version
	);
}

/**
 * Whether the geometry can be indexed at all: the BVH tests the whole index
 * buffer, and `Mesh.raycast` tests groups only for an array of materials, so
 * a geometry with groups or a draw range is raycast as before.
 */
function meshEligible(geometry: THREE.BufferGeometry): boolean {
	const position = geometry.attributes.position;
	return (
		position !== undefined &&
		geometry.groups.length === 0 &&
		fullDrawRange(geometry, geometry.index?.count ?? position.count)
	);
}

/** The number of triangles a mesh geometry holds. */
export function triangleCount(geometry: THREE.BufferGeometry): number {
	const count =
		geometry.index?.count ?? geometry.attributes.position?.count ?? 0;
	return Math.floor(count / 3);
}

/** Whether the draw range covers the whole buffer. */
function fullDrawRange(geometry: THREE.BufferGeometry, count: number): boolean {
	const range = geometry.drawRange;
	return range.start <= 0 && range.start + range.count >= count;
}

/**
 * The index inside a geometry that makes a ray cost the geometry's size's
 * logarithm, not its size (SS-10640): a triangle BVH (`three-mesh-bvh`) for a
 * mesh, chunks of about 256 points with a box each for a point object.
 *
 * It never changes a three.js object: `Mesh.prototype.raycast` and
 * `Points.prototype.raycast` stay what they are, and a caller asks for the
 * indexed test explicitly (`raycastMesh`, `raycastPoints`), which returns
 * false if there is no index for the geometry yet. The caller then runs the
 * stock raycast.
 *
 * An index is built in `requestIdleCallback` slices, after the first ray that
 * met the geometry, never on the load path. It is dropped when the
 * position or index version of the geometry, or its draw range, no longer
 * match what it was built from (the stock raycast runs, and the geometry is
 * queued again), and goes with the geometry (the maps are weak).
 */
export class GeometryIndex {
	private readonly _meshes = new WeakMap<THREE.BufferGeometry, IMeshIndex>();
	private readonly _points = new WeakMap<THREE.BufferGeometry, IPointIndex>();
	private readonly _queued = new WeakSet<THREE.BufferGeometry>();
	/** Geometries whose index could not be built: not tried again. */
	private readonly _failed = new WeakSet<THREE.BufferGeometry>();
	private _queue: WeakRef<THREE.BufferGeometry>[] = [];
	private _scheduled = false;
	private _idleResolvers: (() => void)[] = [];

	/** Geometries waiting for an index. */
	public get pending(): number {
		return this._queue.length;
	}

	/** Resolves when no geometry waits for an index. */
	public whenIdle(): Promise<void> {
		if (this._queue.length === 0) return Promise.resolve();
		return new Promise((resolve) => this._idleResolvers.push(resolve));
	}

	/**
	 * The mesh's hits, like `Mesh.prototype.raycast`, or false if there is no
	 * index for its geometry (yet).
	 */
	public raycastMesh(
		mesh: THREE.Mesh,
		raycaster: THREE.Raycaster,
		hits: THREE.Intersection[],
	): boolean {
		const geometry = mesh.geometry;
		if (!meshEligible(geometry) || this._failed.has(geometry)) return false;
		const entry = this._meshes.get(geometry);
		if (entry && this.freshMesh(geometry, entry)) {
			entry.tree.raycastObject3D(mesh, raycaster, hits);
			return true;
		}
		this.requestMesh(geometry, entry !== undefined);
		return false;
	}

	/**
	 * The point object's hits, like `Points.prototype.raycast`, or false if
	 * there is no index for its geometry (yet).
	 */
	public raycastPoints(
		points: THREE.Points,
		raycaster: THREE.Raycaster,
		hits: THREE.Intersection[],
	): boolean {
		const geometry = points.geometry;
		const entry = this._points.get(geometry);
		if (entry && this.freshPoints(geometry, entry)) {
			this.pointHits(points, entry, raycaster, hits);
			return true;
		}
		this.requestPoints(geometry, entry !== undefined);
		return false;
	}

	// #region Requests

	private requestMesh(geometry: THREE.BufferGeometry, stale: boolean): void {
		if (this._queued.has(geometry) || this._failed.has(geometry)) return;
		if (!stale && triangleCount(geometry) < MIN_INDEXED_TRIANGLES) return;
		if (!geometry.attributes.position) return;
		this.enqueue(geometry, "mesh");
	}

	private requestPoints(
		geometry: THREE.BufferGeometry,
		stale: boolean,
	): void {
		if (this._queued.has(geometry) || this._failed.has(geometry)) return;
		const position = geometry.attributes.position;
		if (!position) return;
		const count = geometry.index?.count ?? position.count;
		if (!stale && count < MIN_INDEXED_POINTS) return;
		if (count > MAX_INDEXED_POINTS) return;
		this.enqueue(geometry, "points");
	}

	private enqueue(
		geometry: THREE.BufferGeometry,
		kind: "mesh" | "points",
	): void {
		this._kind.set(geometry, kind);
		this._queued.add(geometry);
		this._queue.push(new WeakRef(geometry));
		this.publish();
		this.schedule();
	}

	// #endregion Requests

	// #region Freshness

	private freshMesh(geometry: THREE.BufferGeometry, entry: IMeshIndex) {
		return (
			meshEligible(geometry) &&
			geometry.attributes.position === entry.position &&
			versionOf(entry.position) === entry.positionVersion &&
			geometry.index === entry.indexAttribute &&
			versionOf(entry.indexAttribute) === entry.indexVersion
		);
	}

	private freshPoints(geometry: THREE.BufferGeometry, entry: IPointIndex) {
		const position = geometry.attributes.position as
			| PositionAttribute
			| undefined;
		if (position === undefined || position !== entry.position) return false;
		const range = this.pointRange(geometry, position);
		return (
			versionOf(position) === entry.positionVersion &&
			geometry.index === entry.indexAttribute &&
			versionOf(entry.indexAttribute) === entry.indexVersion &&
			range.start === entry.start &&
			range.end === entry.end
		);
	}

	/** The slots `Points.raycast` visits. */
	private pointRange(
		geometry: THREE.BufferGeometry,
		position: PositionAttribute,
	): {start: number; end: number} {
		const range = geometry.drawRange;
		const count = geometry.index ? geometry.index.count : position.count;
		return {
			start: Math.max(0, range.start),
			end: Math.min(count, range.start + range.count),
		};
	}

	// #endregion Freshness

	// #region Scheduling

	private schedule(): void {
		if (this._scheduled) return;
		this._scheduled = true;
		const run = (deadline?: {timeRemaining(): number}) => {
			this._scheduled = false;
			this.slice(deadline);
		};
		const idle = (
			globalThis as {
				requestIdleCallback?: (
					callback: (deadline: {timeRemaining(): number}) => void,
					options?: {timeout: number},
				) => number;
			}
		).requestIdleCallback;
		if (idle) idle(run, {timeout: 2000});
		else setTimeout(() => run(), 0);
	}

	/** Build indexes until the idle time is used up (one at least). */
	private slice(deadline?: {timeRemaining(): number}): void {
		let built = 0;
		while (this._queue.length > 0) {
			if (built > 0 && deadline && deadline.timeRemaining() < 2) break;
			const geometry = this._queue.shift()!.deref();
			if (!geometry) continue;
			this._queued.delete(geometry);
			try {
				this.build(geometry);
			} catch {
				// A geometry that cannot be indexed is raycast as before.
				this._failed.add(geometry);
			}
			built++;
		}
		this.publish();
		if (this._queue.length > 0) this.schedule();
		else {
			const resolvers = this._idleResolvers;
			this._idleResolvers = [];
			resolvers.forEach((resolve) => resolve());
		}
	}

	private publish(): void {
		const s = stats();
		if (s) s.geometryIndexesPending = this._queue.length;
	}

	// #endregion Scheduling

	// #region Build

	/** Which kind of index the geometry gets is decided by its users. */
	private readonly _kind = new WeakMap<
		THREE.BufferGeometry,
		"mesh" | "points"
	>();

	private build(geometry: THREE.BufferGeometry): void {
		const kind = this._kind.get(geometry);
		if (kind === "points") this.buildPoints(geometry);
		else this.buildMesh(geometry);
		const s = stats();
		if (s) s.geometryIndexesBuilt = (s.geometryIndexesBuilt ?? 0) + 1;
	}

	private buildMesh(geometry: THREE.BufferGeometry): void {
		const position = geometry.attributes.position as THREE.BufferAttribute;
		// An indirect tree keeps the index buffer (and so the face numbers)
		// as they are.
		const tree = new MeshBVH(geometry, {indirect: true});
		this._meshes.set(geometry, {
			position,
			indexAttribute: geometry.index,
			positionVersion: versionOf(position),
			indexVersion: versionOf(geometry.index),
			tree,
		});
	}

	private buildPoints(geometry: THREE.BufferGeometry): void {
		const position = geometry.attributes.position as THREE.BufferAttribute;
		const index = geometry.index;
		const {start, end} = this.pointRange(geometry, position);
		const count = Math.max(0, end - start);
		const xyz = new Float32Array(count * 3);
		for (let i = 0; i < count; i++) {
			_position.fromBufferAttribute(
				position,
				index ? index.getX(start + i) : start + i,
			);
			xyz[i * 3] = _position.x;
			xyz[i * 3 + 1] = _position.y;
			xyz[i * 3 + 2] = _position.z;
		}
		// Split the points at the median of the longest side of their box,
		// until a part holds at most POINTS_PER_CHUNK points. The parts are
		// the chunks, in order.
		const order = new Uint32Array(count);
		for (let i = 0; i < count; i++) order[i] = i;
		const starts: number[] = [];
		const boxes: number[] = [];
		const stack: number[] = count > 0 ? [0, count] : [];
		while (stack.length > 0) {
			const hi = stack.pop()!;
			const lo = stack.pop()!;
			let x0 = Infinity,
				y0 = Infinity,
				z0 = Infinity,
				x1 = -Infinity,
				y1 = -Infinity,
				z1 = -Infinity;
			for (let i = lo; i < hi; i++) {
				const k = order[i] * 3;
				const x = xyz[k],
					y = xyz[k + 1],
					z = xyz[k + 2];
				if (x < x0) x0 = x;
				if (x > x1) x1 = x;
				if (y < y0) y0 = y;
				if (y > y1) y1 = y;
				if (z < z0) z0 = z;
				if (z > z1) z1 = z;
			}
			if (hi - lo <= POINTS_PER_CHUNK) {
				starts.push(lo);
				boxes.push(x0, y0, z0, x1, y1, z1);
				continue;
			}
			const dx = x1 - x0,
				dy = y1 - y0,
				dz = z1 - z0;
			const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2;
			const mid = lo + ((hi - lo + 1) >> 1);
			selectNth(order, xyz, axis, lo, hi - 1, mid);
			// The left part is visited first.
			stack.push(mid, hi, lo, mid);
		}
		starts.push(count);
		const slots = new Uint32Array(count);
		for (let i = 0; i < count; i++) slots[i] = start + order[i];
		this._points.set(geometry, {
			position,
			indexAttribute: index,
			positionVersion: versionOf(position),
			indexVersion: versionOf(index),
			start,
			end,
			order: slots,
			starts: Uint32Array.from(starts),
			boxes: Float64Array.from(boxes),
		});
	}

	// #endregion Build

	// #region Point test

	/**
	 * What `Points.raycast` does, for the chunks the ray enters only: the
	 * same sphere test, the same local ray and threshold, and the same hit
	 * (`testPoint`) for a point. The hits come in slot order, as the stock
	 * raycast gives them.
	 */
	private pointHits(
		object: THREE.Points,
		entry: IPointIndex,
		raycaster: THREE.Raycaster,
		intersects: THREE.Intersection[],
	): void {
		const geometry = object.geometry;
		const matrixWorld = object.matrixWorld;
		const threshold = raycaster.params.Points?.threshold ?? 1;

		if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
		_sphere.copy(geometry.boundingSphere!);
		_sphere.applyMatrix4(matrixWorld);
		_sphere.radius += threshold;
		if (raycaster.ray.intersectsSphere(_sphere) === false) return;

		_inverse.copy(matrixWorld).invert();
		_localRay.copy(raycaster.ray).applyMatrix4(_inverse);

		const localThreshold =
			threshold /
			((object.scale.x + object.scale.y + object.scale.z) / 3);
		const localThresholdSq = localThreshold * localThreshold;
		const position = geometry.attributes.position;
		const index = geometry.index;
		const {order, starts, boxes} = entry;
		const chunks = boxes.length / 6;
		// A point is hit when its distance to the ray is below the threshold,
		// so a box grown by the threshold (and a hair, for rounding) holds
		// every candidate.
		const grow = Math.abs(localThreshold) * (1 + 1e-6) + 1e-9;
		const found: {slot: number; hit: THREE.Intersection}[] = [];

		for (let c = 0; c < chunks; c++) {
			const b = c * 6;
			_box.min.set(
				boxes[b] - grow,
				boxes[b + 1] - grow,
				boxes[b + 2] - grow,
			);
			_box.max.set(
				boxes[b + 3] + grow,
				boxes[b + 4] + grow,
				boxes[b + 5] + grow,
			);
			if (_localRay.intersectsBox(_box) === false) continue;
			const from = starts[c];
			const to = starts[c + 1];
			for (let i = from; i < to; i++) {
				const slot = order[i];
				const pointIndex = index ? index.getX(slot) : slot;
				_position.fromBufferAttribute(position, pointIndex);
				const rayPointDistanceSq =
					_localRay.distanceSqToPoint(_position);
				if (!(rayPointDistanceSq < localThresholdSq)) continue;
				const intersectPoint = new THREE.Vector3();
				_localRay.closestPointToPoint(_position, intersectPoint);
				intersectPoint.applyMatrix4(matrixWorld);
				const distance =
					raycaster.ray.origin.distanceTo(intersectPoint);
				if (distance < raycaster.near || distance > raycaster.far)
					continue;
				found.push({
					slot,
					hit: {
						distance,
						distanceToRay: Math.sqrt(rayPointDistanceSq),
						point: intersectPoint,
						index: pointIndex,
						face: null,
						faceIndex: null,
						barycoord: null,
						object,
					} as THREE.Intersection,
				});
			}
		}
		found.sort((a, b) => a.slot - b.slot);
		for (const {hit} of found) intersects.push(hit);
	}

	// #endregion Point test
}
