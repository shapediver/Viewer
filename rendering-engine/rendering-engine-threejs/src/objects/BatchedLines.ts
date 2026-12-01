import {PRIMITIVE_MODE} from "@shapediver/viewer.shared.types";
import * as THREE from "three";
import {TypedCopyBatchedMesh} from "../managers/TypedCopyBatchedMesh";

export type BatchedLinesMode =
	| PRIMITIVE_MODE.LINES
	| PRIMITIVE_MODE.LINE_STRIP
	| PRIMITIVE_MODE.LINE_LOOP;

interface BatchedLinesInternals {
	_instanceInfo: {active: boolean; visible: boolean; geometryIndex: number}[];
	_geometryInfo: {start: number; count: number}[];
}

const _batchIntersects: THREE.Intersection[] = [];
const _matrix = new THREE.Matrix4();
const _sphere = new THREE.Sphere();

/**
 * A `BatchedMesh` that is drawn as lines (SS-10561).
 *
 * three.js picks the GL mode from `isMesh`, `isLine`, `isLineSegments` and
 * `isLineLoop` in `renderBufferDirect`, and only then looks at
 * `isBatchedMesh` to draw one range per member. So a batch with those flags
 * set is drawn as GL_LINES, GL_LINE_STRIP or GL_LINE_LOOP per member. A
 * strip or a loop does not join the next member, because every member is
 * its own range.
 *
 * The batch material is a `LineBasicMaterial`, whose `basic` shader has the
 * batching chunks. Picking raycasts every member as the line object it
 * replaces, so the hit and `raycaster.params.Line.threshold` are the same
 * as for an individual line. Each hit carries `batchId`.
 */
export class BatchedLines extends TypedCopyBatchedMesh {
	readonly lineMode: BatchedLinesMode;

	private readonly _line: THREE.Line;

	constructor(
		mode: BatchedLinesMode,
		maxInstanceCount: number,
		maxVertexCount: number,
		maxIndexCount: number,
		material?: THREE.Material,
	) {
		super(maxInstanceCount, maxVertexCount, maxIndexCount, material);
		this.lineMode = mode;
		const flags = this as unknown as {
			isMesh: boolean;
			isLine: boolean;
			isLineSegments: boolean;
			isLineLoop: boolean;
		};
		flags.isMesh = false;
		flags.isLine = true;
		flags.isLineSegments = mode === PRIMITIVE_MODE.LINES;
		flags.isLineLoop = mode === PRIMITIVE_MODE.LINE_LOOP;
		this._line =
			mode === PRIMITIVE_MODE.LINES
				? new THREE.LineSegments()
				: mode === PRIMITIVE_MODE.LINE_LOOP
					? new THREE.LineLoop()
					: new THREE.Line();
	}

	/**
	 * `BatchedMesh.raycast`, with a temporary line object of the batch's mode
	 * in place of the temporary mesh.
	 */
	override raycast(
		raycaster: THREE.Raycaster,
		intersects: THREE.Intersection[],
	): void {
		const internals = this as unknown as BatchedLinesInternals;
		const instances = internals._instanceInfo;
		const geometries = internals._geometryInfo;
		const batchGeometry = this.geometry;
		const line = this._line;
		const lineGeometry = line.geometry;
		line.material = this.material as THREE.Material;
		lineGeometry.index = batchGeometry.index;
		lineGeometry.attributes = batchGeometry.attributes;
		if (lineGeometry.boundingBox === null)
			lineGeometry.boundingBox = new THREE.Box3();
		if (lineGeometry.boundingSphere === null)
			lineGeometry.boundingSphere = new THREE.Sphere();

		for (let i = 0, l = instances.length; i < l; i++) {
			const instance = instances[i];
			if (!instance.visible || !instance.active) continue;
			const geometryId = instance.geometryIndex;
			const info = geometries[geometryId];
			lineGeometry.setDrawRange(info.start, info.count);
			this.getMatrixAt(i, _matrix);
			line.matrixWorld.multiplyMatrices(this.matrixWorld, _matrix);
			this.getBoundingBoxAt(geometryId, lineGeometry.boundingBox);
			this.getBoundingSphereAt(geometryId, lineGeometry.boundingSphere);
			// The first test of `Line.raycast`, here, so a member the ray
			// cannot reach does not call it.
			_sphere.copy(lineGeometry.boundingSphere);
			_sphere.applyMatrix4(line.matrixWorld);
			_sphere.radius += raycaster.params.Line?.threshold ?? 0;
			if (!raycaster.ray.intersectsSphere(_sphere)) continue;
			line.raycast(raycaster, _batchIntersects);
			for (let j = 0; j < _batchIntersects.length; j++) {
				const intersect = _batchIntersects[j];
				intersect.object = this;
				intersect.batchId = i;
				intersects.push(intersect);
			}
			_batchIntersects.length = 0;
		}

		line.material = undefined as unknown as THREE.Material;
		lineGeometry.index = null;
		lineGeometry.attributes = {};
		lineGeometry.setDrawRange(0, Infinity);
	}
}
