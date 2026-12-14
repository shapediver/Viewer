/**
 * The threshold of the screen-space hit test of a point (canvas px, a point is
 * hit within half of it).
 *
 * Today's (regular) threshold is `size * distanceMultiplicationFactor`, doubled
 * on mobile. With a grab scale below 1 it shrinks linearly towards the size of
 * the drawn point: `drawn + (today - drawn) * scale`. The drawn size never
 * exceeds the regular threshold, so the grab area never grows.
 *
 * @param size the size of the points (settings, size_0)
 * @param distanceMultiplicationFactor the multiplication factor of the settings
 * @param isMobile whether the regular threshold is doubled
 * @param grabScale the grab scale in [0, 1], undefined or 1 is the regular
 * threshold
 * @param drawnSize the size of the points as drawn in canvas px (default:
 * `size`)
 */
export const computePointGrabThreshold = (
	size: number,
	distanceMultiplicationFactor: number,
	isMobile: boolean,
	grabScale?: number,
	drawnSize?: number,
): number => {
	let threshold = size * distanceMultiplicationFactor;
	if (isMobile) threshold *= 2;
	if (grabScale === undefined || !(grabScale < 1)) return threshold;
	const drawn = Math.min(drawnSize ?? size, threshold);
	return drawn + (threshold - drawn) * Math.max(0, grabScale);
};
