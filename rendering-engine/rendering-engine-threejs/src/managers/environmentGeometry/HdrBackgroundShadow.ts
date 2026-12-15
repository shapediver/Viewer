import {TONE_MAPPING} from "@shapediver/viewer.shared.types";
import * as THREE from "three";
import {
	inverseToneMapping,
	toneMapping,
} from "../postprocessing/effects/tone-mapping/inverseToneMapping";

type Vec3 = [number, number, number];

/** The background of accumulationMode "hdr", see `RenderingManager.backgroundInHdr`. */
export type HdrBackground = {
	/** as stored in the HDR buffer: linear, premultiplied with the clear alpha */
	stored: Vec3;
	/** what the tone mapping multiplies the tone-mapped background by */
	scale: Vec3;
};

/** The number of alpha values in the lookup texture. */
const STEPS = 64;

/**
 * Lets a transparent shadow plane (contact shadow, ground plane shadow) darken
 * a tone-mapped background as much as an untouched one.
 *
 * With accumulationMode "hdr" the background is stored as the HDR colour that
 * the tone mapping turns back into the clear colour (see
 * `RenderingManager.backgroundInHdr`). A plane blended over it with alpha `a`
 * mixes in HDR, and the tone mapping squeezes the result: near the shoulder of
 * the curve (a white background is stored as 1.0) a shadow keeps only a
 * fraction of its darkening. Without the HDR background the plane is mixed
 * with the clear colour itself, after the tone mapping.
 *
 * While active, the plane therefore multiplies the background by the factor
 * per channel that gives the same picture after the tone mapping: the HDR
 * colour `H` with `scale * T(H) = shadowColor * a + scale * T(background) *
 * (1 - a)`, divided by the background (`scale` lifts a capped background
 * onto the clear colour, see `HdrBackground`). A lookup texture holds `1 - factor` per alpha, the plane
 * writes it as its colour, and the blending `dst * (1 - src)` applies it.
 * The plane is drawn before the model, so what lies under it is the
 * background. A shadow colour lighter than the background is capped at the
 * background (the factor stops at 1).
 */
export class HdrBackgroundShadow {
	// #region Properties (4)

	private readonly _active = {value: 0};
	private readonly _texture: THREE.DataTexture;

	private _key?: string;

	// #endregion Properties (4)

	// #region Constructors (1)

	constructor(private readonly _material: THREE.Material) {
		const data = new Uint8Array(STEPS * 4);
		this._texture = new THREE.DataTexture(
			data,
			STEPS,
			1,
			THREE.RGBAFormat,
			THREE.UnsignedByteType,
		);
		this._texture.minFilter = THREE.LinearFilter;
		this._texture.magFilter = THREE.LinearFilter;
		this._texture.generateMipmaps = false;
		this._texture.needsUpdate = true;

		const before = _material.onBeforeCompile;
		const keyBefore = _material.customProgramCacheKey;
		_material.onBeforeCompile = (shader, renderer) => {
			before.call(_material, shader, renderer);
			shader.uniforms.hdrBackgroundShadow = this._active;
			shader.uniforms.hdrBackgroundShadowMap = {value: this._texture};
			shader.fragmentShader = shader.fragmentShader
				.replace(
					"void main() {",
					`uniform float hdrBackgroundShadow;
uniform sampler2D hdrBackgroundShadowMap;
void main() {`,
				)
				.replace(
					"#include <premultiplied_alpha_fragment>",
					`#include <premultiplied_alpha_fragment>
	if (hdrBackgroundShadow > 0.5) {
		float shadowAlpha = clamp(gl_FragColor.a, 0.0, 1.0);
		float shadowU = (shadowAlpha * ${STEPS - 1}.0 + 0.5) / ${STEPS}.0;
		gl_FragColor = vec4(texture2D(hdrBackgroundShadowMap, vec2(shadowU, 0.5)).rgb, shadowAlpha);
	}`,
				);
		};
		_material.customProgramCacheKey = () =>
			`${keyBefore.call(_material)}|hdrBackgroundShadow`;
		_material.needsUpdate = true;
	}

	// #endregion Constructors (1)

	// #region Public Methods (1)

	/**
	 * Sets the plane up for the next frame.
	 *
	 * @param background The background of the HDR buffer, or undefined when
	 * the tone mapping leaves the background untouched: the plane is then
	 * blended as usual.
	 * @param shadowColor The colour of the shadow (linear sRGB), black for the
	 * contact shadow.
	 */
	public update(
		background: HdrBackground | undefined,
		shadowColor: Vec3,
		mode: TONE_MAPPING,
		exposure: number,
	): void {
		const material = this._material;
		// A black (or transparent, clearAlpha 0) background has nothing to
		// darken, and a factor cannot add the shadow colour: blend as usual.
		if (!background || background.stored.every((v) => v <= 1e-6)) {
			this._active.value = 0;
			material.blending = THREE.NormalBlending;
			return;
		}
		this._active.value = 1;
		material.blending = THREE.CustomBlending;
		material.blendEquation = THREE.AddEquation;
		material.blendSrc = THREE.ZeroFactor;
		material.blendDst = THREE.OneMinusSrcColorFactor;
		material.blendEquationAlpha = THREE.AddEquation;
		material.blendSrcAlpha = THREE.OneFactor;
		material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;

		const key = `${background.stored},${background.scale},${shadowColor},${mode},${exposure}`;
		if (key === this._key) return;
		this._key = key;
		const data = this._texture.image.data as Uint8Array;
		data.set(darkeningTable(background, shadowColor, mode, exposure));
		this._texture.needsUpdate = true;
	}

	// #endregion Public Methods (2)
}

/**
 * Per alpha step, `1 - H / background` (RGBA, 0-255) for the HDR colour `H`
 * described in {@link HdrBackgroundShadow}.
 */
const darkeningTable = (
	{stored: background, scale}: HdrBackground,
	shadowColor: Vec3,
	mode: TONE_MAPPING,
	exposure: number,
): Uint8Array => {
	const data = new Uint8Array(STEPS * 4);
	const shown = toneMapping(background, mode, exposure);
	for (let i = 0; i < STEPS; i++) {
		const a = i / (STEPS - 1);
		const target = shown.map(
			(v, k) => (shadowColor[k] * a) / scale[k] + v * (1 - a),
		);
		const hdr = inverseToneMapping(target as Vec3, mode, exposure);
		for (let k = 0; k < 3; k++) {
			// a black channel stays black: blend as usual
			const factor =
				background[k] > 1e-6 ? hdr[k] / background[k] : 1 - a;
			const darkening = Math.min(1, Math.max(0, 1 - factor));
			data[i * 4 + k] = Math.round(darkening * 255);
		}
		data[i * 4 + 3] = 255;
	}
	return data;
};
