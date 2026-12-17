import {type IViewportApi, SystemInfo} from "@shapediver/viewer";
import {type IRay, type IVisualizationSettings} from "@shapediver/viewer.shared.types";
import {mat4, vec3} from "gl-matrix";
import {computePointGrabThreshold} from "./pointGrabThreshold";

export class GeometryMathManager {
	// #region Properties (6)

	#grabScaleProvider: (() => number) | undefined;
	#localToWorldMatrix: mat4 = mat4.create();
	readonly #settings: IVisualizationSettings;
	readonly #viewport: IViewportApi;

	// Scratch vec3s reused in closestPointOnLine to avoid per-frame allocation.
	readonly #scratchLineDir: vec3 = vec3.create();
	readonly #scratchV: vec3 = vec3.create();
	readonly #scratchScale: vec3 = vec3.create();

	// #endregion Properties (6)

	// #region Constructors (1)

	constructor(viewport: IViewportApi, settings: IVisualizationSettings) {
		this.#viewport = viewport;
		this.#settings = settings;
	}

	// #endregion Constructors (1)

	/**
	 * Set the matrix that transforms local-space points to world space.
	 * When set, screenSpaceDistanceCheck will transform points before projecting
	 * via camera.project(), which expects world-space input.
	 * Defaults to identity (local space = world space).
	 */
	public set localToWorldMatrix(m: mat4) {
		this.#localToWorldMatrix = m;
	}

	/**
	 * Set a provider for the grab scale of points, a value in [0, 1]. 1 (or no
	 * provider) is the regular grab area of a point, 0 shrinks it to the drawn
	 * point (size_0), in between it shrinks linearly. It only affects the point
	 * distance checks (checkPointDistances).
	 */
	public setGrabScaleProvider(provider?: () => number): void {
		this.#grabScaleProvider = provider;
	}

	/**
	 * The size of a point as drawn (canvas px): the size setting, scaled with
	 * the point size of the viewport and the height of the viewport, like the
	 * rendering engine does (MaterialLoader.assignPointSize; the render scale
	 * keeps the size on screen).
	 */
	private drawnPointSize(size: number): number {
		const height = this.#viewport.canvas.clientHeight || 1080;
		return size * this.#viewport.pointSize * (height / 1080);
	}

	// #region Public Methods (9)

	/**
	 * Check which distances of lines to ray
	 *
	 * @param ray
	 * @returns
	 */
	public checkLineDistances(
		ray: IRay,
		positionArray: Float32Array,
		indicesArrayLines?: Uint8Array | null,
	): {index: number[]; distance: number}[] | undefined {
		// if there are no line array indices, return
		if (!indicesArrayLines) return;

		/**
		 * Calculate line distances to ray
		 */
		const distances: {
			index: number[];
			distance: number;
		}[] = [];

		for (let i = 0; i < indicesArrayLines.length; i += 2) {
			const firstIndex = indicesArrayLines.at(i)!;
			const secondIndex = indicesArrayLines.at(i + 1)!;
			const lineStart = vec3.fromValues(
				positionArray.at(firstIndex * 3)!,
				positionArray.at(firstIndex * 3 + 1)!,
				positionArray.at(firstIndex * 3 + 2)!,
			);
			const lineEnd = vec3.fromValues(
				positionArray.at(secondIndex * 3)!,
				positionArray.at(secondIndex * 3 + 1)!,
				positionArray.at(secondIndex * 3 + 2)!,
			);

			const {closestPointOnRay, closestPointOnLine} =
				this.closestPointsRayLine(ray, lineStart, lineEnd);
			if (
				this.screenSpaceDistanceCheck(
					closestPointOnRay,
					closestPointOnLine,
					this.#settings.points.size_0! *
						this.#settings.distanceMultiplicationFactor,
				).check === false
			)
				continue;

			distances.push({
				index: [firstIndex, secondIndex],
				distance: vec3.distance(closestPointOnRay, closestPointOnLine),
			});
		}

		// if there are no distances, return
		if (distances.length === 0) return;

		return distances.sort((a, b) => a.distance - b.distance);
	}

	/**
	 * Check which distances of points to ray
	 *
	 * @param ray
	 * @param positionArray
	 * @param drawnSize the size setting of the drawn points (default: the size
	 * of the points settings), the grab area shrinks to it (as drawn, in canvas
	 * px) with the grab scale
	 * @returns
	 */
	public checkPointDistances(
		ray: IRay,
		positionArray: Float32Array,
		drawnSize?: number,
	):
		| {
				index: number;
				distance: number;
		  }[]
		| undefined {
		/**
		 * Calculate point distances to ray
		 */
		const distances: {
			index: number;
			distance: number;
		}[] = [];

		// the grab area: the regular one (also on mobile) shrinks towards the
		// drawn point with the grab scale
		const grabScale = this.#grabScaleProvider?.();
		const size = this.#settings.points.size_0!;
		const threshold = computePointGrabThreshold(
			size,
			this.#settings.distanceMultiplicationFactor,
			SystemInfo.instance.isMobile,
			grabScale,
			grabScale !== undefined && grabScale < 1
				? this.drawnPointSize(drawnSize ?? size)
				: undefined,
		);

		for (let i = 0; i < positionArray.length; i += 3) {
			const point = vec3.fromValues(
				positionArray.at(i)!,
				positionArray.at(i + 1)!,
				positionArray.at(i + 2)!,
			);

			// distance from point to ray
			const closestPoint = this.closestPoint(ray, point);
			if (
				this.screenSpaceDistanceCheck(
					point,
					closestPoint,
					threshold,
					true,
				).check === false
			)
				continue;

			distances.push({
				index: i / 3,
				distance: vec3.distance(point, closestPoint),
			});
		}

		// if there are no distances, return
		if (distances.length === 0) return;

		// sort distances
		return distances.sort((a, b) => a.distance - b.distance);
	}

	public close(): void {}

	/**
	 * Calculate the closest point on a ray to a point
	 *
	 * @param ray
	 * @param point
	 * @returns
	 */
	public closestPoint(ray: IRay, point: vec3): vec3 {
		// distance from point to ray
		const dot = vec3.dot(
			ray.direction,
			vec3.sub(vec3.create(), point, ray.origin),
		);
		// closest point on ray to point
		return vec3.add(
			vec3.create(),
			ray.origin,
			vec3.multiply(
				vec3.create(),
				ray.direction,
				vec3.fromValues(dot, dot, dot),
			),
		);
	}

	/**
	 * Calculate the closest point on a line to a point
	 *
	 * @param start
	 * @param end
	 * @param point
	 */
	public closestPointOnLine(start: vec3, end: vec3, point: vec3): vec3 {
		const lineDir = vec3.sub(this.#scratchLineDir, end, start);
		// Vector from linePoint to point
		const v = vec3.sub(this.#scratchV, point, start);

		// Line direction dot product with itself
		const dirDotDir = vec3.dot(lineDir, lineDir);

		// If the direction vector is a zero vector, return the line point as closest point
		if (dirDotDir === 0) return start;

		// Projection factor t
		const t = vec3.dot(v, lineDir) / dirDotDir;

		// Closest point on the line (the returned vec3 is a new allocation the caller owns)
		return vec3.add(
			vec3.create(),
			start,
			vec3.scale(this.#scratchScale, lineDir, t),
		);
	}

	/**
	 * Calculate the closest point on a plane to a point
	 *
	 * @param point
	 * @param planeNormal
	 * @param planeOrigin
	 * @returns
	 */
	public closestPointOnPlane(
		planeOrigin: vec3,
		planeNormal: vec3,
		point: vec3,
	): vec3 {
		// Calculate the vector from the plane origin to the point
		const toPoint = vec3.sub(vec3.create(), point, planeOrigin);

		// Project the vector onto the plane normal
		const projectionLength = vec3.dot(toPoint, planeNormal);
		const projectionVector = vec3.scale(
			vec3.create(),
			planeNormal,
			projectionLength,
		);

		// Subtract the projection vector from the original point to get the projected point
		return vec3.sub(vec3.create(), point, projectionVector);
	}

	/**
	 * Calculate the distance between a ray and a line segment
	 *
	 * @param ray
	 * @param lineStart
	 * @param lineEnd
	 * @returns
	 */
	public closestPointsRayLine(
		ray: IRay,
		lineStart: vec3,
		lineEnd: vec3,
	): {closestPointOnRay: vec3; closestPointOnLine: vec3} {
		// direction of line
		const lineDirection = vec3.normalize(
			vec3.create(),
			vec3.subtract(vec3.create(), lineEnd, lineStart),
		);

		// cross product of ray direction and line direction
		const crossProduct = vec3.cross(
			vec3.create(),
			ray.direction,
			lineDirection,
		);

		// length of cross product
		const crossProductLength = vec3.length(crossProduct);

		if (crossProductLength < 0.0001) {
			// ray and line are parallel, calculate the distance differently
			const closestPointOnRay = ray.origin;
			const closestPointOnLine = vec3.add(
				vec3.create(),
				lineStart,
				vec3.scale(
					vec3.create(),
					lineDirection,
					vec3.dot(
						vec3.subtract(vec3.create(), ray.origin, lineStart),
						lineDirection,
					),
				),
			);
			return {
				closestPointOnRay,
				closestPointOnLine,
			};
		}

		const t = vec3.sub(vec3.create(), lineStart, ray.origin);
		const u = vec3.cross(vec3.create(), t, lineDirection);
		const v = vec3.cross(vec3.create(), t, ray.direction);

		const tValue = vec3.dot(u, crossProduct) / crossProductLength ** 2;
		const uValue = vec3.dot(v, crossProduct) / crossProductLength ** 2;

		const closestPointOnRay = vec3.add(
			vec3.create(),
			ray.origin,
			vec3.scale(vec3.create(), ray.direction, tValue),
		);

		// restrict the closest point on line to the line segment
		let closestPointOnLine: vec3;
		if (uValue < 0) {
			closestPointOnLine = lineStart;
		} else if (uValue > vec3.distance(lineStart, lineEnd)) {
			closestPointOnLine = lineEnd;
		} else {
			closestPointOnLine = vec3.add(
				vec3.create(),
				lineStart,
				vec3.scale(vec3.create(), lineDirection, uValue),
			);
		}

		return {
			closestPointOnRay,
			closestPointOnLine,
		};
	}

	/**
	 * Calculate the distance between two rays
	 *
	 * @param ray1
	 * @param ray2
	 * @returns
	 */
	public closestPointsRayRay(
		ray1: IRay,
		ray2: IRay,
	): {closestPointOnRay1: vec3; closestPointOnRay2: vec3} {
		// cross product of ray1 direction and ray2 direction
		const crossProduct = vec3.cross(
			vec3.create(),
			ray1.direction,
			ray2.direction,
		);

		// length of cross product
		const crossProductLength = vec3.length(crossProduct);

		if (crossProductLength < 0.0001) {
			// ray1 and ray2 are parallel, calculate the distance differently
			const closestPointOnRay1 = ray1.origin;
			const closestPointOnRay2 = vec3.add(
				vec3.create(),
				ray2.origin,
				vec3.scale(
					vec3.create(),
					ray2.direction,
					vec3.dot(
						vec3.subtract(vec3.create(), ray1.origin, ray2.origin),
						ray2.direction,
					),
				),
			);
			return {
				closestPointOnRay1,
				closestPointOnRay2,
			};
		}

		const t = vec3.sub(vec3.create(), ray2.origin, ray1.origin);
		const u = vec3.cross(vec3.create(), t, ray2.direction);
		const v = vec3.cross(vec3.create(), t, ray1.direction);

		const tValue = vec3.dot(u, crossProduct) / crossProductLength ** 2;
		const uValue = vec3.dot(v, crossProduct) / crossProductLength ** 2;

		const closestPointOnRay1 = vec3.add(
			vec3.create(),
			ray1.origin,
			vec3.scale(vec3.create(), ray1.direction, tValue),
		);
		const closestPointOnRay2 = vec3.add(
			vec3.create(),
			ray2.origin,
			vec3.scale(vec3.create(), ray2.direction, uValue),
		);

		return {
			closestPointOnRay1,
			closestPointOnRay2,
		};
	}

	public screenSpaceDistanceCheck(
		point1: vec3,
		point2: vec3,
		threshold: number,
		skipMobileDoubling: boolean = false,
	) {
		const camera = this.#viewport.camera!;

		// Transform local-space points to world space before projection.
		// camera.project() expects world-space input.
		const ws1 = vec3.transformMat4(
			vec3.create(),
			point1,
			this.#localToWorldMatrix,
		);
		const ws2 = vec3.transformMat4(
			vec3.create(),
			point2,
			this.#localToWorldMatrix,
		);

		// Project points to NDC
		const screenPos1 = camera.project(ws1);
		const screenPos2 = camera.project(ws2);

		const width = this.#viewport.canvas.width;
		const height = this.#viewport.canvas.height;

		const x1 = screenPos1[0] * (width / 2) + width / 2;
		const y1 = -(screenPos1[1] * (height / 2) + height / 2);

		const x2 = screenPos2[0] * (width / 2) + width / 2;
		const y2 = -(screenPos2[1] * (height / 2) + height / 2);

		const distanceSquared = (x2 - x1) ** 2 + (y2 - y1) ** 2;

		const thresholdValue =
			SystemInfo.instance.isMobile && !skipMobileDoubling
				? threshold * 2
				: threshold;
		return {
			distanceSquared: distanceSquared,
			check: distanceSquared * 4 < thresholdValue ** 2,
		};
	}

	// #endregion Public Methods (9)
}
