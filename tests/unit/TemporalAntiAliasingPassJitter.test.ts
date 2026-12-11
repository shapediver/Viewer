import {expect, test} from "@playwright/test";
import * as THREE from "three";
import {TemporalAntiAliasingPass} from "../../rendering-engine/rendering-engine-threejs/src/managers/postprocessing/TemporalAntiAliasingPass";

const createPass = () => {
	const pass = new TemporalAntiAliasingPass(
		() => 0,
		() => 0,
	);
	// the pass has a history size after its first frame
	(pass as any)._targets = [
		new THREE.WebGLRenderTarget(64, 32),
		new THREE.WebGLRenderTarget(64, 32),
	];
	return pass;
};

const cameras = {
	perspective: () => new THREE.PerspectiveCamera(50, 2, 0.1, 100),
	orthographic: () => new THREE.OrthographicCamera(-2, 2, 1, -1, 0.1, 100),
};

for (const [name, create] of Object.entries(cameras)) {
	for (const mode of ["moving", "still"] as const) {
		test(`a ${mode} frame leaves a ${name} camera unchanged`, () => {
			const pass = createPass();
			const camera = create();
			camera.position.set(0, 0, 5);
			camera.updateProjectionMatrix();
			const projection = [...camera.projectionMatrix.elements];
			const aspect = (camera as THREE.PerspectiveCamera).aspect;

			for (let i = 0; i < 10; i++) {
				camera.position.x += 0.01;
				pass.begin(camera, mode);
				expect(camera.view?.enabled ?? false).toBe(false);
				expect([...camera.projectionMatrix.elements]).toEqual(
					projection,
				);
				expect((camera as THREE.PerspectiveCamera).aspect).toBe(aspect);
				pass.end(camera);
				expect(camera.view?.enabled ?? false).toBe(false);
				expect([...camera.projectionMatrix.elements]).toEqual(
					projection,
				);
				expect((camera as THREE.PerspectiveCamera).aspect).toBe(aspect);
			}
		});
	}
}
