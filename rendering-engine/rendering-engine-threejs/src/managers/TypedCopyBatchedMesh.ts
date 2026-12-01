import * as THREE from "three";

/** The parts of three.js's `BatchedMesh` that `setGeometryAt` reads and writes. */
interface BatchedMeshInternals {
	_geometryCount: number;
	_geometryInfo: {
		vertexStart: number;
		vertexCount: number;
		reservedVertexCount: number;
		indexStart: number;
		indexCount: number;
		reservedIndexCount: number;
		start: number;
		count: number;
		boundingBox: THREE.Box3 | null;
		boundingSphere: THREE.Sphere | null;
	}[];
	_visibilityChanged: boolean;
	_validateGeometry(geometry: THREE.BufferGeometry): void;
}

/**
 * A `BatchedMesh` that copies a geometry with typed-array operations.
 *
 * three.js (r184) writes the index one element at a time, through
 * `BufferAttribute.getX` and `setX`, and then zero-fills the reserved space
 * the same way. For a batch with millions of indices that is millions of
 * function calls on the load path. Here the index is one `TypedArray.set`
 * plus one offset loop over the typed array, and the fill is `fill`.
 * Everything else `setGeometryAt` does is kept as it is.
 */
export class TypedCopyBatchedMesh extends THREE.BatchedMesh {
	override setGeometryAt(
		geometryId: number,
		geometry: THREE.BufferGeometry,
	): number {
		const internals = this as unknown as BatchedMeshInternals;
		if (geometryId >= internals._geometryCount)
			throw new Error(
				"THREE.BatchedMesh: Maximum geometry count reached.",
			);
		internals._validateGeometry(geometry);

		const batchGeometry = this.geometry;
		const dstIndex = batchGeometry.getIndex();
		const srcIndex = geometry.getIndex();
		const info = internals._geometryInfo[geometryId];
		const position = geometry.getAttribute("position");
		if (
			(dstIndex &&
				srcIndex &&
				srcIndex.count > info.reservedIndexCount) ||
			position.count > info.reservedVertexCount
		)
			throw new Error(
				"THREE.BatchedMesh: Reserved space not large enough for provided geometry.",
			);

		const vertexStart = info.vertexStart;
		const reservedVertexCount = info.reservedVertexCount;
		info.vertexCount = position.count;

		for (const name in batchGeometry.attributes) {
			const source = geometry.getAttribute(name);
			const target = batchGeometry.getAttribute(name);
			const itemSize = target.itemSize;
			if (
				(source as THREE.InterleavedBufferAttribute)
					.isInterleavedBufferAttribute ||
				source.array.constructor !== target.array.constructor
			) {
				for (let i = 0; i < source.count; i++)
					for (let c = 0; c < itemSize; c++)
						target.setComponent(
							i + vertexStart,
							c,
							source.getComponent(i, c),
						);
			} else {
				target.array.set(source.array, vertexStart * itemSize);
			}
			// The rest of the reserved space is zero.
			if (source.count < reservedVertexCount)
				target.array.fill(
					0,
					(vertexStart + source.count) * itemSize,
					(vertexStart + reservedVertexCount) * itemSize,
				);
			target.needsUpdate = true;
			(target as THREE.BufferAttribute).addUpdateRange(
				vertexStart * itemSize,
				reservedVertexCount * itemSize,
			);
		}

		if (dstIndex && srcIndex) {
			const indexStart = info.indexStart;
			const reserved = info.reservedIndexCount;
			info.indexCount = srcIndex.count;
			const target = dstIndex.array as THREE.TypedArray;
			const source = srcIndex.array as THREE.TypedArray;
			// `set` converts between index types. The batch index is Uint32
			// or Uint16 depending on the vertex count.
			target.set(
				source.length === srcIndex.count
					? source
					: source.subarray(0, srcIndex.count),
				indexStart,
			);
			if (vertexStart !== 0) {
				const end = indexStart + srcIndex.count;
				for (let i = indexStart; i < end; i++) target[i] += vertexStart;
			}
			// Degenerate triangles at the first vertex fill the rest.
			if (srcIndex.count < reserved)
				target.fill(
					vertexStart,
					indexStart + srcIndex.count,
					indexStart + reserved,
				);
			dstIndex.needsUpdate = true;
			dstIndex.addUpdateRange(indexStart, reserved);
		}

		info.start = dstIndex ? info.indexStart : info.vertexStart;
		info.count = dstIndex ? info.indexCount : info.vertexCount;
		info.boundingBox = geometry.boundingBox
			? geometry.boundingBox.clone()
			: null;
		info.boundingSphere = geometry.boundingSphere
			? geometry.boundingSphere.clone()
			: null;
		internals._visibilityChanged = true;
		return geometryId;
	}
}
