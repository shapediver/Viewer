import {Effect, EffectAttribute} from "postprocessing";

/**
 * The Catmull-Rom filter with five bilinear reads (instead of sixteen
 * point reads). The negative lobes of the filter are cut at 0, so a bright
 * HDR edge cannot produce a negative colour.
 *
 * SS-10762: the last pass of the post-processing while frames are rendered at
 * a fraction of the drawing buffer. It reads the smaller frame (`resolution`
 * and `texelSize` are the size of that frame) and writes every pixel of the
 * drawing buffer.
 */
const fragmentShader = /* glsl */ `
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
	vec2 position = uv * resolution;
	vec2 centerPosition = floor(position - 0.5) + 0.5;
	vec2 f = position - centerPosition;
	vec2 f2 = f * f;
	vec2 f3 = f2 * f;

	const float c = 0.5;
	vec2 w0 = -c * f3 + 2.0 * c * f2 - c * f;
	vec2 w1 = (2.0 - c) * f3 - (3.0 - c) * f2 + 1.0;
	vec2 w2 = -(2.0 - c) * f3 + (3.0 - 2.0 * c) * f2 + c * f;
	vec2 w3 = c * f3 - c * f2;

	vec2 w12 = w1 + w2;
	vec2 tc12 = texelSize * (centerPosition + w2 / w12);
	vec2 tc0 = texelSize * (centerPosition - 1.0);
	vec2 tc3 = texelSize * (centerPosition + 2.0);

	float weightSum = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
	vec4 color =
		texture2D(inputBuffer, vec2(tc12.x, tc0.y)) * (w12.x * w0.y) +
		texture2D(inputBuffer, vec2(tc0.x, tc12.y)) * (w0.x * w12.y) +
		texture2D(inputBuffer, vec2(tc12.x, tc12.y)) * (w12.x * w12.y) +
		texture2D(inputBuffer, vec2(tc3.x, tc12.y)) * (w3.x * w12.y) +
		texture2D(inputBuffer, vec2(tc12.x, tc3.y)) * (w12.x * w3.y);

	outputColor = max(color / weightSum, 0.0);
}
`;

/**
 * Enlarges the input with a bicubic (Catmull-Rom) filter.
 * A convolution effect: it reads the input at other places than its own pixel.
 */
export class BicubicUpscaleEffect extends Effect {
	constructor() {
		super("BicubicUpscaleEffect", fragmentShader, {
			attributes: EffectAttribute.CONVOLUTION,
		});
	}
}
