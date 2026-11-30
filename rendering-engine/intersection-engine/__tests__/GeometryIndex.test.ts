import * as THREE from "three";
import {GeometryIndex} from "../src/implementation/GeometryIndex";

/** A small seeded generator (mulberry32), so the geometry is the same on every run. */
function random(seed: number) {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function randomMesh(
	seed: number,
	triangles: number,
	indexed: boolean,
): THREE.Mesh {
	const next = random(seed);
	const positions = new Float32Array(triangles * 9);
	for (let t = 0; t < triangles; t++) {
		const cx = next() * 20 - 10;
		const cy = next() * 20 - 10;
		const cz = next() * 20 - 10;
		for (let v = 0; v < 3; v++) {
			positions[t * 9 + v * 3] = cx + next() - 0.5;
			positions[t * 9 + v * 3 + 1] = cy + next() - 0.5;
			positions[t * 9 + v * 3 + 2] = cz + next() - 0.5;
		}
	}
	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
	geometry.setAttribute(
		"uv",
		new THREE.BufferAttribute(
			new Float32Array(triangles * 6).fill(0.25),
			2,
		),
	);
	if (indexed) {
		const index = new Uint32Array(triangles * 3);
		for (let i = 0; i < index.length; i++) index[i] = i;
		geometry.setIndex(new THREE.BufferAttribute(index, 1));
	}
	const mesh = new THREE.Mesh(
		geometry,
		new THREE.MeshBasicMaterial({side: THREE.DoubleSide}),
	);
	mesh.position.set(1, 2, 3);
	mesh.rotation.set(0.3, 0.4, 0.5);
	mesh.scale.set(1.5, 1.5, 1.5);
	mesh.updateMatrixWorld(true);
	return mesh;
}

function randomPoints(seed: number, count: number, indexed: boolean) {
	const next = random(seed);
	const positions = new Float32Array(count * 3);
	for (let i = 0; i < positions.length; i++) positions[i] = next() * 20 - 10;
	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
	if (indexed) {
		const index = new Uint32Array(count);
		for (let i = 0; i < count; i++) index[i] = count - 1 - i;
		geometry.setIndex(new THREE.BufferAttribute(index, 1));
	}
	const points = new THREE.Points(geometry, new THREE.PointsMaterial());
	points.position.set(-2, 1, 0.5);
	points.scale.set(2, 2, 2);
	points.updateMatrixWorld(true);
	return points;
}

function rays(seed: number, count: number): THREE.Raycaster[] {
	const next = random(seed);
	const result: THREE.Raycaster[] = [];
	for (let i = 0; i < count; i++) {
		const origin = new THREE.Vector3(
			next() * 20 - 10,
			next() * 20 - 10,
			next() * 20 - 10,
		);
		const target = new THREE.Vector3(
			next() * 20 - 10,
			next() * 20 - 10,
			next() * 20 - 10,
		);
		const raycaster = new THREE.Raycaster(
			origin,
			target.sub(origin).normalize(),
		);
		raycaster.params.Points.threshold = 0.15;
		result.push(raycaster);
	}
	return result;
}

/** The fields of a hit that tell it apart, without the object itself. */
function summary(hit: THREE.Intersection) {
	const h = hit as THREE.Intersection & {
		distanceToRay?: number;
		barycoord?: THREE.Vector3 | null;
	};
	return {
		distance: h.distance,
		distanceToRay: h.distanceToRay,
		point: h.point.toArray(),
		index: h.index,
		faceIndex: h.faceIndex ?? null,
		face: h.face
			? {
					a: h.face.a,
					b: h.face.b,
					c: h.face.c,
					normal: h.face.normal.toArray(),
					materialIndex: h.face.materialIndex,
				}
			: null,
		uv: h.uv ? h.uv.toArray() : undefined,
		sameObject: h.object !== undefined,
	};
}

function expectSame(
	expected: THREE.Intersection[],
	actual: THREE.Intersection[],
) {
	expect(actual.length).toBe(expected.length);
	for (let i = 0; i < expected.length; i++) {
		const e = summary(expected[i]);
		const a = summary(actual[i]);
		expect(a.index).toBe(e.index);
		expect(a.faceIndex).toBe(e.faceIndex);
		expect(a.distance).toBeCloseTo(e.distance, 4);
		expect(a.point).toEqual(
			e.point.map((value) => expect.closeTo(value, 4)),
		);
		expect(a.face === null).toBe(e.face === null);
		if (e.face && a.face) {
			expect([a.face.a, a.face.b, a.face.c]).toEqual([
				e.face.a,
				e.face.b,
				e.face.c,
			]);
			expect(a.face.materialIndex).toBe(e.face.materialIndex);
			expect(a.face.normal).toEqual(
				e.face.normal.map((value) => expect.closeTo(value, 4)),
			);
		}
		expect(a.uv === undefined).toBe(e.uv === undefined);
		expect(actual[i].object).toBe(expected[i].object);
	}
}

describe("GeometryIndex", () => {
	for (const indexed of [false, true]) {
		describe(indexed ? "an indexed geometry" : "a plain geometry", () => {
			it("hits what Mesh.raycast hits", async () => {
				const index = new GeometryIndex();
				const mesh = randomMesh(7, 3000, indexed);
				const first: THREE.Intersection[] = [];
				// Not ready: the caller runs the stock raycast.
				expect(index.raycastMesh(mesh, rays(1, 1)[0], first)).toBe(
					false,
				);
				expect(index.pending).toBe(1);
				await index.whenIdle();
				let hitRays = 0;
				for (const raycaster of rays(2, 300)) {
					const expected: THREE.Intersection[] = [];
					mesh.raycast(raycaster, expected);
					expected.sort((a, b) => a.distance - b.distance);
					const actual: THREE.Intersection[] = [];
					expect(index.raycastMesh(mesh, raycaster, actual)).toBe(
						true,
					);
					actual.sort((a, b) => a.distance - b.distance);
					expectSame(expected, actual);
					if (expected.length > 0) hitRays++;
				}
				expect(hitRays).toBeGreaterThan(10);
			});

			it("hits what Points.raycast hits", async () => {
				const index = new GeometryIndex();
				const points = randomPoints(11, 20000, indexed);
				expect(index.raycastPoints(points, rays(1, 1)[0], [])).toBe(
					false,
				);
				await index.whenIdle();
				let hitRays = 0;
				for (const raycaster of rays(3, 300)) {
					const expected: THREE.Intersection[] = [];
					points.raycast(raycaster, expected);
					const actual: THREE.Intersection[] = [];
					expect(index.raycastPoints(points, raycaster, actual)).toBe(
						true,
					);
					expectSame(expected, actual);
					if (expected.length > 0) hitRays++;
				}
				expect(hitRays).toBeGreaterThan(10);
			});
		});
	}

	it("gives no index to small geometries", async () => {
		const index = new GeometryIndex();
		const mesh = randomMesh(5, 500, true);
		const points = randomPoints(5, 1000, false);
		const raycaster = rays(1, 1)[0];
		expect(index.raycastMesh(mesh, raycaster, [])).toBe(false);
		expect(index.raycastPoints(points, raycaster, [])).toBe(false);
		expect(index.pending).toBe(0);
	});

	it("drops an index when the positions change, and builds it again", async () => {
		const index = new GeometryIndex();
		const mesh = randomMesh(9, 2000, true);
		const raycaster = rays(4, 1)[0];
		index.raycastMesh(mesh, raycaster, []);
		await index.whenIdle();
		expect(index.raycastMesh(mesh, raycaster, [])).toBe(true);

		const position = mesh.geometry.attributes.position;
		position.setX(0, position.getX(0) + 1);
		position.needsUpdate = true;
		expect(index.raycastMesh(mesh, raycaster, [])).toBe(false);
		expect(index.pending).toBe(1);
		await index.whenIdle();
		expect(index.raycastMesh(mesh, raycaster, [])).toBe(true);
	});

	it("does not index a geometry with a draw range", async () => {
		const index = new GeometryIndex();
		const mesh = randomMesh(13, 2000, true);
		const raycaster = rays(5, 1)[0];
		index.raycastMesh(mesh, raycaster, []);
		await index.whenIdle();
		mesh.geometry.setDrawRange(0, 300);
		expect(index.raycastMesh(mesh, raycaster, [])).toBe(false);
	});

	it("finds the points of a mirrored point object", async () => {
		const index = new GeometryIndex();
		const points = randomPoints(17, 20000, false);
		points.scale.set(-2, -2, -2);
		points.updateMatrixWorld(true);
		index.raycastPoints(points, rays(1, 1)[0], []);
		await index.whenIdle();
		let hitRays = 0;
		for (const raycaster of rays(6, 300)) {
			const expected: THREE.Intersection[] = [];
			points.raycast(raycaster, expected);
			const actual: THREE.Intersection[] = [];
			expect(index.raycastPoints(points, raycaster, actual)).toBe(true);
			expectSame(expected, actual);
			if (expected.length > 0) hitRays++;
		}
		expect(hitRays).toBeGreaterThan(10);
	});

	it("does not use an index of attributes the geometry no longer has", async () => {
		const index = new GeometryIndex();
		const mesh = randomMesh(19, 2000, true);
		const raycaster = rays(7, 1)[0];
		index.raycastMesh(mesh, raycaster, []);
		await index.whenIdle();
		expect(index.raycastMesh(mesh, raycaster, [])).toBe(true);
		// A new position attribute starts at version 0, like the old one.
		const copy = mesh.geometry.attributes.position.clone();
		mesh.geometry.setAttribute("position", copy);
		expect(index.raycastMesh(mesh, raycaster, [])).toBe(false);
	});

	it("does not index a geometry with groups, and does not queue it again", async () => {
		const index = new GeometryIndex();
		const mesh = randomMesh(23, 2000, true);
		mesh.geometry.addGroup(0, 300, 0);
		const raycaster = rays(8, 1)[0];
		expect(index.raycastMesh(mesh, raycaster, [])).toBe(false);
		expect(index.pending).toBe(0);
	});

	it("does not queue a geometry with a draw range again and again", async () => {
		const index = new GeometryIndex();
		const mesh = randomMesh(29, 2000, true);
		mesh.geometry.setDrawRange(0, 300);
		const raycaster = rays(9, 1)[0];
		for (let i = 0; i < 3; i++)
			expect(index.raycastMesh(mesh, raycaster, [])).toBe(false);
		expect(index.pending).toBe(0);
	});
});
