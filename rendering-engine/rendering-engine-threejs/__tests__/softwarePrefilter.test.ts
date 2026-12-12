import * as THREE from "three";
import {
	ggxSampleCount,
	isSoftwareRendererName,
	patchGgxShaderSource,
	registerSoftwareRenderer,
	SOFTWARE_GGX_SAMPLES,
} from "../src/loaders/SoftwarePrefilter";

interface IGenerator {
	_lodMax: number;
	_lodMeshes: unknown[];
	_ggxMaterial: THREE.ShaderMaterial | null;
	_setSize(cubeSize: number): void;
	_allocateTargets(): THREE.WebGLRenderTarget;
}

const allocate = (renderer: THREE.WebGLRenderer) => {
	const gen = new THREE.PMREMGenerator(renderer) as unknown as IGenerator;
	gen._setSize(512);
	const target = gen._allocateTargets();
	const shader = gen._ggxMaterial!.fragmentShader;
	target.dispose();
	return shader;
};

/** The adaptive loop, spelled out from literals so a GLSL-only edit fails. */
const expectAdaptive = (patched: string) => {
	expect(SOFTWARE_GGX_SAMPLES).toBe(16);
	expect(patched).toContain("i < N_");
	expect(patched).not.toContain("i < uint(GGX_SAMPLES)");
	expect(patched).toContain("exp2(max(mipInt, 4.0))");
	expect(patched).toContain(
		"uint N_ = (2.0 * alpha_ * faceSize / 1.5707963267948966 < 1.0) ? 16u : uint(GGX_SAMPLES);",
	);
};

describe("SoftwarePrefilter", () => {
	test("detects SwiftShader renderer names", () => {
		expect(
			isSoftwareRendererName(
				"ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
			),
		).toBe(true);
		expect(isSoftwareRendererName("Google SwiftShader")).toBe(true);
		expect(isSoftwareRendererName("ANGLE (NVIDIA, GeForce RTX 3080)")).toBe(
			false,
		);
	});

	test("patch finds the anchor in the real three.js shader", () => {
		const original = allocate({} as THREE.WebGLRenderer);
		expect(original).toContain("i < uint(GGX_SAMPLES)");
		const patched = patchGgxShaderSource(original);
		expect(patched).not.toBeNull();
		expectAdaptive(patched!);
	});

	test.each([
		[1024, 10, [16, 16, 256, 256, 256, 256, 16, 256, 256, 256, 256, 256]],
		[512, 9, [16, 16, 16, 16, 16, 16, 256, 256, 256, 256, 256]],
	])(
		"sample count per level for cube size %i",
		(cubeSize, lodMax, expected) => {
			const gen = new THREE.PMREMGenerator(
				{} as THREE.WebGLRenderer,
			) as unknown as IGenerator;
			gen._setSize(cubeSize);
			gen._allocateTargets().dispose();
			expect(gen._lodMax).toBe(lodMax);
			const n = gen._lodMeshes.length;
			expect(n).toBe(expected.length + 1);

			const counts: number[] = [];
			for (let lodOut = 1; lodOut < n; lodOut++) {
				const lodIn = lodOut - 1;
				// mirrors PMREMGenerator._applyGGXFilter (three.js r184)
				const target = lodOut / (n - 1);
				const source = lodIn / (n - 1);
				const incremental = Math.sqrt(
					target * target - source * source,
				);
				const roughness = incremental * (target * 1.25);
				counts.push(ggxSampleCount(roughness, gen._lodMax - lodIn));
			}
			expect(counts).toEqual(expected);
			expect(counts.slice(-5)).toEqual([256, 256, 256, 256, 256]);
		},
	);

	test("patch returns null without the anchor", () => {
		expect(patchGgxShaderSource("void main() {}")).toBeNull();
	});

	test("registered renderers get the adaptive loop, others stay unchanged", () => {
		const plain = {} as THREE.WebGLRenderer;
		const software = {} as THREE.WebGLRenderer;
		const before = allocate(plain);

		registerSoftwareRenderer(software);
		registerSoftwareRenderer(software);

		expect(allocate(plain)).toBe(before);
		const patched = allocate(software);
		expectAdaptive(patched);
	});
});
