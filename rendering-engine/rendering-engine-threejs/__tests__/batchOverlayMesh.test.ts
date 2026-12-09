import * as THREE from "three";
import {BatchOverlayMesh} from "../src/objects/BatchOverlayMesh";
import {SDObject, renderInScope, setBatchHidden} from "../src/objects/SDObject";

// Some local installs resolve an ESM-only `uuid` that ts-jest cannot load.
// Virtual: CI's install does not resolve `uuid` from this package.
jest.mock(
	"uuid",
	() => ({
		parse: () => new Uint8Array(16),
		stringify: () => "00000000-0000-0000-0000-000000000000",
		v4: () => "00000000-0000-0000-0000-000000000000",
	}),
	{virtual: true},
);

/**
 * SS-10798: the overlay mesh draws a highlighted batch member from its source
 * mesh, and a source mesh drawn by an overlay does not make three.js walk the
 * children of its parent.
 */

const makeSource = (): THREE.Mesh => {
	const source: THREE.Mesh = new THREE.Mesh(
		new THREE.BoxGeometry(),
		new THREE.MeshStandardMaterial(),
	);
	source.castShadow = true;
	source.receiveShadow = true;
	source.renderOrder = 7;
	source.frustumCulled = false;
	source.userData = {marker: 1};
	source.layers.set(3);
	return source;
};

describe("BatchOverlayMesh", () => {
	test("reads what it draws from the source", () => {
		const source = makeSource();
		const first = source.material;
		const overlay = new BatchOverlayMesh(source);
		expect(overlay.geometry).toBe(source.geometry);
		// The constructor copies the material.
		expect(overlay.material).toBe(first);
		expect(overlay.castShadow).toBe(true);
		expect(overlay.receiveShadow).toBe(true);
		expect(overlay.renderOrder).toBe(7);
		expect(overlay.frustumCulled).toBe(false);
		expect(overlay.userData).toBe(source.userData);
		expect(overlay.matrixWorld).toBe(source.matrixWorld);
		expect(overlay.layers).toBe(source.layers);
		expect(overlay.source).toBe(source);

		source.renderOrder = 9;
		source.castShadow = false;
		const next = new THREE.MeshStandardMaterial();
		source.material = next;
		expect(overlay.renderOrder).toBe(9);
		expect(overlay.castShadow).toBe(false);
		// The material is the overlay's own until the manager syncs it.
		expect(overlay.material).toBe(first);
		expect(overlay.material).not.toBe(next);
	});

	test("a material write sticks and leaves the source alone", () => {
		const source = makeSource();
		const original = source.material;
		const overlay = new BatchOverlayMesh(source);
		const pass = new THREE.MeshNormalMaterial();
		overlay.material = pass;
		expect(overlay.material).toBe(pass);
		expect(source.material).toBe(original);
		// The manager syncs it from the source.
		overlay.material = source.material;
		expect(overlay.material).toBe(original);
	});

	test("raycast hits the source geometry and reports the source", () => {
		const source = makeSource();
		const overlay = new BatchOverlayMesh(source);
		source.updateMatrixWorld(true);
		const raycaster = new THREE.Raycaster(
			new THREE.Vector3(0, 0, 5),
			new THREE.Vector3(0, 0, -1),
		);
		raycaster.layers.enable(3);
		const hits: THREE.Intersection[] = [];
		raycaster.intersectObject(overlay, false, hits);
		expect(hits.length).toBeGreaterThan(0);
		expect(hits[0].object).toBe(source);
		// A ray beside the box finds nothing.
		const miss = new THREE.Raycaster(
			new THREE.Vector3(5, 5, 5),
			new THREE.Vector3(0, 0, -1),
		);
		miss.layers.enable(3);
		expect(miss.intersectObject(overlay, false)).toHaveLength(0);
	});

	test("is visible unless a pass hid it or an SDObject ancestor is hidden", () => {
		const grand = new SDObject("grand", "1");
		const parent = new SDObject("parent", "1");
		const root = new SDObject("root", "1");
		const source = makeSource();
		root.add(grand);
		grand.add(parent);
		parent.add(source);
		const overlay = new BatchOverlayMesh(source);
		expect(overlay.visible).toBe(true);

		// The source is hidden (its batch role), the overlay still draws.
		source.visible = false;
		expect(overlay.visible).toBe(true);
		source.visible = true;

		parent.visible = false;
		expect(overlay.visible).toBe(false);
		parent.visible = true;
		grand.visible = false;
		expect(overlay.visible).toBe(false);
		grand.visible = true;
		expect(overlay.visible).toBe(true);

		// A pass hides it with its own flag, and shows it again.
		overlay.visible = false;
		expect(overlay.visible).toBe(false);
		overlay.visible = true;
		expect(overlay.visible).toBe(true);
		// The flag and the ancestors both count.
		overlay.visible = false;
		parent.visible = false;
		parent.visible = true;
		expect(overlay.visible).toBe(false);
		overlay.visible = true;
		expect(overlay.visible).toBe(true);
	});

	test("draws inside a render that cuts its source's branch", () => {
		const root = new SDObject("root", "1");
		const parent = new SDObject("parent", "1");
		const source = makeSource();
		root.add(parent);
		parent.add(source);
		setBatchHidden(source, true);
		const overlay = new BatchOverlayMesh(source);
		root.add(overlay);
		// The branch of the source is cut: an SDObject reads false in the scope.
		expect(parent.SDcutState).toBe(true);
		expect(renderInScope(true, () => parent.visible)).toBe(false);
		expect(renderInScope(true, () => overlay.visible)).toBe(true);
		// Hidden for real: it does not draw, in the scope or outside it.
		parent.visible = false;
		expect(renderInScope(true, () => overlay.visible)).toBe(false);
		expect(overlay.visible).toBe(false);
	});

	test("writes after construction do not stick, a new geometry shows", () => {
		const source = makeSource();
		const overlay = new BatchOverlayMesh(source);
		overlay.castShadow = !source.castShadow;
		overlay.receiveShadow = !source.receiveShadow;
		overlay.renderOrder = 99;
		overlay.frustumCulled = !source.frustumCulled;
		expect(overlay.castShadow).toBe(source.castShadow);
		expect(overlay.receiveShadow).toBe(source.receiveShadow);
		expect(overlay.renderOrder).toBe(source.renderOrder);
		expect(overlay.frustumCulled).toBe(source.frustumCulled);
		const geometry = new THREE.SphereGeometry();
		source.geometry = geometry;
		expect(overlay.geometry).toBe(geometry);
	});
});

describe("the render-list walk count of a parent (SS-10606, SS-10798)", () => {
	const N = 25;
	const build = () => {
		const parent = new SDObject("parent", "1");
		const children = Array.from({length: N}, () => makeSource());
		for (const child of children) parent.add(child);
		return {parent, children};
	};

	test("SS-10606 guard: batch-hidden members leave the parent cut", () => {
		const {parent, children} = build();
		expect(parent.SDwalkNeeded).toBe(N);
		for (const child of children) setBatchHidden(child, true);
		expect(parent.SDwalkNeeded).toBe(0);
		expect(parent.SDcutState).toBe(true);
	});

	test("SS-10606 guard: a hidden then shown member changes the count by one", () => {
		const {parent, children} = build();
		for (const child of children) setBatchHidden(child, true);
		expect(children[0].visible).toBe(false);
		expect(parent.SDwalkNeeded).toBe(0);
		// Showing it again (the overlay is gone, the mesh is drawn itself).
		setBatchHidden(children[0], false);
		expect(parent.SDwalkNeeded).toBe(1);
		setBatchHidden(children[0], true);
		expect(parent.SDwalkNeeded).toBe(0);
	});
});
