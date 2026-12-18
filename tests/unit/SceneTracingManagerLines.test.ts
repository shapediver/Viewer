import {expect, test} from "@playwright/test";
import {PRIMITIVE_MODE} from "@shapediver/viewer.shared.types";
import {vec2, vec3} from "gl-matrix";
import * as THREE from "three";
import {SceneTracingManager} from "../../rendering-engine/rendering-engine-threejs/src/managers/SceneTracingManager";
import {BatchedLines} from "../../rendering-engine/rendering-engine-threejs/src/objects/BatchedLines";

/**
 * A hideable anchor on line geometry is not hidden by its own line (SS-10906).
 * `BatchedLines` is a `BatchedMesh`, so it is `instanceof THREE.Mesh`, and the
 * ray to the anchor hits the line within `raycaster.params.Line.threshold`
 * just in front of the anchor. Real triangle meshes still hide the anchor.
 */

const ENGINE_ID = "engine";
const EYE = new THREE.Vector3(0, 3, 10);

/** A tracing manager over a stub engine with a perspective camera at `EYE`. */
function setup() {
	const scene = new THREE.Scene();
	const converted = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
	converted.position.copy(EYE);
	converted.lookAt(0, 0, 0);
	converted.updateMatrixWorld(true);
	const camera = {
		position: vec3.fromValues(EYE.x, EYE.y, EYE.z),
		project: () => vec2.fromValues(0, 0),
		convertedObject: {[ENGINE_ID]: converted},
	};
	const engine = {
		id: ENGINE_ID,
		canvas: {
			getBoundingClientRect: () => ({left: 0, top: 0}),
			width: 100,
			height: 100,
		},
		cameraEngine: {camera},
		renderer: {getPixelRatio: () => 1},
		sceneTreeManager: {scene},
	};
	(globalThis as {window?: unknown}).window ??= {
		pageXOffset: 0,
		pageYOffset: 0,
	};
	const manager = new SceneTracingManager(engine as never);
	return {manager, scene};
}

/** The ray the manager casts from the camera to `p`. */
function rayTo(p: vec3): THREE.Raycaster {
	const raycaster = new THREE.Raycaster();
	raycaster.ray.origin.copy(EYE);
	raycaster.ray.direction.set(p[0], p[1], p[2]).sub(EYE).normalize();
	return raycaster;
}

const ANCHOR = vec3.fromValues(0, 0, 0);

for (const smooth of [false, true])
	test(`a ${smooth ? "smooth" : "GL"} line next to the anchor does not hide it`, () => {
		const {manager, scene} = setup();
		// the segment passes just in front of the anchor, as seen from the camera
		const batch = new BatchedLines(
			PRIMITIVE_MODE.LINES,
			1,
			smooth ? 4 : 2,
			smooth ? 6 : 2,
			new THREE.LineBasicMaterial(),
			smooth,
		);
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute(
			"position",
			new THREE.Float32BufferAttribute([-1, 0, 0.5, 1, 0, 0.5], 3),
		);
		geometry.setIndex([0, 1]);
		batch.addInstance(batch.addGeometry(geometry));
		scene.add(batch);
		scene.updateMatrixWorld(true);

		const distance = EYE.distanceTo(new THREE.Vector3(0, 0, 0));
		const hits = rayTo(ANCHOR).intersectObject(batch);
		expect(hits.length).toBeGreaterThan(0);
		expect(hits[0].distance).toBeLessThan(distance - 0.0001);

		expect(manager.convert3Dto2D(ANCHOR).hidden).toBe(false);
	});

test("a triangle mesh in front of the anchor hides it", () => {
	const {manager, scene} = setup();
	const plane = new THREE.Mesh(
		new THREE.PlaneGeometry(4, 4),
		new THREE.MeshBasicMaterial({side: THREE.DoubleSide}),
	);
	plane.position.set(0, 0, 2);
	scene.add(plane);
	scene.updateMatrixWorld(true);

	expect(manager.convert3Dto2D(ANCHOR).hidden).toBe(true);
});

test("a triangle batch in front of the anchor hides it", () => {
	const {manager, scene} = setup();
	const batch = new THREE.BatchedMesh(
		1,
		4,
		6,
		new THREE.MeshBasicMaterial({side: THREE.DoubleSide}),
	);
	batch.addInstance(batch.addGeometry(new THREE.PlaneGeometry(4, 4)));
	batch.position.set(0, 0, 2);
	scene.add(batch);
	scene.updateMatrixWorld(true);

	expect(manager.convert3Dto2D(ANCHOR).hidden).toBe(true);
});
