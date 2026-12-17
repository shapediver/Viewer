import {PRIMITIVE_MODE} from "@shapediver/viewer.shared.types";
import * as THREE from "three";
import {TypedCopyBatchedMesh} from "../managers/TypedCopyBatchedMesh";
import {
	createScreenLineDepthMaterial,
	createScreenLineUniforms,
	isScreenLineGeometry,
	type ScreenLineUniforms,
	syncScreenLineDepthMaterial,
	toScreenLines,
} from "./screenLines";

export type BatchedLinesMode =
	| PRIMITIVE_MODE.LINES
	| PRIMITIVE_MODE.LINE_STRIP
	| PRIMITIVE_MODE.LINE_LOOP;

interface BatchedLinesInternals {
	_instanceInfo: {active: boolean; visible: boolean; geometryIndex: number}[];
	_geometryInfo: {start: number; count: number}[];
}

type RenderArguments = Parameters<THREE.BatchedMesh["onBeforeRender"]>;

const _batchIntersects: THREE.Intersection[] = [];
const _matrix = new THREE.Matrix4();
const _sphere = new THREE.Sphere();
const _size = new THREE.Vector2();
const _cssSize = new THREE.Vector2();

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
 * A smooth batch (SS-10875) holds one quad per line segment instead, see
 * `screenLines.ts`. It sets `isMesh`, so three.js draws it as triangles with
 * the stock multi-draw, and keeps `isLine` so the passes that skip lines
 * still skip it. The vertex shader of its material widens the quads in
 * screen space.
 *
 * The batch material is a `LineBasicMaterial`, whose `basic` shader has the
 * batching chunks. Picking raycasts every member as the line object it
 * replaces, so the hit and `raycaster.params.Line.threshold` are the same
 * as for an individual line. Each hit carries `batchId`.
 */
export class BatchedLines extends TypedCopyBatchedMesh {
	readonly lineMode: BatchedLinesMode;
	/** Quads in the batch, drawn as screen-space lines. */
	readonly smooth: boolean;
	/** Shared with the patched shader, written before each draw. */
	readonly screenLineUniforms: ScreenLineUniforms =
		createScreenLineUniforms();
	/**
	 * CSS height the line width is measured against instead of the canvas height,
	 * while an explicit-resolution screenshot has resized the canvas.
	 */
	referenceCssHeight: () => number | undefined = () => undefined;
	/**
	 * Whether the batch draws the depth pre-pass. Off for lines whose source
	 * material does not write depth (blend alpha mode): they stay blended
	 * behind what is drawn later, as before.
	 */
	depthPrePass = true;
	/** The depth pre-pass material, created at the first frame. */
	private _depthMaterial: THREE.LineBasicMaterial | null = null;

	private readonly _line: THREE.Line;
	/** Raycast index of a smooth batch: entries 6s and 6s + 1 of the batch index. */
	private _pickIndex: THREE.BufferAttribute | null = null;
	private _pickSource: {
		index: THREE.BufferAttribute;
		array: ArrayLike<number>;
		version: number;
	} | null = null;

	constructor(
		mode: BatchedLinesMode,
		maxInstanceCount: number,
		maxVertexCount: number,
		maxIndexCount: number,
		material?: THREE.Material,
		smooth = false,
	) {
		super(maxInstanceCount, maxVertexCount, maxIndexCount, material);
		this.lineMode = mode;
		this.smooth = smooth;
		const flags = this as unknown as {
			isMesh: boolean;
			isLine: boolean;
			isLineSegments: boolean;
			isLineLoop: boolean;
		};
		flags.isMesh = smooth;
		flags.isLine = true;
		flags.isLineSegments = !smooth && mode === PRIMITIVE_MODE.LINES;
		flags.isLineLoop = !smooth && mode === PRIMITIVE_MODE.LINE_LOOP;
		this._line = smooth
			? new THREE.LineSegments()
			: mode === PRIMITIVE_MODE.LINES
				? new THREE.LineSegments()
				: mode === PRIMITIVE_MODE.LINE_LOOP
					? new THREE.LineLoop()
					: new THREE.Line();
	}

	/** A source line geometry is converted to quads first. Sizes are in quad units. */
	override addGeometry(
		geometry: THREE.BufferGeometry,
		reservedVertexCount?: number,
		reservedIndexCount?: number,
	): number {
		if (!this.smooth || isScreenLineGeometry(geometry))
			return super.addGeometry(
				geometry,
				reservedVertexCount,
				reservedIndexCount,
			);
		// `addGeometry` calls `setGeometryAt` with the quads, which it copies.
		return super.addGeometry(
			toScreenLines(geometry, this.lineMode),
			reservedVertexCount,
			reservedIndexCount,
		);
	}

	override setGeometryAt(
		geometryId: number,
		geometry: THREE.BufferGeometry,
	): number {
		if (!this.smooth || isScreenLineGeometry(geometry))
			return super.setGeometryAt(geometryId, geometry);
		return super.setGeometryAt(
			geometryId,
			toScreenLines(geometry, this.lineMode),
		);
	}

	/**
	 * three.js builds the draw list first. A smooth batch then writes the size
	 * of the render target and the line width in target pixels: one CSS pixel
	 * (`renderer.getSize`, no layout read) scaled to the target, so the device
	 * pixel ratio, the scaled interactive target and screenshot sizes follow.
	 * An explicit-resolution screenshot resizes the canvas to the image, so
	 * the CSS height is the one from before (`referenceCssHeight`): the line
	 * keeps its thickness relative to the image.
	 *
	 * Then, when the renderer draws the batch with its own material, the batch
	 * is drawn once into depth only (core depth pre-pass): the colour draw that
	 * follows tests against it, and glass or later opaque objects are
	 * depth-tested against the line core. A pass with another material (shadow
	 * map, SSAO, normal and depth passes) skips it.
	 */
	override onBeforeRender(...args: RenderArguments): void {
		super.onBeforeRender(...args);
		if (!this.smooth) return;
		const [renderer, scene, camera, geometry, material, group] = args;
		const target = renderer.getRenderTarget();
		if (target) _size.set(target.width, target.height);
		else renderer.getDrawingBufferSize(_size);
		const uniforms = this.screenLineUniforms;
		uniforms.sdLineResolution.value.copy(_size);
		const cssHeight =
			this.referenceCssHeight() ||
			renderer.getSize(_cssSize).y ||
			_size.y;
		uniforms.sdLineWidth.value = _size.y / cssHeight;
		if (!this.depthPrePass || material !== this.material) return;
		const depth = this.depthMaterial();
		// three.js computes these after `onBeforeRender`, so they are stale here.
		this.modelViewMatrix.multiplyMatrices(
			camera.matrixWorldInverse,
			this.matrixWorld,
		);
		this.normalMatrix.getNormalMatrix(this.modelViewMatrix);
		renderer.renderBufferDirect(
			camera,
			scene,
			geometry,
			depth,
			this,
			// typed as a Group, but three.js passes a geometry group or null
			group as unknown as Parameters<
				THREE.WebGLRenderer["renderBufferDirect"]
			>[5],
		);
	}

	/**
	 * The depth pre-pass material, in step with the batch material. The
	 * compile of the scene builds its program too, so the first frame does not.
	 */
	depthMaterial(): THREE.LineBasicMaterial {
		const depth = (this._depthMaterial ??= createScreenLineDepthMaterial(
			this.screenLineUniforms,
		));
		syncScreenLineDepthMaterial(depth, this.material as THREE.Material);
		return depth;
	}

	/** Dispose of the depth pre-pass material. */
	disposeDepthMaterial(): void {
		this._depthMaterial?.dispose();
		this._depthMaterial = null;
	}

	/**
	 * The index the temporary line object of a smooth batch walks: the start
	 * and the end vertex of every segment, taken from the batch index. It is
	 * built at a pick and rebuilt when the batch index array or its version
	 * changes (geometry added, replaced, resized or optimized).
	 */
	private pickIndex(): THREE.BufferAttribute | null {
		const batchIndex = this.geometry.getIndex();
		if (!batchIndex) return null;
		const cached = this._pickSource;
		if (
			this._pickIndex &&
			cached &&
			cached.index === batchIndex &&
			cached.array === batchIndex.array &&
			cached.version === batchIndex.version
		)
			return this._pickIndex;
		const source = batchIndex.array;
		const segments = Math.floor(source.length / 6);
		const array = new Uint32Array(segments * 2);
		for (let s = 0; s < segments; s++) {
			array[2 * s] = source[6 * s];
			array[2 * s + 1] = source[6 * s + 1];
		}
		this._pickIndex = new THREE.BufferAttribute(array, 1);
		this._pickSource = {
			index: batchIndex,
			array: source,
			version: batchIndex.version,
		};
		return this._pickIndex;
	}

	/**
	 * `BatchedMesh.raycast`, with a temporary line object of the batch's mode
	 * in place of the temporary mesh. A smooth batch uses a `LineSegments`
	 * over the batch positions and `pickIndex`.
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
		// A line geometry index is a CPU attribute; the draw range counts
		// entries of it, two per segment instead of six index entries.
		const divisor = this.smooth ? 3 : 1;
		lineGeometry.index = this.smooth
			? this.pickIndex()
			: batchGeometry.index;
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
			lineGeometry.setDrawRange(
				info.start / divisor,
				info.count / divisor,
			);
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
