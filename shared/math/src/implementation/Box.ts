import {type IBox, type ISphere} from "@shapediver/viewer.shared.types";
import {mat4, vec3, vec4} from "gl-matrix";
import {Sphere} from "..";

export class Box implements IBox {
	// #region Properties (2)

	private _boundingSphere: ISphere = new Sphere();
	private _boundingSphereState: {min: vec3; max: vec3} = {
		min: vec3.create(),
		max: vec3.create(),
	};

	// #endregion Properties (2)

	// #region Constructors (1)
	constructor(
		private _min: vec3 = vec3.fromValues(Infinity, Infinity, Infinity),
		private _max: vec3 = vec3.fromValues(-Infinity, -Infinity, -Infinity),
	) {}

	// #endregion Constructors (1)

	// #region Public Accessors (5)

	public intersect(origin: vec3, direction: vec3): number | null {
		let tmin, tmax, txmin, txmax, tymin, tymax, tzmin, tzmax;

		const min = this._min,
			max = this._max;
		const invdirx = 1 / direction[0],
			invdiry = 1 / direction[1],
			invdirz = 1 / direction[2];

		txmin =
			invdirx >= 0
				? (min[0] - origin[0]) * invdirx
				: (max[0] - origin[0]) * invdirx;
		txmax =
			invdirx >= 0
				? (max[0] - origin[0]) * invdirx
				: (min[0] - origin[0]) * invdirx;
		tmin = txmin;
		tmax = txmax;

		tymin =
			invdiry >= 0
				? (min[1] - origin[1]) * invdiry
				: (max[1] - origin[1]) * invdiry;
		tymax =
			invdiry >= 0
				? (max[1] - origin[1]) * invdiry
				: (min[1] - origin[1]) * invdiry;

		if (tmin > tymax || tymin > tmax) return null;

		// These lines also handle the case where tmin or tmax is NaN
		// (result of 0 * Infinity). x !== x returns true if x is NaN

		if (tymin > tmin || tmin !== tmin) tmin = tymin;
		if (tymax < tmax || tmax !== tmax) tmax = tymax;

		tzmin =
			invdirz >= 0
				? (min[2] - origin[2]) * invdirz
				: (max[2] - origin[2]) * invdirz;
		tzmax =
			invdirz >= 0
				? (max[2] - origin[2]) * invdirz
				: (min[2] - origin[2]) * invdirz;

		if (tmin > tzmax || tzmin > tmax) return null;
		if (tzmin > tmin || tmin !== tmin) tmin = tzmin;
		if (tzmax < tmax || tmax !== tmax) tmax = tzmax;

		//return point closest to the ray (positive side)
		if (tmax < 0) return null;
		return tmin >= 0 ? tmin : tmax;
	}

	public intersects(origin: vec3, direction: vec3): boolean {
		return this.intersect(origin, direction) === null ? false : true;
	}

	public get boundingSphere(): ISphere {
		const min = this._min,
			max = this._max,
			state = this._boundingSphereState;
		if (
			!(
				state.min[0] === min[0] &&
				state.min[1] === min[1] &&
				state.min[2] === min[2] &&
				state.max[0] === max[0] &&
				state.max[1] === max[1] &&
				state.max[2] === max[2]
			)
		) {
			this._boundingSphere.setFromBox(this);
			this._boundingSphereState = {
				min: vec3.clone(min),
				max: vec3.clone(max),
			};
		}
		return this._boundingSphere;
	}

	public get max(): vec3 {
		return this._max;
	}

	public set max(value: vec3) {
		this._max = value;
	}

	public get min(): vec3 {
		return this._min;
	}

	public set min(value: vec3) {
		this._min = value;
	}

	// #endregion Public Accessors (5)

	// #region Public Methods (5)

	public applyMatrix(matrix: mat4): Box {
		const min = this._min,
			max = this._max;
		let minX = Infinity,
			minY = Infinity,
			minZ = Infinity,
			maxX = -Infinity,
			maxY = -Infinity,
			maxZ = -Infinity;

		// The eight corners through the matrix, as vec3.transformMat4 does,
		// without a vector per corner. The bounds are rounded once at the end:
		// a minimum of rounded values is the rounded minimum.
		for (let i = 0; i < 8; i++) {
			const x = i & 4 ? max[0] : min[0],
				y = i & 2 ? max[1] : min[1],
				z = i & 1 ? max[2] : min[2];
			const w =
				matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15] ||
				1.0;
			const px =
					(matrix[0] * x +
						matrix[4] * y +
						matrix[8] * z +
						matrix[12]) /
					w,
				py =
					(matrix[1] * x +
						matrix[5] * y +
						matrix[9] * z +
						matrix[13]) /
					w,
				pz =
					(matrix[2] * x +
						matrix[6] * y +
						matrix[10] * z +
						matrix[14]) /
					w;
			minX = Math.min(minX, px);
			minY = Math.min(minY, py);
			minZ = Math.min(minZ, pz);
			maxX = Math.max(maxX, px);
			maxY = Math.max(maxY, py);
			maxZ = Math.max(maxZ, pz);
		}

		this._min = vec3.fromValues(minX, minY, minZ);
		this._max = vec3.fromValues(maxX, maxY, maxZ);
		return this;
	}

	public clone(): IBox {
		return new Box(vec3.clone(this._min), vec3.clone(this._max));
	}

	public containsPoint(point: vec3): boolean {
		const min = this._min,
			max = this._max;
		return point[0] < min[0] ||
			point[0] > max[0] ||
			point[1] < min[1] ||
			point[1] > max[1] ||
			point[2] < min[2] ||
			point[2] > max[2]
			? false
			: true;
	}

	public clampPoint(point: vec3): vec3 {
		const min = this._min,
			max = this._max;
		point[0] = Math.max(min[0], Math.min(max[0], point[0]));
		point[1] = Math.max(min[1], Math.min(max[1], point[1]));
		point[2] = Math.max(min[2], Math.min(max[2], point[2]));
		return point;
	}

	public setFromAttributeArray(
		array:
			| Int8Array
			| Uint8Array
			| Int16Array
			| Uint16Array
			| Uint32Array
			| Float32Array,
		stride?: number,
		bytes?: number,
		matrix?: mat4,
	): IBox {
		const length = Math.floor(array.length / 3) * 3;
		const byteStride = stride && stride !== bytes ? +stride : 3;

		const min = [Infinity, Infinity, Infinity];
		const max = [-Infinity, -Infinity, -Infinity];

		let x, y, z;
		const point = vec4.create();
		for (let i = 0; i < length; i += byteStride) {
			if (matrix) {
				vec4.transformMat4(
					point,
					[array[i], array[i + 1], array[i + 2], 1],
					matrix,
				);
				x = point[0] / point[3];
				y = point[1] / point[3];
				z = point[2] / point[3];
			} else {
				x = array[i];
				y = array[i + 1];
				z = array[i + 2];
			}

			min[0] = Math.min(min[0], x);
			min[1] = Math.min(min[1], y);
			min[2] = Math.min(min[2], z);

			max[0] = Math.max(max[0], x);
			max[1] = Math.max(max[1], y);
			max[2] = Math.max(max[2], z);
		}

		this.min = vec3.fromValues(min[0], min[1], min[2]);
		this.max = vec3.fromValues(max[0], max[1], max[2]);

		return this;
	}

	public union(box: IBox): IBox {
		const min = this._min,
			max = this._max,
			otherMin = box.min,
			otherMax = box.max;
		if (otherMin[0] < min[0]) min[0] = otherMin[0];
		if (otherMin[1] < min[1]) min[1] = otherMin[1];
		if (otherMin[2] < min[2]) min[2] = otherMin[2];

		if (otherMax[0] > max[0]) max[0] = otherMax[0];
		if (otherMax[1] > max[1]) max[1] = otherMax[1];
		if (otherMax[2] > max[2]) max[2] = otherMax[2];
		return this;
	}

	public isEmpty(): boolean {
		const min = this._min,
			max = this._max;
		return (
			min[0] === Infinity &&
			min[1] === Infinity &&
			min[2] === Infinity &&
			max[0] === -Infinity &&
			max[1] === -Infinity &&
			max[2] === -Infinity
		);
	}

	public reset(): void {
		// Plain stores: a reset runs for every node of every scene update.
		const center = this._boundingSphere.center;
		center[0] = center[1] = center[2] = 0;
		this._boundingSphere.radius = 0;

		const state = this._boundingSphereState;
		state.min[0] = state.min[1] = state.min[2] = 0;
		state.max[0] = state.max[1] = state.max[2] = 0;

		const min = this._min,
			max = this._max;
		min[0] = min[1] = min[2] = Infinity;
		max[0] = max[1] = max[2] = -Infinity;
	}

	// #endregion Public Methods (5)
}
