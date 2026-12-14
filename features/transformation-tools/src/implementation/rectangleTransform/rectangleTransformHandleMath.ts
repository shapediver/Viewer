/**
 * The scale of the grab area of the handles of a rectangle transform, a value
 * in [0, 1] (1 is the regular grab area, 0 the drawn dot only).
 *
 * At `shrinkBelow` and above the scale is 1, at half of it and below 0, in
 * between it is linear.
 *
 * @param shorterSideCssPx the shorter side of the rectangle on screen (CSS px)
 * @param shrinkBelow the size below which the grab area shrinks (CSS px), 0
 * (or less) turns the shrinking off
 */
export const computeGrabScale = (
	shorterSideCssPx: number,
	shrinkBelow: number,
): number => {
	if (!(shrinkBelow > 0)) return 1;
	const half = shrinkBelow / 2;
	const scale = (shorterSideCssPx - half) / half;
	if (Number.isNaN(scale)) return 1;
	return Math.min(1, Math.max(0, scale));
};

/**
 * The length of the shorter side of a quadrilateral, given by its four
 * corners in order (the side lengths are used, not the axis-aligned bounds,
 * so a rotated rectangle is measured correctly).
 *
 * @param corners the four corners in order, each [x, y]
 */
export const shorterSideOfQuad = (corners: ArrayLike<number>[]): number => {
	let shortest = Infinity;
	for (let i = 0; i < 4; i++) {
		const a = corners[i];
		const b = corners[(i + 1) % 4];
		shortest = Math.min(shortest, Math.hypot(b[0] - a[0], b[1] - a[1]));
	}
	return shortest;
};

/**
 * The most the minimum offset of the rotation handle may be at a grazing
 * angle, in heights of the rectangle.
 */
export const MAX_MINIMUM_OFFSET_HEIGHTS = 4;

/**
 * At or below this foreshortening (the size of a step along the height on
 * screen relative to a step of the same world length sideways) the plane is
 * seen at a grazing angle: the cap applies fully.
 */
export const GRAZING_FORESHORTENING = 0.25;

/**
 * At or above this foreshortening the cap does not apply.
 */
export const NO_CAP_FORESHORTENING = 0.5;

/**
 * The size of a CSS px at the top edge of a rectangle.
 */
export type HandleScale = {
	/** The local units of one CSS px along the height. */
	localPerCssPx: number;
	/**
	 * The size of a step along the height on screen relative to a step of the
	 * same length sideways (1: seen from the front, towards 0: grazing).
	 */
	foreshortening: number;
};

/**
 * The offset of the rotation handle above the top edge of the rectangle in
 * local units: the larger one of the relative offset and the minimum offset
 * on screen.
 *
 * @param height the height of the rectangle (local units)
 * @param handleDistance the relative offset (fraction of the height)
 * @param minHandleDistanceCssPx the minimum offset on screen (CSS px), 0 (or
 * less) keeps the relative offset
 * @param localPerCssPx the measured local units of one CSS px at the
 * rectangle
 * @param foreshortening the foreshortening of the height, see
 * {@link HandleScale}
 *
 * At a grazing angle the minimum offset is capped at
 * {@link MAX_MINIMUM_OFFSET_HEIGHTS} heights, the size of a pixel is hardly
 * measurable there. The cap does not apply at or above
 * {@link NO_CAP_FORESHORTENING}, applies fully at or below
 * {@link GRAZING_FORESHORTENING}, and fades in linearly in between (so the
 * handle does not jump).
 */
export const computeRotationHandleOffset = (
	height: number,
	handleDistance: number,
	minHandleDistanceCssPx: number,
	localPerCssPx: number,
	foreshortening: number = 1,
): number => {
	const relative = height * handleDistance;
	if (!(minHandleDistanceCssPx > 0)) return relative;
	let minimum = minHandleDistanceCssPx * localPerCssPx;
	if (foreshortening < NO_CAP_FORESHORTENING) {
		const capped = Math.min(minimum, MAX_MINIMUM_OFFSET_HEIGHTS * height);
		const t = Math.min(
			1,
			(NO_CAP_FORESHORTENING - foreshortening) /
				(NO_CAP_FORESHORTENING - GRAZING_FORESHORTENING),
		);
		minimum += (capped - minimum) * t;
	}
	return Number.isFinite(minimum) ? Math.max(relative, minimum) : relative;
};
