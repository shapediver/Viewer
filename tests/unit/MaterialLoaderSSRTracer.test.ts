import {expect, test} from "@playwright/test";
import * as THREE from "three";
import {MaterialLoader} from "../../rendering-engine/rendering-engine-threejs/src/loaders/MaterialLoader";

const DEFINE = "SDV_SCREEN_SSR_TRACER_SCREEN";

/** A loader with one cached material, as `load` would leave it. */
function setup() {
	const loader = new MaterialLoader({} as any);
	const source = new THREE.MeshPhysicalMaterial({});
	source.userData.cacheKey = "source";
	(loader as any)._materialCache["source"] = {
		material: source,
		materialData: null,
	};
	return {loader, source};
}

const definesOf = (material: THREE.Material): {[key: string]: string} =>
	(material as THREE.MeshStandardMaterial & {defines: {[k: string]: string}})
		.defines ?? {};

/** The fragment shader of a standard material after the SSR patch. */
function patchedFragmentShader(): string {
	const {loader} = setup();
	const shader = {
		uniforms: {},
		fragmentShader: THREE.ShaderLib.physical.fragmentShader,
	};
	(loader as any).patchScreenSpaceReflections(shader);
	return shader.fragmentShader;
}

test("the view tracer defines nothing new", () => {
	const {loader, source} = setup();
	loader.setScreenSpaceReflections(true);
	expect(definesOf(source)).toHaveProperty("SDV_SCREEN_SSR");
	expect(definesOf(source)).not.toHaveProperty(DEFINE);
	loader.setScreenSpaceReflections(true, true, false, false);
	expect(definesOf(source)).not.toHaveProperty(DEFINE);
});

test("the screen tracer sets its define and can be switched back", () => {
	const {loader, source} = setup();
	loader.setScreenSpaceReflections(true, true, false, true);
	expect(definesOf(source)).toHaveProperty(DEFINE);
	const version = source.version;
	loader.setScreenSpaceReflections(true, true, false, false);
	expect(definesOf(source)).not.toHaveProperty(DEFINE);
	// a new program is requested
	expect(source.version).toBeGreaterThan(version);
});

test("without the reflections the define is removed", () => {
	const {loader, source} = setup();
	loader.setScreenSpaceReflections(true, false, true, true);
	expect(definesOf(source)).toHaveProperty(DEFINE);
	loader.setScreenSpaceReflections(false, false, true, true);
	expect(definesOf(source)).not.toHaveProperty(DEFINE);
	expect(definesOf(source)).not.toHaveProperty("SDV_SCREEN_SSR");
});

test("the shader holds both tracers, the screen one only behind its define", () => {
	const fragmentShader = patchedFragmentShader();
	// the define chooses the start offset of the ray and the tracer,
	// nothing else
	expect(fragmentShader.split(DEFINE).length - 1).toBe(2);
	const offset = fragmentShader.indexOf(`#ifdef ${DEFINE}`);
	expect(
		fragmentShader.slice(offset, fragmentShader.indexOf("#endif", offset)),
	).toContain(
		"#else\n#define SDV_SSR_ORIGIN_OFFSET ( 0.1 * sdvSSRParams.w )",
	);
	const start = fragmentShader.lastIndexOf(`#ifdef ${DEFINE}`);
	const otherwise = fragmentShader.indexOf("#else", start);
	const end = fragmentShader.indexOf("#endif", otherwise);
	expect(start).toBeGreaterThan(offset);
	expect(otherwise).toBeGreaterThan(start);
	expect(end).toBeGreaterThan(otherwise);

	const screen = fragmentShader.slice(start, otherwise);
	const view = fragmentShader.slice(otherwise, end);
	const signature =
		"vec4 sdvSSRTrace( const in vec3 origin, const in vec3 direction ) {";
	expect(screen.split(signature).length - 1).toBe(1);
	expect(view.split(signature).length - 1).toBe(1);
	// the screen tracer walks the screen, the view tracer walks the ray
	expect(screen).toContain("vec2 uv = uv0 + uvStep * s;");
	expect(screen).not.toContain("sdvSSRProbe(");
	expect(view).toContain("float stepLength = sdvSSRParams.z / sdvSSRSteps;");
	expect(view).toContain("sdvSSRProbe( origin + direction * t )");
	expect(view).not.toContain("uvStep");
});
