import {expect, test} from "@playwright/test";
import * as THREE from "three";
import {SDBatchedMesh} from "../../rendering-engine/rendering-engine-threejs/src/managers/SDBatchedMesh";

/**
 * `SDBatchedMesh.raycast` tests only the members whose box the ray hits
 * (SS-10799) and returns the hits `THREE.BatchedMesh.raycast` returns.
 */

const SPACING = 3;

function size(i: number): number {
	return 0.8 + (i % 7) * 0.05;
}

/** A grid of boxes of distinct sizes, one geometry and one instance each. */
function gridBatch(count: number) {
	const batch = new SDBatchedMesh(
		count + 8,
		(count + 8) * 24,
		(count + 8) * 36,
		new THREE.MeshBasicMaterial(),
	);
	const side = Math.ceil(Math.cbrt(count));
	const ids: number[] = [];
	for (let i = 0; i < count; i++) {
		const g = batch.addGeometry(new THREE.BoxGeometry(size(i), 1, 1));
		const id = batch.addInstance(g);
		batch.setMatrixAt(id, cellMatrix(i, side));
		ids.push(id);
	}
	batch.updateMatrixWorld(true);
	return {batch, side, ids};
}

function cellMatrix(i: number, side: number): THREE.Matrix4 {
	const x = i % side;
	const y = Math.floor(i / side) % side;
	const z = Math.floor(i / (side * side));
	return new THREE.Matrix4().makeTranslation(
		x * SPACING,
		y * SPACING,
		z * SPACING,
	);
}

function raycaster(origin: THREE.Vector3, direction: THREE.Vector3) {
	const r = new THREE.Raycaster();
	r.ray.origin.copy(origin);
	r.ray.direction.copy(direction).normalize();
	return r;
}

function expectSameHits(batch: SDBatchedMesh, r: THREE.Raycaster) {
	const expected: THREE.Intersection[] = [];
	THREE.BatchedMesh.prototype.raycast.call(batch, r, expected);
	const actual: THREE.Intersection[] = [];
	batch.raycast(r, actual);
	// One `expect` per ray: each call is costly, and the batch itself is too
	// large to serialise, so the object is compared before.
	const summary = (hits: THREE.Intersection[]) =>
		hits.map((h) => [
			h.object === batch,
			h.batchId,
			h.distance,
			h.faceIndex,
			...h.point.toArray(),
		]);
	expect(summary(actual)).toEqual(summary(expected));
	return actual;
}

/**
 * The first pick after a change runs three.js's path and the second builds
 * the tree. Two picks put the batch on the tree.
 */
function warm(batch: SDBatchedMesh) {
	const r = raycaster(
		new THREE.Vector3(0, 0, -1e4),
		new THREE.Vector3(0, 0, -1),
	);
	batch.raycast(r, []);
	batch.raycast(r, []);
}

/** Two compared picks of the same ray: the second one uses the tree. */
function pickTwice(batch: SDBatchedMesh, r: THREE.Raycaster) {
	expectSameHits(batch, r);
	return expectSameHits(batch, r);
}

function rays(side: number): THREE.Raycaster[] {
	const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
	const mid = Math.floor(side / 2) * SPACING;
	const far = side * SPACING;
	const list = [
		// Through box centres, along each axis.
		raycaster(v(mid, mid, -10), v(0, 0, 1)),
		raycaster(v(-10, mid, mid), v(1, 0, 0)),
		raycaster(v(mid, -10, mid), v(0, 1, 0)),
		// Through the gaps between boxes.
		raycaster(v(mid + SPACING / 2, mid + SPACING / 2, -10), v(0, 0, 1)),
		// Oblique.
		raycaster(v(-5, -5, -5), v(1, 1.1, 0.9)),
		raycaster(v(far, 2, -4), v(-1, 0.2, 1)),
		// From inside a box.
		raycaster(v(mid, mid, mid), v(0.3, 0.2, 1)),
		// Misses everything and points away.
		raycaster(v(-10, -10, -10), v(-1, -1, -1)),
		raycaster(v(mid, mid, far + 10), v(0, 0, 1)),
		raycaster(v(0, far + 20, 0), v(1, 0, 0)),
	];
	return list;
}

/** One ray of each kind: through a centre, a gap, oblique, from inside, a miss. */
const KINDS = [0, 4, 6, 7];

for (const count of [1000, 4000]) {
	test(`hits equal three.js for ${count} members`, () => {
		const {batch, side} = gridBatch(count);
		warm(batch);
		expect(batch.pickTreeBuilds).toBe(1);
		let total = 0;
		for (const r of rays(side)) total += expectSameHits(batch, r).length;
		expect(total).toBeGreaterThan(0);
		expect(batch.pickTreeBuilds).toBe(1);
	});
}

test("rotated and non-uniformly scaled members give the same hits", () => {
	const {batch, side, ids} = gridBatch(500);
	const q = new THREE.Quaternion();
	const e = new THREE.Euler();
	ids.forEach((id, i) => {
		const x = i % side;
		const y = Math.floor(i / side) % side;
		const z = Math.floor(i / (side * side));
		batch.setMatrixAt(
			id,
			new THREE.Matrix4().compose(
				new THREE.Vector3(x * SPACING, y * SPACING, z * SPACING),
				q.setFromEuler(e.set(i * 0.37, i * 0.21, i * 0.13)),
				new THREE.Vector3(
					0.6 + (i % 5) * 0.4,
					0.5 + (i % 3) * 0.7,
					0.4 + (i % 4) * 0.9,
				),
			),
		);
	});
	warm(batch);
	let total = 0;
	for (const r of rays(side)) total += expectSameHits(batch, r).length;
	expect(total).toBeGreaterThan(0);
	expect(batch.pickTreeBuilds).toBe(1);
});

test("one ray through one box calls Mesh.raycast a small constant number of times", () => {
	const original = THREE.Mesh.prototype.raycast;
	let calls = 0;
	THREE.Mesh.prototype.raycast = function (...args) {
		calls++;
		return original.apply(this, args);
	};
	try {
		const counts: number[] = [];
		const reference: number[] = [];
		for (const count of [1000, 4000]) {
			const {batch} = gridBatch(count);
			warm(batch);
			// Tilted so it leaves the column of boxes after the first one.
			const r = raycaster(
				new THREE.Vector3(-3.7, -1.1, -10),
				new THREE.Vector3(0.37, 0.11, 1),
			);
			calls = 0;
			const hits: THREE.Intersection[] = [];
			batch.raycast(r, hits);
			expect(hits.length).toBeGreaterThan(0);
			counts.push(calls);
			calls = 0;
			THREE.BatchedMesh.prototype.raycast.call(batch, r, []);
			reference.push(calls);
		}
		expect(counts[0]).toBeLessThanOrEqual(2);
		expect(counts[1]).toBe(counts[0]);
		// Without the override every member is tested.
		expect(reference).toEqual([1000, 4000]);
	} finally {
		THREE.Mesh.prototype.raycast = original;
	}
});

test("changes after the first pick are seen, and the tree is rebuilt only then", () => {
	const {batch, side, ids} = gridBatch(300);
	const mid = Math.floor(side / 2) * SPACING;
	const through = (x: number, y: number) =>
		raycaster(new THREE.Vector3(x, y, -10), new THREE.Vector3(0, 0, 1));
	const r = through(mid, mid);

	// The first pick is three.js's, the second builds the tree.
	const first = expectSameHits(batch, r);
	expect(first.length).toBeGreaterThan(0);
	expect(batch.pickTreeBuilds).toBe(0);
	expectSameHits(batch, r);
	expect(batch.pickTreeBuilds).toBe(1);
	expectSameHits(batch, r);
	expect(batch.pickTreeBuilds).toBe(1);

	// Hide and show the member that was hit: visibility is filtered at pick
	// time, so the tree stays.
	const hit = first[0].batchId as number;
	batch.setVisibleAt(hit, false);
	expect(pickTwice(batch, r).map((h) => h.batchId)).not.toContain(hit);
	batch.setVisibleAt(hit, true);
	expect(pickTwice(batch, r).map((h) => h.batchId)).toContain(hit);
	expect(batch.pickTreeBuilds).toBe(1);

	// The same matrix again does not rebuild, a different one does. Two
	// picks, so a rebuild would show: the second pick builds the tree.
	batch.setMatrixAt(ids[1], cellMatrix(1, side));
	pickTwice(batch, r);
	expect(batch.pickTreeBuilds).toBe(1);
	batch.setMatrixAt(
		ids[1],
		cellMatrix(1, side).premultiply(
			new THREE.Matrix4().makeTranslation(0, 0, 0.5),
		),
	);
	pickTwice(batch, r);
	expect(batch.pickTreeBuilds).toBe(2);

	// Move a member onto a ray that missed.
	const miss = through(mid + SPACING / 2, mid + SPACING / 2);
	expect(pickTwice(batch, miss).length).toBe(0);
	batch.setMatrixAt(
		ids[0],
		new THREE.Matrix4().makeTranslation(
			mid + SPACING / 2,
			mid + SPACING / 2,
			0,
		),
	);
	expect(pickTwice(batch, miss).length).toBeGreaterThan(0);
	expect(batch.pickTreeBuilds).toBe(3);

	// A larger geometry for a member reaches the ray that missed it.
	const wide = through(mid + 1.2, mid);
	const before = pickTwice(batch, wide).length;
	const memberGeometry = batch.getGeometryIdAt(hit);
	batch.setGeometryAt(memberGeometry, new THREE.BoxGeometry(2.6, 1, 1));
	const after = pickTwice(batch, wide).length;
	expect(after).toBeGreaterThan(before);
	expect(batch.pickTreeBuilds).toBe(4);

	// Delete the member that was hit.
	batch.deleteInstance(hit);
	const builds = batch.pickTreeBuilds;
	for (const ray of rays(side).filter((_, k) => KINDS.includes(k)))
		expectSameHits(batch, ray);
	expect(batch.pickTreeBuilds).toBe(builds + 1);
});

test("a member switched to a larger geometry or a deleted geometry is seen", () => {
	const {batch, side} = gridBatch(300);
	const big = batch.addGeometry(new THREE.BoxGeometry(2.6, 1, 1));
	const mid = Math.floor(side / 2) * SPACING;
	const through = (x: number, y: number) =>
		raycaster(new THREE.Vector3(x, y, -10), new THREE.Vector3(0, 0, 1));
	const hit = pickTwice(batch, through(mid, mid))[0].batchId as number;
	const wide = through(mid + 1.2, mid);
	const before = pickTwice(batch, wide).length;
	expect(batch.pickTreeBuilds).toBe(1);

	batch.setGeometryIdAt(hit, big);
	const after = pickTwice(batch, wide);
	expect(after.length).toBeGreaterThan(before);
	expect(after.map((h) => h.batchId)).toContain(hit);
	expect(batch.pickTreeBuilds).toBe(2);

	// Delete a member and its geometry.
	const other = pickTwice(batch, through(mid, mid + SPACING))[0]
		.batchId as number;
	const otherGeometry = batch.getGeometryIdAt(other);
	batch.deleteInstance(other);
	batch.deleteGeometry(otherGeometry);
	const builds = batch.pickTreeBuilds;
	pickTwice(batch, through(mid, mid + SPACING));
	expect(batch.pickTreeBuilds).toBe(builds + 1);
});

test("a batch whose matrices change between picks never builds a tree", () => {
	const {batch, side, ids} = gridBatch(300);
	const mid = Math.floor(side / 2) * SPACING;
	const r = raycaster(
		new THREE.Vector3(mid, mid, -10),
		new THREE.Vector3(0, 0, 1),
	);
	for (let k = 1; k <= 12; k++) {
		batch.setMatrixAt(
			ids[1],
			cellMatrix(1, side).premultiply(
				new THREE.Matrix4().makeTranslation(0, 0, k * 0.01),
			),
		);
		expectSameHits(batch, r);
		expect(batch.pickTreeBuilds).toBe(0);
	}
	// Once it holds still for a pick, the next pick builds the tree.
	expectSameHits(batch, r);
	expect(batch.pickTreeBuilds).toBe(1);
	expectSameHits(batch, r);
	expect(batch.pickTreeBuilds).toBe(1);
});

test("a rotated and non-uniformly scaled batch gives the same hits", () => {
	const {batch, side} = gridBatch(1000);
	batch.position.set(4, -2, 7);
	batch.rotation.set(0.4, 0.9, -0.3);
	batch.scale.set(1.5, 0.6, 2.2);
	batch.updateMatrixWorld(true);
	warm(batch);
	expect(batch.pickTreeBuilds).toBe(1);
	const mid = Math.floor(side / 2) * SPACING;
	const target = new THREE.Vector3(mid, mid, mid).applyMatrix4(
		batch.matrixWorld,
	);
	let total = 0;
	for (const origin of [
		new THREE.Vector3(-30, 10, -20),
		new THREE.Vector3(60, -40, 50),
		new THREE.Vector3(0, 80, 0),
	]) {
		total += expectSameHits(
			batch,
			raycaster(origin, target.clone().sub(origin)),
		).length;
	}
	for (const r of rays(side)) expectSameHits(batch, r);
	expect(total).toBeGreaterThan(0);
	expect(batch.pickTreeBuilds).toBe(1);
});

test("two instances sharing one geometry give the same hits", () => {
	const batch = new SDBatchedMesh(
		8,
		24 * 8,
		36 * 8,
		new THREE.MeshBasicMaterial(),
	);
	const g = batch.addGeometry(new THREE.BoxGeometry(1, 1, 1));
	const a = batch.addInstance(g);
	const b = batch.addInstance(g);
	batch.setMatrixAt(a, new THREE.Matrix4().makeTranslation(0, 0, 0));
	batch.setMatrixAt(b, new THREE.Matrix4().makeTranslation(0, 0, 4));
	batch.updateMatrixWorld(true);
	warm(batch);
	expect(batch.pickTreeBuilds).toBe(1);
	const r = raycaster(
		new THREE.Vector3(0, 0, -10),
		new THREE.Vector3(0, 0, 1),
	);
	const hits = expectSameHits(batch, r);
	expect(hits.map((h) => h.batchId)).toContain(a);
	expect(hits.map((h) => h.batchId)).toContain(b);
	expect(batch.pickTreeBuilds).toBe(1);
});

test("deleteInstance and optimize give the same hits", () => {
	const {batch, side, ids} = gridBatch(200);
	warm(batch);
	expect(batch.pickTreeBuilds).toBe(1);
	for (const r of rays(side)) expectSameHits(batch, r);
	expect(batch.pickTreeBuilds).toBe(1);
	for (let k = 0; k < ids.length; k += 3) batch.deleteInstance(ids[k]);
	warm(batch);
	expect(batch.pickTreeBuilds).toBe(2);
	for (const r of rays(side)) expectSameHits(batch, r);
	expect(batch.pickTreeBuilds).toBe(2);
	batch.optimize();
	warm(batch);
	expect(batch.pickTreeBuilds).toBe(3);
	let total = 0;
	for (const r of rays(side)) total += expectSameHits(batch, r).length;
	expect(total).toBeGreaterThan(0);
	expect(batch.pickTreeBuilds).toBe(3);
});

test("growing the batch and adding members gives the same hits", () => {
	const {batch, side} = gridBatch(200);
	const first = rays(side);
	warm(batch);
	for (const r of first) expectSameHits(batch, r);
	expect(batch.pickTreeBuilds).toBe(1);
	batch.setInstanceCount(400);
	batch.setGeometrySize(600 * 24, 600 * 36);
	for (let i = 200; i < 400; i++) {
		const g = batch.addGeometry(new THREE.BoxGeometry(size(i), 1, 1));
		const id = batch.addInstance(g);
		batch.setMatrixAt(id, cellMatrix(i, side + 2));
	}
	batch.updateMatrixWorld(true);
	warm(batch);
	expect(batch.pickTreeBuilds).toBe(2);
	let total = 0;
	for (const r of rays(side + 2)) total += expectSameHits(batch, r).length;
	expect(total).toBeGreaterThan(0);
	expect(batch.pickTreeBuilds).toBe(2);
});

test("near and far limits give the same hits", () => {
	const {batch, side} = gridBatch(300);
	warm(batch);
	expect(batch.pickTreeBuilds).toBe(1);
	const mid = Math.floor(side / 2) * SPACING;
	for (const [near, far] of [
		[0, 14],
		[12, 40],
		[20, Infinity],
		[0, 0.5],
	]) {
		const r = raycaster(
			new THREE.Vector3(mid, mid, -10),
			new THREE.Vector3(0, 0, 1),
		);
		r.near = near;
		r.far = far;
		expectSameHits(batch, r);
	}
	const r = raycaster(
		new THREE.Vector3(mid, mid, -10),
		new THREE.Vector3(0, 0, 1),
	);
	r.far = 14;
	expect(expectSameHits(batch, r).length).toBeGreaterThan(0);
	expect(batch.pickTreeBuilds).toBe(1);
});

test("a batch with scale 0 falls back to three.js", () => {
	const {batch, side} = gridBatch(100);
	batch.scale.set(0, 1, 1);
	batch.updateMatrixWorld(true);
	// The fallback is three.js's own raycast, called from the override.
	const original = THREE.BatchedMesh.prototype.raycast;
	let calls = 0;
	THREE.BatchedMesh.prototype.raycast = function (...args) {
		calls++;
		return original.apply(this, args);
	};
	try {
		for (const r of rays(side)) batch.raycast(r, []);
	} finally {
		THREE.BatchedMesh.prototype.raycast = original;
	}
	expect(calls).toBe(rays(side).length);
	expect(batch.pickTreeBuilds).toBe(0);
	for (const r of rays(side)) expectSameHits(batch, r);
});

test("grazing rays along a face, an edge and a corner give the same hits", () => {
	const batch = new SDBatchedMesh(
		8,
		24 * 8,
		36 * 8,
		new THREE.MeshBasicMaterial(),
	);
	// Unit boxes at x = 0, 3, 6, ... so the faces are at x = +-0.5 + 3k.
	for (let k = 0; k < 4; k++) {
		const id = batch.addInstance(
			batch.addGeometry(new THREE.BoxGeometry(1, 1, 1)),
		);
		batch.setMatrixAt(id, new THREE.Matrix4().makeTranslation(k * 3, 0, 0));
	}
	batch.updateMatrixWorld(true);
	warm(batch);
	expect(batch.pickTreeBuilds).toBe(1);
	const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
	const list = [
		// Along the top face (y = 0.5), the side face (z = 0.5), both.
		raycaster(v(-10, 0.5, 0), v(1, 0, 0)),
		raycaster(v(-10, 0, 0.5), v(1, 0, 0)),
		raycaster(v(-10, -0.5, -0.5), v(1, 0, 0)),
		raycaster(v(-10, 0.5, 0.5), v(1, 0, 0)),
		// Along the end face of the first box (x = -0.5).
		raycaster(v(-0.5, -10, 0), v(0, 1, 0)),
		raycaster(v(-0.5, 0, -10), v(0, 0, 1)),
		// Through a corner, diagonally.
		raycaster(v(-1.5, -1.5, -1.5), v(1, 1, 1)),
		raycaster(v(4.5, 0.5, 0.5), v(-1, -1, -1)),
		// Just inside and just outside an edge.
		raycaster(v(-10, 0.5 - 1e-7, 0.5 - 1e-7), v(1, 0, 0)),
		raycaster(v(-10, 0.5 + 1e-7, 0.5 + 1e-7), v(1, 0, 0)),
		// Through an edge, diagonally.
		raycaster(v(-1.5, 0.5, -1), v(1, 0, 1)),
	];
	let total = 0;
	for (const r of list) total += expectSameHits(batch, r).length;
	expect(total).toBeGreaterThan(0);
	expect(batch.pickTreeBuilds).toBe(1);
});

test("a grid translated far from the origin gives the same hits", () => {
	for (const [offset, scale] of [
		[1e5, 1],
		[1e7, 1e-3],
	]) {
		const batch = new SDBatchedMesh(
			40,
			40 * 24,
			40 * 36,
			new THREE.MeshBasicMaterial(),
		);
		const ids: number[] = [];
		for (let i = 0; i < 27; i++) {
			const id = batch.addInstance(
				batch.addGeometry(new THREE.BoxGeometry(size(i), 1, 1)),
			);
			batch.setMatrixAt(
				id,
				new THREE.Matrix4()
					.makeTranslation(
						offset + (i % 3) * SPACING * scale,
						offset + (Math.floor(i / 3) % 3) * SPACING * scale,
						offset + Math.floor(i / 9) * SPACING * scale,
					)
					.scale(new THREE.Vector3(scale, scale, scale)),
			);
			ids.push(id);
		}
		batch.updateMatrixWorld(true);
		warm(batch);
		expect(batch.pickTreeBuilds).toBe(1);
		const c = offset + SPACING * scale;
		const v = (x: number, y: number, z: number) =>
			new THREE.Vector3(x, y, z);
		const list = [
			raycaster(v(c, c, c - 10 * scale), v(0, 0, 1)),
			raycaster(v(c - 10 * scale, c, c), v(1, 0, 0)),
			// Along the top face of the member at (c, c, c).
			raycaster(v(c - 10 * scale, c + 0.5 * scale, c), v(1, 0, 0)),
			raycaster(
				v(c - 5 * scale, c - 5 * scale, c - 5 * scale),
				v(1, 1, 1),
			),
			raycaster(
				v(
					c + (SPACING * scale) / 2,
					c + (SPACING * scale) / 2,
					c - 10 * scale,
				),
				v(0, 0, 1),
			),
		];
		let total = 0;
		for (const r of list) total += expectSameHits(batch, r).length;
		expect(total).toBeGreaterThan(0);
		expect(batch.pickTreeBuilds).toBe(1);
	}
});

test("rays aimed at the corners and edges of rotated members give the same hits", () => {
	for (const offset of [0, 1e3, 1e5]) {
		const batch = new SDBatchedMesh(
			140,
			140 * 24,
			140 * 36,
			new THREE.MeshBasicMaterial(),
		);
		const matrices: THREE.Matrix4[] = [];
		const q = new THREE.Quaternion();
		const e = new THREE.Euler();
		for (let i = 0; i < 125; i++) {
			const id = batch.addInstance(
				batch.addGeometry(new THREE.BoxGeometry(size(i), 1, 1)),
			);
			const m = new THREE.Matrix4().compose(
				new THREE.Vector3(
					offset + (i % 5) * 2,
					offset + (Math.floor(i / 5) % 5) * 2,
					offset + Math.floor(i / 25) * 2,
				),
				q.setFromEuler(e.set(i * 0.37, i * 0.21, i * 0.13)),
				new THREE.Vector3(1, 1 + (i % 3) * 0.3, 1),
			);
			batch.setMatrixAt(id, m);
			matrices.push(m);
		}
		batch.updateMatrixWorld(true);
		warm(batch);
		expect(batch.pickTreeBuilds).toBe(1);
		let total = 0;
		let seed = 12345;
		const random = () => {
			seed = (seed * 1664525 + 1013904223) % 4294967296;
			return seed / 4294967296;
		};
		for (let k = 0; k < 120; k++) {
			const m = matrices[Math.floor(random() * matrices.length)];
			const corner = (): number => (random() < 0.5 ? -0.5 : 0.5);
			// A corner, or the middle of an edge.
			const target = new THREE.Vector3(corner(), corner(), corner());
			if (k % 2 === 1) target[["x", "y", "z"][k % 3] as "x"] = 0;
			target.applyMatrix4(m);
			const origin = new THREE.Vector3(
				offset - 6 + random() * 20,
				offset - 6 + random() * 20,
				offset - 6 + random() * 20,
			);
			total += expectSameHits(
				batch,
				raycaster(origin, target.sub(origin)),
			).length;
		}
		expect(total).toBeGreaterThan(0);
		expect(batch.pickTreeBuilds).toBe(1);
	}
});

test("members with a NaN or an infinite matrix do not hide the others", () => {
	const {batch, side, ids} = gridBatch(300);
	const nan = ids[5];
	const inf = ids[11];
	const bad = (value: number) => {
		const m = cellMatrix(0, side);
		m.elements[12] = value;
		return m;
	};
	batch.setMatrixAt(nan, bad(NaN));
	batch.setMatrixAt(inf, bad(Infinity));
	batch.updateMatrixWorld(true);
	warm(batch);
	expect(batch.pickTreeBuilds).toBe(1);
	let total = 0;
	const hitIds = new Set<number>();
	for (const r of rays(side)) {
		for (const h of expectSameHits(batch, r)) {
			hitIds.add(h.batchId as number);
			total++;
		}
	}
	expect(total).toBeGreaterThan(0);
	expect(hitIds.has(nan)).toBe(false);
	expect(hitIds.has(inf)).toBe(false);
	// The normal members are still hit: the ray through a centre.
	const mid = Math.floor(side / 2) * SPACING;
	const through = pickTwice(
		batch,
		raycaster(new THREE.Vector3(mid, mid, -10), new THREE.Vector3(0, 0, 1)),
	);
	expect(through.length).toBeGreaterThan(0);
	expect(batch.pickTreeBuilds).toBe(1);

	// A non-finite box would poison the boxes above it, and the tree would
	// test members for a ray through the gaps, where none is hit.
	const original = THREE.Mesh.prototype.raycast;
	let calls = 0;
	THREE.Mesh.prototype.raycast = function (...args) {
		calls++;
		return original.apply(this, args);
	};
	try {
		batch.raycast(
			raycaster(
				new THREE.Vector3(mid + SPACING / 2, mid + SPACING / 2, -10),
				new THREE.Vector3(0, 0, 1),
			),
			[],
		);
	} finally {
		THREE.Mesh.prototype.raycast = original;
	}
	expect(calls).toBe(0);
});

test("an empty batch gives no hits", () => {
	const batch = new SDBatchedMesh(
		8,
		24 * 8,
		36 * 8,
		new THREE.MeshBasicMaterial(),
	);
	batch.updateMatrixWorld(true);
	const r = raycaster(
		new THREE.Vector3(0, 0, -10),
		new THREE.Vector3(0, 0, 1),
	);
	expect(() => expectSameHits(batch, r)).not.toThrow();
	expect(expectSameHits(batch, r).length).toBe(0);
	expect(batch.pickTreeBuilds).toBe(1);
});

test("writing back a float64 matrix that rounds to the stored one does not rebuild", () => {
	const {batch, side, ids} = gridBatch(300);
	const mid = Math.floor(side / 2) * SPACING;
	const r = raycaster(
		new THREE.Vector3(mid, mid, -10),
		new THREE.Vector3(0, 0, 1),
	);
	const m = new THREE.Matrix4().compose(
		new THREE.Vector3(mid + 0.1, mid + 0.07, 0.3),
		new THREE.Quaternion().setFromEuler(new THREE.Euler(0.37, 0.37, 0.37)),
		new THREE.Vector3(1.1, 0.7, 1.3),
	);
	// Not exactly representable as float32.
	expect(m.elements.some((v) => Math.fround(v) !== v)).toBe(true);
	batch.setMatrixAt(ids[1], m);
	pickTwice(batch, r);
	const builds = batch.pickTreeBuilds;
	expect(builds).toBe(1);
	batch.setMatrixAt(ids[1], m.clone());
	pickTwice(batch, r);
	expect(batch.pickTreeBuilds).toBe(builds);
});

test("a tree built while a member is hidden still finds it once shown", () => {
	const {batch, side, ids} = gridBatch(300);
	const m = Math.floor(side / 2);
	const mid = m * SPACING;
	const member = ids[m + m * side + m * side * side];
	batch.setVisibleAt(member, false);
	warm(batch);
	expect(batch.pickTreeBuilds).toBe(1);
	batch.setVisibleAt(member, true);
	const hits = expectSameHits(
		batch,
		raycaster(new THREE.Vector3(mid, mid, -10), new THREE.Vector3(0, 0, 1)),
	);
	expect(hits.map((h) => h.batchId)).toContain(member);
	expect(batch.pickTreeBuilds).toBe(1);
});

test("writing back the same NaN matrix does not rebuild", () => {
	const {batch, side, ids} = gridBatch(300);
	const mid = Math.floor(side / 2) * SPACING;
	const r = raycaster(
		new THREE.Vector3(mid, mid, -10),
		new THREE.Vector3(0, 0, 1),
	);
	const bad = () => {
		const m = cellMatrix(0, side);
		m.elements[12] = NaN;
		return m;
	};
	batch.setMatrixAt(ids[5], bad());
	pickTwice(batch, r);
	expect(batch.pickTreeBuilds).toBe(1);
	batch.setMatrixAt(ids[5], bad());
	pickTwice(batch, r);
	expect(batch.pickTreeBuilds).toBe(1);
});
