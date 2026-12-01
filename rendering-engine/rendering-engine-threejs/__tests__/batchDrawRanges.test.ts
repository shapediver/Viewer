import * as THREE from "three";
import {
	buildDrawRanges,
	patchBatchRangeShader,
	RangeGeometry,
	RangeInstance,
	SHARED_VERTEX,
} from "../src/managers/batchDrawRanges";
import {SDBatchedMesh} from "../src/managers/SDBatchedMesh";

/** Geometries of 12 indices each that sit next to each other. */
const geometries = (count: number, reserved = 12): RangeGeometry[] =>
	Array.from({length: count}, (_, i) => ({
		active: true,
		start: i * reserved,
		count: 12,
		reserved,
	}));

const instances = (geometryIds: number[]): RangeInstance[] =>
	geometryIds.map((geometryIndex) => ({
		active: true,
		visible: true,
		geometryIndex,
	}));

describe("buildDrawRanges", () => {
	it("joins members that are all visible into one range", () => {
		const ranges = buildDrawRanges(
			instances([0, 1, 2, 3]),
			geometries(4),
			true,
		);
		expect(ranges.starts).toEqual([0]);
		expect(ranges.counts).toEqual([48]);
		expect(ranges.firsts).toEqual([0]);
	});

	it("splits at a hidden member in the middle", () => {
		const list = instances([0, 1, 2, 3]);
		list[1].visible = false;
		const ranges = buildDrawRanges(list, geometries(4), true);
		expect(ranges.starts).toEqual([0, 24]);
		expect(ranges.counts).toEqual([12, 24]);
		expect(ranges.firsts).toEqual([0, 2]);
	});

	it("keeps one range when the first and the last member are hidden", () => {
		const list = instances([0, 1, 2, 3]);
		list[0].visible = false;
		list[3].visible = false;
		const ranges = buildDrawRanges(list, geometries(4), true);
		expect(ranges.starts).toEqual([12]);
		expect(ranges.counts).toEqual([24]);
	});

	it("never draws over a deleted geometry", () => {
		const list = instances([0, 1, 2]);
		const stored = geometries(3);
		// the geometry between the two is gone, its instance too
		stored[1].active = false;
		list[1].active = false;
		const ranges = buildDrawRanges(list, stored, true);
		expect(ranges.starts).toEqual([0, 24]);
		expect(ranges.counts).toEqual([12, 12]);
	});

	it("runs across the reserved filler of a smaller geometry", () => {
		const stored = geometries(3, 18);
		// the middle geometry was overwritten by a smaller one
		stored[1].count = 6;
		const ranges = buildDrawRanges(instances([0, 1, 2]), stored, true);
		expect(ranges.starts).toEqual([0]);
		expect(ranges.counts).toEqual([18 * 2 + 12]);
	});

	it("does not run across the unused vertices of a non-indexed geometry", () => {
		const stored = geometries(3, 18);
		const ranges = buildDrawRanges(instances([0, 1, 2]), stored, false);
		expect(ranges.starts).toEqual([0, 18, 36]);
		expect(ranges.counts).toEqual([12, 12, 12]);
	});

	it("draws every member of a shared geometry as its own range", () => {
		// members 0, 1 and 2 draw geometry 0, member 3 draws geometry 1
		const ranges = buildDrawRanges(
			instances([0, 0, 0, 1]),
			geometries(2),
			true,
		);
		expect(ranges.starts).toEqual([0, 0, 0, 12]);
		expect(ranges.firsts).toEqual([0, 1, 2, 3]);
	});

	it("orders by position in the buffer, not by instance id", () => {
		const ranges = buildDrawRanges(
			instances([2, 0, 1]),
			geometries(3),
			true,
		);
		expect(ranges.starts).toEqual([0]);
		expect(ranges.counts).toEqual([36]);
		expect(ranges.firsts).toEqual([1]);
	});
});

describe("the vertex shader patch", () => {
	it("finds the member lookup once in each chunk", () => {
		const chunks = THREE.ShaderChunk as Record<string, string>;
		for (const name of ["batching_vertex", "color_vertex"])
			expect(
				chunks[name].split("getIndirectIndex( gl_DrawID )").length - 1,
			).toBe(1);
	});

	it("reads the member of a vertex from the table", () => {
		const shader = {
			vertexShader: THREE.ShaderLib.standard.vertexShader,
		};
		patchBatchRangeShader(shader);
		expect(shader.vertexShader).toContain("sdMemberOf( gl_VertexID )");
		expect(shader.vertexShader).toContain(
			"uniform highp usampler2D sdVertexMembers",
		);
		// only the fallback for shared geometries still reads the sub-draw number
		expect(
			shader.vertexShader.split("getIndirectIndex( gl_DrawID )").length -
				1,
		).toBe(1);
		// the table read is declared after the batching helpers it falls back to
		expect(shader.vertexShader.indexOf("sdMemberOf")).toBeGreaterThan(
			shader.vertexShader.indexOf("batching_pars_vertex"),
		);
	});

	it("fails loudly for a shader without the includes", () => {
		expect(() =>
			patchBatchRangeShader({vertexShader: "void main() {}"}),
		).toThrow();
	});
});

describe("SDBatchedMesh", () => {
	const box = (offset: number) => {
		const geometry = new THREE.BoxGeometry(1, 1, 1);
		geometry.translate(offset, 0, 0);
		return geometry;
	};

	const batch = () => {
		const mesh = new SDBatchedMesh(
			8,
			24 * 8,
			36 * 8,
			new THREE.MeshStandardMaterial(),
		);
		const ids: number[] = [];
		for (let i = 0; i < 4; i++) {
			const geometry = mesh.addGeometry(box(i));
			ids.push(mesh.addInstance(geometry));
		}
		return {mesh, ids};
	};

	it("bumps the list version for a change of the list and not for a matrix or a color", () => {
		const {mesh, ids} = batch();
		const version = () => mesh.listVersion;
		let before = version();
		mesh.setMatrixAt(ids[0], new THREE.Matrix4());
		mesh.setColorAt(ids[0], new THREE.Color("red"));
		expect(version()).toBe(before);
		mesh.setVisibleAt(ids[1], false);
		expect(version()).toBeGreaterThan(before);
		before = version();
		// the same visibility again is no change
		mesh.setVisibleAt(ids[1], false);
		expect(version()).toBe(before);
		mesh.addInstance(0);
		expect(version()).toBeGreaterThan(before);
		before = version();
		mesh.deleteInstance(ids[2]);
		expect(version()).toBeGreaterThan(before);
		before = version();
		mesh.setGeometryIdAt(ids[0], 1);
		expect(version()).toBeGreaterThan(before);
		before = version();
		mesh.optimize();
		expect(version()).toBeGreaterThan(before);
	});

	it("gives one table row per geometry and the shared value to shared ones", () => {
		const mesh = new SDBatchedMesh(
			8,
			24 * 4,
			36 * 4,
			new THREE.MeshStandardMaterial(),
		);
		const own = mesh.addGeometry(box(0));
		const shared = mesh.addGeometry(box(1));
		const a = mesh.addInstance(own);
		mesh.addInstance(shared);
		mesh.addInstance(shared);
		const internals = mesh as unknown as {
			syncTable(): void;
			_tableData: Uint32Array;
		};
		internals.syncTable();
		const table = internals._tableData;
		expect(table[0]).toBe(a);
		expect(table[23]).toBe(a);
		expect(table[24]).toBe(SHARED_VERTEX);
		expect(table[47]).toBe(SHARED_VERTEX);
	});
});
