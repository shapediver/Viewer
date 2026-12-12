import * as THREE from "three";

/**
 * Number of GGX samples per pixel on software renderers where the GGX lobe is
 * smaller than one source texel. three.js always takes 256 (SS-10892).
 */
export const SOFTWARE_GGX_SAMPLES = 16;

/** Number of samples three.js takes per pixel (`GGX_SAMPLES`). */
const FULL_GGX_SAMPLES = 256;

/** `cubeUV_minMipLevel` of three.js: the smallest face is 2^4 texels. */
const CUBEUV_MIN_MIP_LEVEL = 4;

/** A cube face covers this many radians. */
const FACE_ANGLE = "1.5707963267948966";

/**
 * Sample count of the adaptive GGX loop for one pass. The GLSL condition of
 * `patchGgxShaderSource` is generated from the same constants.
 * @param roughness the `roughness` uniform of the pass
 * @param mipInt the `mipInt` uniform of the pass
 * @returns the number of samples per pixel
 */
export const ggxSampleCount = (roughness: number, mipInt: number): number => {
	const alpha = roughness * roughness;
	const faceSize = Math.pow(2, Math.max(mipInt, CUBEUV_MIN_MIP_LEVEL));
	return (2 * alpha * faceSize) / Number(FACE_ANGLE) < 1
		? SOFTWARE_GGX_SAMPLES
		: FULL_GGX_SAMPLES;
};

/** The internals of THREE.PMREMGenerator (r184) that this patch uses. */
interface IPMREMGGXInternals {
	_renderer: THREE.WebGLRenderer;
	_ggxMaterial: THREE.ShaderMaterial | null;
	_allocateTargets(): THREE.WebGLRenderTarget;
}

const softwareRenderers = new WeakSet<object>();
const patchedMaterials = new WeakSet<object>();
let installed = false;

/**
 * Whether a `UNMASKED_RENDERER_WEBGL` string names a software renderer.
 * @param name the renderer string
 */
export const isSoftwareRendererName = (name: string): boolean =>
	typeof name === "string" && /swiftshader/i.test(name);

/**
 * Replaces the fixed 256-sample loop of the three.js GGX prefilter shader with
 * an adaptive one: 16 samples where the lobe is smaller than one source texel,
 * else 256. The mip level is clamped to `cubeUV_minMipLevel` as in three.js's
 * `bilinearCubeUV` (faces of at least 16 texels), so the rough levels keep 256
 * samples. The lobe is about 2·alpha radians wide and one texel about
 * (π/2)/faceSize radians.
 * @param source the fragment shader of `PMREMGenerator._ggxMaterial`
 * @returns the patched source, or null when the loop was not found (three.js upgrade)
 */
export const patchGgxShaderSource = (source: string): string | null => {
	const loop =
		/for\s*\(\s*uint\s+i\s*=\s*0u\s*;\s*i\s*<\s*uint\s*\(\s*GGX_SAMPLES\s*\)\s*;\s*i\s*\+\+\s*\)\s*\{(\s*)vec2\s+Xi\s*=\s*hammersley\s*\(\s*i\s*,\s*uint\s*\(\s*GGX_SAMPLES\s*\)\s*\)\s*;/;
	if (!loop.test(source)) return null;

	return source.replace(
		loop,
		(_match, space: string) =>
			`float alpha_ = roughness * roughness; float faceSize = exp2(max(mipInt, ${CUBEUV_MIN_MIP_LEVEL}.0));` +
			` uint N_ = (2.0 * alpha_ * faceSize / ${FACE_ANGLE} < 1.0) ? ${SOFTWARE_GGX_SAMPLES}u : uint(GGX_SAMPLES);` +
			` for(uint i = 0u; i < N_; i++) {${space}vec2 Xi = hammersley(i, N_);`,
	);
};

/**
 * Patches the GGX material of every PMREM generator of this renderer when it
 * allocates its targets. Wrapping `PMREMGenerator._allocateTargets`, which
 * creates `_ggxMaterial`, gives three.js's own generator (six-image maps) and
 * the viewer's (.hdr) the same source, so maps of the same cube size share one
 * program. If three.js renames these internals or the sample loop, the shader
 * stays at 256 samples.
 * @param renderer the software renderer
 */
export const registerSoftwareRenderer = (
	renderer: THREE.WebGLRenderer,
): void => {
	softwareRenderers.add(renderer);
	if (installed) return;
	installed = true;

	const proto = THREE.PMREMGenerator
		.prototype as unknown as IPMREMGGXInternals;
	const original = proto._allocateTargets;
	if (typeof original !== "function") return;
	proto._allocateTargets = function (this: IPMREMGGXInternals) {
		const result = original.call(this);
		const material = this._ggxMaterial;
		if (
			material &&
			softwareRenderers.has(this._renderer) &&
			!patchedMaterials.has(material)
		) {
			patchedMaterials.add(material);
			const patched = patchGgxShaderSource(material.fragmentShader);
			if (patched !== null) material.fragmentShader = patched;
		}
		return result;
	};
};
