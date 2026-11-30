import * as THREE from "three";

/**
 * Counts the triangle and point tests of a pick, for the performance tests
 * only. It does nothing unless a test created `trianglesTested` or
 * `pointsTested` on `globalThis.__nodeBoundsStats` before the first pick (the
 * object the bounds hierarchy writes its work into). Then it counts calls of
 * `Ray.intersectTriangle` (a triangle test, of `Mesh.raycast` and of the
 * BVH) and `Ray.distanceSqToPoint` (a point test, of `Points.raycast` and of
 * the point index).
 */
let installed = false;

export function installRaycastWorkCounters(): void {
	if (installed) return;
	const stats = (
		globalThis as {
			__nodeBoundsStats?: {
				trianglesTested?: number;
				pointsTested?: number;
			};
		}
	).__nodeBoundsStats;
	if (
		!stats ||
		(stats.trianglesTested === undefined &&
			stats.pointsTested === undefined)
	)
		return;
	installed = true;
	const proto = THREE.Ray.prototype;
	const intersectTriangle = proto.intersectTriangle;
	proto.intersectTriangle = function (
		this: THREE.Ray,
		...args: Parameters<THREE.Ray["intersectTriangle"]>
	) {
		stats.trianglesTested = (stats.trianglesTested ?? 0) + 1;
		return intersectTriangle.apply(this, args);
	};
	const distanceSqToPoint = proto.distanceSqToPoint;
	proto.distanceSqToPoint = function (
		this: THREE.Ray,
		...args: Parameters<THREE.Ray["distanceSqToPoint"]>
	) {
		stats.pointsTested = (stats.pointsTested ?? 0) + 1;
		return distanceSqToPoint.apply(this, args);
	};
}
