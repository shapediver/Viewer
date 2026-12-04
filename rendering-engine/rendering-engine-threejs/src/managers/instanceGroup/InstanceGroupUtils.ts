import {type Color} from "@shapediver/viewer.shared.types";
import * as THREE from "three";

/** Scratch matrices of `composeInstanceMatrix`. */
const COMPOSE_MATRIX = new THREE.Matrix4();

/**
 * The slot matrix of an occurrence: its world matrix, composed with the
 * baked-transform offset when there is one (`world * offset`).
 */
export function composeInstanceMatrix(
	world: ArrayLike<number>,
	offset?: THREE.Matrix4,
): Float32Array {
	if (!offset) return new Float32Array(world);
	return new Float32Array(
		COMPOSE_MATRIX.fromArray(world).multiply(offset).elements,
	);
}

/**
 * `out = local * matrix`: the box through the matrix, as
 * `Box3.copy(local).applyMatrix4(matrix)` gives it (same operations, the
 * eight corners), without the call per corner.
 */
export function transformBox(
	out: THREE.Box3,
	local: THREE.Box3,
	matrix: ArrayLike<number>,
): THREE.Box3 {
	const lmin = local.min;
	const lmax = local.max;
	if (lmax.x < lmin.x || lmax.y < lmin.y || lmax.z < lmin.z) {
		// an empty box stays empty
		out.min.x = lmin.x;
		out.min.y = lmin.y;
		out.min.z = lmin.z;
		out.max.x = lmax.x;
		out.max.y = lmax.y;
		out.max.z = lmax.z;
		return out;
	}
	let minX = Infinity,
		minY = Infinity,
		minZ = Infinity,
		maxX = -Infinity,
		maxY = -Infinity,
		maxZ = -Infinity;
	for (let i = 0; i < 8; i++) {
		const x = i & 1 ? lmax.x : lmin.x;
		const y = i & 2 ? lmax.y : lmin.y;
		const z = i & 4 ? lmax.z : lmin.z;
		const w =
			1 / (matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15]);
		const px =
			(matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) * w;
		const py =
			(matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) * w;
		const pz =
			(matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14]) * w;
		if (px < minX) minX = px;
		if (py < minY) minY = py;
		if (pz < minZ) minZ = pz;
		if (px > maxX) maxX = px;
		if (py > maxY) maxY = py;
		if (pz > maxZ) maxZ = pz;
	}
	out.min.x = minX;
	out.min.y = minY;
	out.min.z = minZ;
	out.max.x = maxX;
	out.max.y = maxY;
	out.max.z = maxZ;
	return out;
}

/** Whether two 16-value matrices hold the same values. */
export function sameMatrix(
	a: ArrayLike<number>,
	b: ArrayLike<number>,
): boolean {
	for (let i = 0; i < 16; i++) if (a[i] !== b[i]) return false;
	return true;
}

/**
 * The key of a colour value: arrays (also typed arrays) by their values,
 * strings and numbers as they are, undefined for any other value. The type
 * is part of the key, as the string "255" and the number 255 are different
 * colours.
 */
export function colorKey(color: Color): string | undefined {
	if (typeof color === "number") return "n:" + color;
	if (typeof color === "string") return "s:" + color;
	// The conversion also takes colour objects (a THREE.Color, {r, g, b}):
	// those have no key and are converted every time.
	if (Array.isArray(color) || ArrayBuffer.isView(color))
		return "a:" + Array.prototype.join.call(color, ",");
	return undefined;
}

/**
 * The instance colours of occurrences, converted once per distinct colour
 * value (the conversion goes through a colour string).
 */
export class InstanceColorCache {
	private readonly _values = new Map<string, [number, number, number]>();

	/**
	 * @param _convert makes the colour (it also registers it for the colour
	 *  adjustment, so it is called on a miss only)
	 * @param _maxEntries the cache is cleared when it grows past this
	 */
	constructor(
		private readonly _convert: (color: Color) => {
			r: number;
			g: number;
			b: number;
		},
		private readonly _maxEntries = 256,
	) {}

	/**
	 * The `[r, g, b]` of the colour, a new array. `adjustment` is the colour
	 * adjustment setting that the conversion depends on.
	 */
	public get(color: Color, adjustment: boolean): [number, number, number] {
		const valueKey = colorKey(color);
		if (valueKey === undefined) {
			const c = this._convert(color);
			return [c.r, c.g, c.b];
		}
		const key = (adjustment ? "1" : "0") + valueKey;
		const cached = this._values.get(key);
		if (cached) return [cached[0], cached[1], cached[2]];
		const converted = this._convert(color);
		const rgb: [number, number, number] = [
			converted.r,
			converted.g,
			converted.b,
		];
		if (this._values.size >= this._maxEntries) this._values.clear();
		this._values.set(key, rgb);
		return [rgb[0], rgb[1], rgb[2]];
	}

	public clear(): void {
		this._values.clear();
	}
}
