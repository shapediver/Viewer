import * as THREE from "three";

import {
	AbstractCamera,
	ORTHOGRAPHIC_CAMERA_DIRECTION,
	OrthographicCamera,
} from "@shapediver/viewer.rendering-engine.camera-engine";
import {
	IntersectionEngine,
	setPickGuards,
} from "@shapediver/viewer.rendering-engine.intersection-engine";
import {
	type IConvert3Dto2DResult,
	type IManager,
} from "@shapediver/viewer.rendering-engine.rendering-engine";
import {type ITreeNode} from "@shapediver/viewer.shared.node-tree";
import {ShapeDiverViewerViewportError} from "@shapediver/viewer.shared.services";
import {
	type IGeometryData,
	type IIntersectionFilter,
	type IRayTracingIntersection,
} from "@shapediver/viewer.shared.types";

import {vec2, vec3} from "gl-matrix";

import {RenderingEngine} from "../RenderingEngine";
import {
	SceneCacheGuard,
	type SceneCacheChannel,
} from "./sceneTree/SceneCacheGuard";

export class SceneTracingManager implements IManager {
	private readonly _intersectionManager: IntersectionEngine =
		IntersectionEngine.instance;
	private readonly _raycaster = new THREE.Raycaster();

	constructor(private readonly _renderingEngine: RenderingEngine) {}

	public convert3Dto2D(p: vec3): IConvert3Dto2DResult {
		const canvasPageCoordinates =
				this._renderingEngine.canvas.getBoundingClientRect(),
			width = this._renderingEngine.canvas.width,
			height = this._renderingEngine.canvas.height;

		const camera = this._renderingEngine.cameraEngine.camera;
		if (!camera)
			throw new ShapeDiverViewerViewportError(
				"SceneTracingManager.convert3Dto2D: No camera is defined for this viewer.",
			);

		if (camera instanceof OrthographicCamera) {
			const direction = vec3.sub(
				vec3.create(),
				camera.target,
				camera.position,
			);
			const length = vec3.length(direction);
			vec3.divide(
				direction,
				direction,
				vec3.fromValues(length, length, length),
			);
			this._raycaster.ray.direction.set(
				direction[0],
				direction[1],
				direction[2],
			);

			// set the origin of the ray to the opposite direction of the camera with the start at the initial provided point
			this._raycaster.ray.origin.set(
				p[0] + direction[0] * length,
				p[1] + direction[1] * length,
				p[2] + direction[2] * length,
			);
		} else {
			this._raycaster.ray.direction.set(p[0], p[1], p[2]);
			this._raycaster.ray.origin.set(0, 0, 0);
			(
				camera.convertedObject[this._renderingEngine.id] as THREE.Camera
			).localToWorld(this._raycaster.ray.origin);
			this._raycaster.ray.direction.sub(this._raycaster.ray.origin);
			this._raycaster.ray.direction.normalize();
		}

		let closestIntersectionDistance = Number.MAX_VALUE;
		this._renderingEngine.sceneTreeManager.scene.traverseVisible(
			(obj: THREE.Object3D) => {
				if (obj.userData.ignoreInRayTracingTest) return;
				// BatchedLines is a BatchedMesh, so it is instanceof Mesh, but
				// it draws lines: a label on its own line must not be hidden.
				if (
					obj instanceof THREE.Mesh &&
					(obj as {isLine?: boolean}).isLine !== true
				) {
					try {
						const curIntersections =
							this._raycaster.intersectObject(obj);
						if (curIntersections.length)
							if (
								curIntersections[0].distance <
								closestIntersectionDistance
							)
								closestIntersectionDistance =
									curIntersections[0].distance;
					} catch {
						// Three.js r162 does not null-check Triangle.getInterpolation,
						// which returns null for degenerate (zero-area) triangles,
						// causing "Cannot read properties of null (reading 'dot')".
						// Skip any mesh that triggers this to keep anchor positions working.
					}
				}
			},
		);

		const pos: vec2 = (<AbstractCamera>camera).project(vec3.clone(p));

		pos[0] = pos[0] * (width / 2) + width / 2;
		pos[1] = -(pos[1] * (height / 2)) + height / 2;

		// Convert drawing-buffer pixels to renderer pixels. The renderer pixel
		// ratio can intentionally differ from the device pixel ratio, for example
		// while taking a screenshot at an explicitly requested resolution.
		const pixelRatio = this._renderingEngine.renderer.getPixelRatio();
		pos[0] = pos[0] / pixelRatio;
		pos[1] = pos[1] / pixelRatio;

		// epsilon is added as a distance spacer as users tend to put the anchors of html elements directly at the vertices
		// with this we prevent flickering
		const eps = 0.0001;

		// the distance to the point
		const distance = vec3.distance(camera.position, p);

		return {
			distance,
			hidden: closestIntersectionDistance + eps < distance,
			container: vec2.clone(pos),
			client: vec2.fromValues(
				pos[0] + canvasPageCoordinates.left,
				pos[1] + canvasPageCoordinates.top,
			),
			page: vec2.fromValues(
				pos[0] + canvasPageCoordinates.left + window.pageXOffset,
				pos[1] + canvasPageCoordinates.top + window.pageYOffset,
			),
		};
	}

	/**
	 * Hands the picking caches of this viewport the change clock of its scene
	 * tree, so they validate only after a scene change.
	 */
	public init(): void {
		const sceneTreeManager = this._renderingEngine.sceneTreeManager;
		const watched: SceneCacheChannel[] = [
			"geometry",
			"transformation",
			"visibility",
			"structure",
			"drawSet",
			"rendererType",
		];
		// Each picking cache gets guards of its own.
		setPickGuards(this._renderingEngine.id, () => ({
			bounds: new SceneCacheGuard(sceneTreeManager, watched),
			instances: new SceneCacheGuard(sceneTreeManager, [
				...watched,
				"material",
			]),
		}));
	}

	public dispose(): void {
		setPickGuards(this._renderingEngine.id, undefined);
	}

	/**
	 * Calculate the ray that is created by the mouse event and the camera.
	 *
	 * @param event
	 * @returns
	 */
	public pointerEventToRay(event: PointerEvent): {
		origin: vec3;
		direction: vec3;
	} {
		const rect = this._renderingEngine.canvas.getBoundingClientRect();
		const camera = this._renderingEngine.cameraEngine.camera;
		if (!camera)
			throw new ShapeDiverViewerViewportError(
				"SceneTracingManager.pointerEventToRay: No camera is defined for this viewer.",
			);

		const _mouse_x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
		const _mouse_y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

		let origin = vec3.clone(camera.position);
		let direction;
		if (camera instanceof OrthographicCamera) {
			if (camera.direction == ORTHOGRAPHIC_CAMERA_DIRECTION.TOP) {
				origin = vec3.add(
					vec3.create(),
					camera.position,
					vec3.fromValues(
						_mouse_x * camera.right,
						_mouse_y * camera.top,
						0,
					),
				);
			} else if (
				camera.direction == ORTHOGRAPHIC_CAMERA_DIRECTION.BOTTOM
			) {
				origin = vec3.add(
					vec3.create(),
					camera.position,
					vec3.fromValues(
						_mouse_x * camera.left,
						_mouse_y * camera.top,
						0,
					),
				);
			} else if (camera.direction == ORTHOGRAPHIC_CAMERA_DIRECTION.LEFT) {
				origin = vec3.add(
					vec3.create(),
					camera.position,
					vec3.fromValues(
						0,
						_mouse_x * camera.left,
						_mouse_y * camera.top,
					),
				);
			} else if (
				camera.direction == ORTHOGRAPHIC_CAMERA_DIRECTION.RIGHT
			) {
				origin = vec3.add(
					vec3.create(),
					camera.position,
					vec3.fromValues(
						0,
						_mouse_x * camera.right,
						_mouse_y * camera.top,
					),
				);
			} else if (
				camera.direction == ORTHOGRAPHIC_CAMERA_DIRECTION.FRONT
			) {
				origin = vec3.add(
					vec3.create(),
					camera.position,
					vec3.fromValues(
						_mouse_x * camera.right,
						0,
						_mouse_y * camera.top,
					),
				);
			} else if (camera.direction == ORTHOGRAPHIC_CAMERA_DIRECTION.BACK) {
				origin = vec3.add(
					vec3.create(),
					camera.position,
					vec3.fromValues(
						_mouse_x * camera.left,
						0,
						_mouse_y * camera.top,
					),
				);
			} else {
				// for the custom camera, the origin is on the camera plane and needs to be rotated according to the direction
				direction = vec3.normalize(
					vec3.create(),
					vec3.sub(vec3.create(), camera.target, camera.position),
				);
				const up = vec3.normalize(vec3.create(), camera.up);
				const right = vec3.normalize(
					vec3.create(),
					vec3.cross(vec3.create(), direction, up),
				);

				const x = _mouse_x * camera.right;
				const y = _mouse_y * camera.top;

				origin = vec3.add(
					vec3.create(),
					camera.position,
					vec3.add(
						vec3.create(),
						vec3.scale(vec3.create(), right, x),
						vec3.scale(vec3.create(), up, y),
					),
				);
			}
		}

		if (!direction)
			direction = vec3.normalize(
				vec3.create(),
				vec3.sub(
					vec3.create(),
					camera.unproject(vec3.fromValues(_mouse_x, _mouse_y, 0.5)),
					origin,
				),
			);

		return {origin, direction};
	}

	public raytraceScene(
		origin: vec3,
		direction: vec3,
		filterCriteria?: IIntersectionFilter[],
	): {
		distance: number;
		node: ITreeNode;
		data?: IGeometryData;
		normal?: vec3;
	}[] {
		const intersect = this._intersectionManager.intersect(
			{origin, direction},
			this._renderingEngine.id,
			filterCriteria,
		) as IRayTracingIntersection[];
		return intersect.map((i) => {
			return {
				distance: i.distance,
				node: i.node,
				data: i.geometryData,
				normal: i.normal,
			};
		});
	}
}
