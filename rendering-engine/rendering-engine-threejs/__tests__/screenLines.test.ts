import {PRIMITIVE_MODE} from "@shapediver/viewer.shared.types";
import * as THREE from "three";
import {BatchedLines} from "../src/objects/BatchedLines";
import {
	createScreenLineDepthMaterial,
	createScreenLineUniforms,
	patchScreenLineShader,
	screenLineCounts,
	toScreenLines,
} from "../src/objects/screenLines";

const lineGeometry = (points: number[][], index?: number[]) => {
	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute(
		"position",
		new THREE.Float32BufferAttribute(points.flat(), 3),
	);
	geometry.setAttribute(
		"color",
		new THREE.Float32BufferAttribute(
			points.flatMap((_, i) => [i, 0, 0]),
			3,
		),
	);
	if (index) geometry.setIndex(index);
	return geometry;
};

describe("screenLineCounts", () => {
	const geometry = lineGeometry([
		[0, 0, 0],
		[1, 0, 0],
		[1, 1, 0],
		[0, 1, 0],
	]);

	it("counts the segments of each mode", () => {
		expect(screenLineCounts(geometry, PRIMITIVE_MODE.LINES)).toEqual({
			vertices: 8,
			indices: 12,
		});
		expect(screenLineCounts(geometry, PRIMITIVE_MODE.LINE_STRIP)).toEqual({
			vertices: 12,
			indices: 18,
		});
		expect(screenLineCounts(geometry, PRIMITIVE_MODE.LINE_LOOP)).toEqual({
			vertices: 16,
			indices: 24,
		});
	});

	it("counts index entries of an indexed geometry", () => {
		const indexed = lineGeometry(
			[
				[0, 0, 0],
				[1, 0, 0],
			],
			[0, 1, 1, 0],
		);
		expect(screenLineCounts(indexed, PRIMITIVE_MODE.LINES).vertices).toBe(
			8,
		);
	});
});

describe("toScreenLines", () => {
	it("writes one quad per segment with the other endpoint and the corner", () => {
		const quads = toScreenLines(
			lineGeometry([
				[0, 0, 0],
				[1, 0, 0],
				[1, 1, 0],
			]),
			PRIMITIVE_MODE.LINE_STRIP,
		);
		const position = quads.getAttribute("position");
		const other = quads.getAttribute("lineOther");
		const corner = quads.getAttribute("lineCorner");
		const color = quads.getAttribute("color");
		expect(position.count).toBe(8);
		// segment 1: (1,0,0) -> (1,1,0)
		expect([position.getX(4), position.getY(4)]).toEqual([1, 0]);
		expect([other.getX(4), other.getY(4)]).toEqual([1, 1]);
		expect([position.getX(6), position.getY(6)]).toEqual([1, 1]);
		expect([other.getX(6), other.getY(6)]).toEqual([1, 0]);
		expect([corner.getX(4), corner.getY(4)]).toEqual([0, -1]);
		expect([corner.getX(5), corner.getY(5)]).toEqual([0, 1]);
		expect([corner.getX(6), corner.getY(6)]).toEqual([1, -1]);
		expect([corner.getX(7), corner.getY(7)]).toEqual([1, 1]);
		// the colour of the vertex's own endpoint
		expect(color.getX(4)).toBe(1);
		expect(color.getX(6)).toBe(2);
		expect(Array.from(quads.getIndex()!.array)).toEqual([
			0, 2, 1, 1, 2, 3, 4, 6, 5, 5, 6, 7,
		]);
		expect(quads.boundingBox?.max.toArray()).toEqual([1, 1, 0]);
	});

	it("closes a loop and resolves indices", () => {
		const quads = toScreenLines(
			lineGeometry(
				[
					[0, 0, 0],
					[1, 0, 0],
					[1, 1, 0],
				],
				[2, 1, 0],
			),
			PRIMITIVE_MODE.LINE_LOOP,
		);
		const position = quads.getAttribute("position");
		const other = quads.getAttribute("lineOther");
		expect(position.count).toBe(12);
		// closing segment: last index entry (0) -> first (2), vertex 0 -> vertex 2
		expect([position.getX(8), position.getY(8)]).toEqual([0, 0]);
		expect([other.getX(8), other.getY(8)]).toEqual([1, 1]);
	});

	it("keeps quantized positions quantized in lineOther", () => {
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute(
			"position",
			new THREE.Int16BufferAttribute(
				[0, 0, 0, 32767, 0, 0, 32767, -32767, 16384],
				3,
				true,
			),
		);
		const quads = toScreenLines(geometry, PRIMITIVE_MODE.LINE_STRIP);
		const position = quads.getAttribute("position");
		const other = quads.getAttribute("lineOther");
		expect(position.array).toBeInstanceOf(Int16Array);
		expect(other.array).toBeInstanceOf(Int16Array);
		expect(other.normalized).toBe(true);
		// segment 1: (32767,0,0) -> (32767,-32767,16384), raw values
		expect(Array.from(position.array.slice(12, 15))).toEqual([32767, 0, 0]);
		expect(Array.from(other.array.slice(12, 15))).toEqual([
			32767, -32767, 16384,
		]);
		expect(Array.from(other.array.slice(18, 21))).toEqual([32767, 0, 0]);
	});

	it("reads an interleaved normalized Int16 position like a plain one", () => {
		const values = [0, 0, 0, 32767, 0, 0, 32767, -32767, 16384];
		const plain = new THREE.BufferGeometry();
		plain.setAttribute(
			"position",
			new THREE.Int16BufferAttribute(values, 3, true),
		);
		// the same positions with a stride of 4: x y z pad
		const buffer = new THREE.InterleavedBuffer(
			new Int16Array([
				0, 0, 0, 0, 32767, 0, 0, 0, 32767, -32767, 16384, 0,
			]),
			4,
		);
		const interleaved = new THREE.BufferGeometry();
		interleaved.setAttribute(
			"position",
			new THREE.InterleavedBufferAttribute(buffer, 3, 0, true),
		);
		const expected = toScreenLines(plain, PRIMITIVE_MODE.LINE_STRIP);
		const actual = toScreenLines(interleaved, PRIMITIVE_MODE.LINE_STRIP);
		for (const name of ["position", "lineOther"]) {
			const a = actual.getAttribute(name);
			const e = expected.getAttribute(name);
			expect(a.normalized).toBe(true);
			expect(Array.from(a.array)).toEqual(Array.from(e.array));
		}
	});

	it("drops the odd vertex of LINES", () => {
		const geometry = lineGeometry([
			[0, 0, 0],
			[1, 0, 0],
			[2, 0, 0],
		]);
		expect(screenLineCounts(geometry, PRIMITIVE_MODE.LINES)).toEqual({
			vertices: 4,
			indices: 6,
		});
		const quads = toScreenLines(geometry, PRIMITIVE_MODE.LINES);
		expect(quads.getAttribute("position").count).toBe(4);
		expect(quads.getAttribute("lineOther").getX(0)).toBe(1);
	});

	it("gives a LINE_LOOP of two points one segment", () => {
		const geometry = lineGeometry([
			[0, 0, 0],
			[1, 0, 0],
		]);
		expect(screenLineCounts(geometry, PRIMITIVE_MODE.LINE_LOOP)).toEqual({
			vertices: 4,
			indices: 6,
		});
		expect(
			toScreenLines(geometry, PRIMITIVE_MODE.LINE_LOOP).getAttribute(
				"position",
			).count,
		).toBe(4);
	});

	it("pairs vertices of LINES", () => {
		const quads = toScreenLines(
			lineGeometry([
				[0, 0, 0],
				[1, 0, 0],
				[5, 0, 0],
				[6, 0, 0],
			]),
			PRIMITIVE_MODE.LINES,
		);
		expect(quads.getAttribute("position").count).toBe(8);
		expect(quads.getAttribute("position").getX(4)).toBe(5);
		expect(quads.getAttribute("lineOther").getX(4)).toBe(6);
	});
});

describe("BatchedLines smooth", () => {
	const makeBatch = () => {
		const batch = new BatchedLines(
			PRIMITIVE_MODE.LINE_STRIP,
			2,
			24,
			36,
			undefined,
			true,
		);
		const first = batch.addGeometry(
			lineGeometry([
				[0, 0, 0],
				[1, 0, 0],
				[1, 1, 0],
			]),
		);
		const second = batch.addGeometry(
			lineGeometry([
				[0, 0, 5],
				[1, 0, 5],
			]),
		);
		const a = batch.addInstance(first);
		const b = batch.addInstance(second);
		batch.setMatrixAt(a, new THREE.Matrix4());
		batch.setMatrixAt(b, new THREE.Matrix4());
		batch.updateMatrixWorld(true);
		return {batch, a, b};
	};

	it("draws as triangles and still reads as a line", () => {
		const {batch, a, b} = makeBatch();
		const flags = batch as unknown as Record<string, boolean>;
		expect(flags.isMesh).toBe(true);
		expect(flags.isLine).toBe(true);
		expect(flags.isLineSegments).toBe(false);
		expect(flags.isLineLoop).toBe(false);
		// quads: 4 vertices and 6 indices per segment, in order
		const ranges = [a, b].map((id) =>
			batch.getGeometryRangeAt(batch.getGeometryIdAt(id)),
		);
		expect(ranges[0]).toMatchObject({
			vertexStart: 0,
			vertexCount: 8,
			indexStart: 0,
			indexCount: 12,
		});
		expect(ranges[1]).toMatchObject({
			vertexStart: 8,
			vertexCount: 4,
			indexStart: 12,
			indexCount: 6,
		});
		expect(batch.geometry.getAttribute("lineCorner")).toBeDefined();
	});

	it("picks the member whose segment the ray passes", () => {
		const {batch, a, b} = makeBatch();
		const raycaster = new THREE.Raycaster();
		raycaster.params.Line = {threshold: 0.1};
		raycaster.set(
			new THREE.Vector3(0.5, 0, 10),
			new THREE.Vector3(0, 0, -1),
		);
		const hits: THREE.Intersection[] = [];
		batch.raycast(raycaster, hits);
		expect(hits.map((hit) => hit.batchId).sort()).toEqual([a, b]);
		hits.length = 0;
		// the vertical segment of the first member only
		raycaster.set(
			new THREE.Vector3(1, 0.5, 10),
			new THREE.Vector3(0, 0, -1),
		);
		batch.raycast(raycaster, hits);
		expect(hits.map((hit) => hit.batchId)).toEqual([a]);
		expect(hits[0].object).toBe(batch);
	});

	it("rebuilds the pick index when a geometry is replaced", () => {
		const {batch, a} = makeBatch();
		const raycaster = new THREE.Raycaster();
		raycaster.params.Line = {threshold: 0.1};
		const hitsAt = (x: number, y: number) => {
			raycaster.set(
				new THREE.Vector3(x, y, 10),
				new THREE.Vector3(0, 0, -1),
			);
			const hits: THREE.Intersection[] = [];
			batch.raycast(raycaster, hits);
			return hits.map((hit) => hit.batchId);
		};
		// builds the index: the vertical segment of the first member
		expect(hitsAt(1, 0.5)).toEqual([a]);
		expect(hitsAt(0, 0.5)).toEqual([]);
		// one segment instead of two: the index entries of the member change
		batch.setGeometryAt(
			batch.getGeometryIdAt(a),
			lineGeometry([
				[0, 0, 0],
				[0, 1, 0],
			]),
		);
		expect(hitsAt(1, 0.5)).toEqual([]);
		expect(hitsAt(0, 0.5)).toEqual([a]);
	});
});

describe("patchScreenLineShader", () => {
	const stock = () => ({
		vertexShader:
			"void main() {\n#include <project_vertex>\n#include <clipping_planes_vertex>\n}",
		fragmentShader: "void main() {\n#include <opaque_fragment>\n}",
		uniforms: {} as Record<string, {value: unknown}>,
	});

	it("computes the clipping position from the clipped view position", () => {
		const shader = stock();
		patchScreenLineShader(shader, createScreenLineUniforms());
		const vertex = shader.vertexShader;
		const nearPlane = vertex.indexOf("sdMvA = mix( sdMvA, sdMvB, sdT )");
		const assigned = vertex.indexOf("mvPosition = sdAtEnd ? sdMvB : sdMvA");
		const clipping = vertex.indexOf("#include <clipping_planes_vertex>");
		expect(nearPlane).toBeGreaterThan(0);
		expect(assigned).toBeGreaterThan(nearPlane);
		expect(clipping).toBeGreaterThan(assigned);
	});

	it("discards the soft edge in the depth pre-pass only", () => {
		const colour = stock();
		const depth = stock();
		patchScreenLineShader(colour, createScreenLineUniforms());
		patchScreenLineShader(depth, createScreenLineUniforms(), true);
		expect(colour.fragmentShader).toContain("sdCoverage");
		expect(colour.fragmentShader).toContain("sdLineOpaque");
		expect(colour.fragmentShader).not.toContain("sdCoverage < 0.45");
		expect(depth.fragmentShader).toContain(
			"sdCoverage < 0.45 * min( sdLineWidth, 1.0 )",
		);
		expect(depth.fragmentShader).not.toContain("diffuseColor.a");
		// the same vertex shader, so the same depth
		expect(depth.vertexShader).toBe(colour.vertexShader);
		expect(colour.vertexShader).toContain("invariant gl_Position;");
	});

	it("builds a depth-only material that shares the width uniforms", () => {
		const uniforms = createScreenLineUniforms();
		const material = createScreenLineDepthMaterial(uniforms);
		expect(material.colorWrite).toBe(false);
		expect(material.depthWrite).toBe(true);
		const shader = stock();
		(material.onBeforeCompile as unknown as (s: typeof shader) => void)(
			shader,
		);
		expect(shader.uniforms.sdLineWidth).toBe(uniforms.sdLineWidth);
		expect(material.customProgramCacheKey()).toContain("Depth");
	});
});
