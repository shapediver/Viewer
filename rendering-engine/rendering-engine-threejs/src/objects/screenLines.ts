import {PRIMITIVE_MODE} from "@shapediver/viewer.shared.types";
import * as THREE from "three";

/** The line primitive modes that are drawn as screen-space lines. */
export type ScreenLineMode =
	| PRIMITIVE_MODE.LINES
	| PRIMITIVE_MODE.LINE_STRIP
	| PRIMITIVE_MODE.LINE_LOOP;

/**
 * Depth bias of a perspective line: the point moves towards the camera by this
 * fraction k of its view distance, so the world offset is k * distance and the
 * bias scales with the scene instead of with distance squared.
 */
export const SCREEN_LINE_DEPTH_BIAS = 0.0005;

/** Depth bias of an orthographic line: clip z is linear, so a fraction of clip w. */
export const SCREEN_LINE_DEPTH_BIAS_ORTHO = 0.0001;

/** The geometry of a smooth line batch holds `lineCorner`; a source line geometry does not. */
export function isScreenLineGeometry(geometry: THREE.BufferGeometry): boolean {
	return geometry.hasAttribute("lineCorner");
}

function elementCount(geometry: THREE.BufferGeometry): number {
	const index = geometry.getIndex();
	if (index) return index.count;
	const position = geometry.getAttribute("position");
	return position ? position.count : 0;
}

function segmentCount(n: number, mode: ScreenLineMode): number {
	if (mode === PRIMITIVE_MODE.LINES) return Math.floor(n / 2);
	if (mode === PRIMITIVE_MODE.LINE_LOOP && n > 2) return n;
	return Math.max(n - 1, 0);
}

/** The vertices and indices a line geometry takes in a smooth line batch. */
export function screenLineCounts(
	geometry: THREE.BufferGeometry,
	mode: ScreenLineMode,
): {vertices: number; indices: number} {
	const segments = segmentCount(elementCount(geometry), mode);
	return {vertices: 4 * segments, indices: 6 * segments};
}

/**
 * One quad per line segment (SS-10875). Vertex order per segment: 0 = (start,
 * side -1), 1 = (start, +1), 2 = (end, -1), 3 = (end, +1); index
 * `[0, 2, 1, 1, 2, 3]`. So index entries 6s and 6s + 1 are the start and the
 * end vertex of segment s.
 *
 * `position` is the vertex's own endpoint, `lineOther` the other endpoint and
 * `lineCorner` is (0 at the start / 1 at the end, side). Every other
 * attribute is copied from the vertex's own endpoint.
 */
export function toScreenLines(
	source: THREE.BufferGeometry,
	mode: ScreenLineMode,
): THREE.BufferGeometry {
	const sourceIndex = source.getIndex();
	const position = source.getAttribute("position");
	const n = elementCount(source);
	const segments = segmentCount(n, mode);
	const vertices = 4 * segments;

	// The source vertex of the start and the end of every segment.
	const starts = new Uint32Array(segments);
	const ends = new Uint32Array(segments);
	const resolve = sourceIndex
		? (i: number) => sourceIndex.array[i] as number
		: (i: number) => i;
	for (let s = 0; s < segments; s++) {
		const a = mode === PRIMITIVE_MODE.LINES ? 2 * s : s;
		const b =
			mode === PRIMITIVE_MODE.LINES ? 2 * s + 1 : s + 1 < n ? s + 1 : 0;
		starts[s] = resolve(a);
		ends[s] = resolve(b);
	}

	const result = new THREE.BufferGeometry();
	for (const name in source.attributes) {
		const attribute = source.getAttribute(name);
		const itemSize = attribute.itemSize;
		const ArrayType = attribute.array.constructor as new (
			length: number,
		) => THREE.TypedArray;
		const copy = new THREE.BufferAttribute(
			new ArrayType(vertices * itemSize),
			itemSize,
			attribute.normalized,
		);
		const array = copy.array;
		const interleaved = (attribute as THREE.InterleavedBufferAttribute)
			.isInterleavedBufferAttribute;
		for (let s = 0; s < segments; s++) {
			for (let k = 0; k < 4; k++) {
				const from = k < 2 ? starts[s] : ends[s];
				const v = 4 * s + k;
				if (interleaved)
					for (let c = 0; c < itemSize; c++)
						copy.setComponent(
							v,
							c,
							attribute.getComponent(from, c),
						);
				else
					for (let c = 0; c < itemSize; c++)
						array[v * itemSize + c] =
							attribute.array[from * itemSize + c];
			}
		}
		result.setAttribute(name, copy);
	}

	// Same array type and normalization as the copied `position`.
	const ownPosition = result.getAttribute("position");
	const other = new (ownPosition.array.constructor as new (
		length: number,
	) => THREE.TypedArray)(vertices * 3);
	const corner = new Float32Array(vertices * 2);
	const indices = new Uint32Array(segments * 6);
	// The copied `position` has the source format (quantized stays
	// quantized): read the other endpoint from its raw array instead of
	// calling getX/getY/getZ per vertex.
	const own = ownPosition.array;
	for (let s = 0; s < segments; s++) {
		for (let k = 0; k < 4; k++) {
			const from = 3 * (4 * s + (k < 2 ? 2 : 0));
			const v = 4 * s + k;
			other[3 * v] = own[from];
			other[3 * v + 1] = own[from + 1];
			other[3 * v + 2] = own[from + 2];
			corner[2 * v] = k < 2 ? 0 : 1;
			corner[2 * v + 1] = k % 2 === 0 ? -1 : 1;
		}
		const base = 4 * s;
		const i = 6 * s;
		indices[i] = base;
		indices[i + 1] = base + 2;
		indices[i + 2] = base + 1;
		indices[i + 3] = base + 1;
		indices[i + 4] = base + 2;
		indices[i + 5] = base + 3;
	}
	result.setAttribute(
		"lineOther",
		new THREE.BufferAttribute(other, 3, ownPosition.normalized),
	);
	result.setAttribute("lineCorner", new THREE.BufferAttribute(corner, 2));
	result.setIndex(new THREE.BufferAttribute(indices, 1));

	// The bounds of the quads are the bounds of the source positions.
	result.boundingBox = source.boundingBox
		? source.boundingBox.clone()
		: new THREE.Box3().setFromBufferAttribute(
				position as THREE.BufferAttribute,
			);
	result.boundingSphere = source.boundingSphere
		? source.boundingSphere.clone()
		: result.boundingBox.getBoundingSphere(new THREE.Sphere());
	return result;
}

/** The uniforms a smooth line batch shares with its shader (target pixels). */
export interface ScreenLineUniforms {
	sdLineResolution: {value: THREE.Vector2};
	sdLineWidth: {value: number};
	/**
	 * 1 for a batch whose source material is opaque: its alpha is forced to 1
	 * as three.js does with the `OPAQUE` define (which custom blending drops),
	 * so vertex alpha and `opacity` do not leak into the blend.
	 */
	sdLineOpaque: {value: number};
}

export function createScreenLineUniforms(): ScreenLineUniforms {
	return {
		sdLineResolution: {value: new THREE.Vector2(1, 1)},
		sdLineWidth: {value: 1},
		sdLineOpaque: {value: 0},
	};
}

/**
 * The state a smooth line batch needs: alpha blended through custom blending
 * but not `transparent`, so three.js draws it in the opaque list (not sorted
 * with glass, and in the transmission pass), no depth write (the depth
 * pre-pass of the batch writes the core of the line), both sides (the
 * quad's winding follows the segment direction) and one pass. With
 * `transparent` false and a blending other than normal the shader keeps its
 * alpha. `depthTest` stays as it is. Call it again after a copy onto the
 * batch material.
 */
export function applyScreenLineMaterialState(material: THREE.Material): void {
	material.transparent = false;
	material.blending = THREE.CustomBlending;
	material.blendEquation = THREE.AddEquation;
	material.blendSrc = THREE.SrcAlphaFactor;
	material.blendDst = THREE.OneMinusSrcAlphaFactor;
	material.blendSrcAlpha = THREE.OneFactor;
	material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
	material.depthWrite = false;
	// Passes on the depth the pre-pass wrote (same vertex shader, same depth).
	material.depthFunc = THREE.LessEqualDepth;
	material.side = THREE.DoubleSide;
	material.forceSinglePass = true;
}

// gl_Position is invariant: the depth pre-pass and the colour pass are two
// programs and must produce the same depth bit for bit.
const VERTEX_PARS = /* glsl */ `
invariant gl_Position;
uniform vec2 sdLineResolution;
uniform float sdLineWidth;
attribute vec3 lineOther;
attribute vec2 lineCorner;
varying float vSdAcross;
varying float vSdW;
`;

// Runs after `project_vertex`: `gl_Position` is the clip position of the
// vertex's own endpoint. The other endpoint goes through the same transform.
const VERTEX_MAIN = /* glsl */ `
{
	vec4 sdOwn = gl_Position;
	vec4 sdOtherMv = vec4( lineOther, 1.0 );
	#ifdef USE_BATCHING
		sdOtherMv = batchingMatrix * sdOtherMv;
	#endif
	#ifdef USE_INSTANCING
		sdOtherMv = instanceMatrix * sdOtherMv;
	#endif
	sdOtherMv = modelViewMatrix * sdOtherMv;
	vec4 sdOther = projectionMatrix * sdOtherMv;
	bool sdAtEnd = lineCorner.x > 0.5;
	vec4 sdA = sdAtEnd ? sdOther : sdOwn;
	vec4 sdB = sdAtEnd ? sdOwn : sdOther;
	vec4 sdMvA = sdAtEnd ? sdOtherMv : mvPosition;
	vec4 sdMvB = sdAtEnd ? mvPosition : sdOtherMv;
	float sdDa = sdA.z + sdA.w;
	float sdDb = sdB.z + sdB.w;
	vSdAcross = 0.0;
	vSdW = 1.0;
	if ( sdDa < 0.0 && sdDb < 0.0 ) {
		gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
	} else {
		if ( sdDa < 0.0 ) {
			float sdT = sdDa / ( sdDa - sdDb );
			sdA = mix( sdA, sdB, sdT );
			sdMvA = mix( sdMvA, sdMvB, sdT );
		} else if ( sdDb < 0.0 ) {
			float sdT = sdDb / ( sdDb - sdDa );
			sdB = mix( sdB, sdA, sdT );
			sdMvB = mix( sdMvB, sdMvA, sdT );
		}
		// The clipping planes see the clipped view position the quad uses.
		mvPosition = sdAtEnd ? sdMvB : sdMvA;
		vec2 sdSa = ( sdA.xy / sdA.w * 0.5 + 0.5 ) * sdLineResolution;
		vec2 sdSb = ( sdB.xy / sdB.w * 0.5 + 0.5 ) * sdLineResolution;
		vec2 sdD = sdSb - sdSa;
		float sdLen = length( sdD );
		vec2 sdDir = sdLen > 1e-5 ? sdD / sdLen : vec2( 1.0, 0.0 );
		vec2 sdNrm = vec2( -sdDir.y, sdDir.x );
		float sdHalf = max( sdLineWidth, 1.0 ) * 0.5 + 1.0;
		vec4 sdC = sdAtEnd ? sdB : sdA;
		vec2 sdS = ( sdAtEnd ? sdSb : sdSa ) + sdNrm * lineCorner.y * sdHalf + sdDir * ( lineCorner.x * 2.0 - 1.0 ) * 0.5;
		sdC.xy = ( sdS / sdLineResolution * 2.0 - 1.0 ) * sdC.w;
		// Towards the camera by a fraction k of the view distance: clip z of a
		// perspective point at distance d * ( 1 - k ) differs by a constant.
		if ( projectionMatrix[ 2 ][ 3 ] == 0.0 ) sdC.z -= ${SCREEN_LINE_DEPTH_BIAS_ORTHO.toFixed(4)} * sdC.w;
		else sdC.z += projectionMatrix[ 3 ][ 2 ] * ${SCREEN_LINE_DEPTH_BIAS.toFixed(4)} / ( 1.0 - ${SCREEN_LINE_DEPTH_BIAS.toFixed(4)} );
		// screen-linear distance across the line: multiplied by w here, divided
		// by the interpolated w in the fragment shader
		vSdAcross = lineCorner.y * sdHalf * sdC.w;
		vSdW = sdC.w;
		gl_Position = sdC;
	}
}
`;

const FRAGMENT_PARS = /* glsl */ `
uniform float sdLineWidth;
uniform float sdLineOpaque;
varying float vSdAcross;
varying float vSdW;
`;

const COVERAGE = /* glsl */ `
	float sdAcross = abs( vSdAcross / vSdW );
	float sdCoverage = clamp( max( sdLineWidth, 1.0 ) * 0.5 + 0.5 - sdAcross, 0.0, 1.0 ) * min( sdLineWidth, 1.0 );
`;

const FRAGMENT_MAIN = /* glsl */ `
{${COVERAGE}
	if ( sdCoverage <= 0.0 ) discard;
	diffuseColor.a = mix( diffuseColor.a, 1.0, sdLineOpaque ) * sdCoverage;
}
`;

// The depth pre-pass writes only the core of the line, so the soft edge never
// writes depth and never cuts a crossing line. The pixel row nearest the line
// always has at least half the peak coverage (`min( sdLineWidth, 1.0 )`); the
// cutoff sits a little below that, so rounding never drops the whole core,
// also for lines thinner than one pixel (moving frames, small screenshots).
const FRAGMENT_MAIN_DEPTH = /* glsl */ `
{${COVERAGE}
	if ( sdCoverage < 0.45 * min( sdLineWidth, 1.0 ) ) discard;
}
`;

/** Program cache key part of the patched `basic` shader. */
export const SCREEN_LINE_PROGRAM_KEY = "sdScreenLines";

/** Program cache key part of the depth pre-pass shader. */
export const SCREEN_LINE_DEPTH_PROGRAM_KEY = "sdScreenLinesDepth";

/**
 * Patch the `basic` shader of a smooth line batch material, or of its depth
 * pre-pass material (`depthOnly`: same vertex shader, the soft edge
 * discarded).
 */
export function patchScreenLineShader(
	shader: {
		vertexShader: string;
		fragmentShader: string;
		uniforms: Record<string, {value: unknown}>;
	},
	uniforms: ScreenLineUniforms,
	depthOnly = false,
): void {
	shader.uniforms.sdLineResolution = uniforms.sdLineResolution;
	shader.uniforms.sdLineWidth = uniforms.sdLineWidth;
	shader.uniforms.sdLineOpaque = uniforms.sdLineOpaque;
	shader.vertexShader = shader.vertexShader
		.replace("void main() {", `${VERTEX_PARS}\nvoid main() {`)
		.replace(
			"#include <project_vertex>",
			`#include <project_vertex>\n${VERTEX_MAIN}`,
		);
	shader.fragmentShader = shader.fragmentShader
		.replace("void main() {", `${FRAGMENT_PARS}\nvoid main() {`)
		.replace(
			"#include <opaque_fragment>",
			`${depthOnly ? FRAGMENT_MAIN_DEPTH : FRAGMENT_MAIN}\n#include <opaque_fragment>`,
		);
}

/**
 * The material of the depth pre-pass of a smooth line batch (SS-10875): same
 * vertex shader and coverage as the batch material, no colour write, depth
 * write on, the soft edge discarded. `uniforms` are shared with the batch
 * material. Clipping planes and `depthTest` follow the batch material, see
 * `syncScreenLineDepthMaterial`.
 */
export function createScreenLineDepthMaterial(
	uniforms: ScreenLineUniforms,
): THREE.LineBasicMaterial {
	const material = new THREE.LineBasicMaterial();
	material.name = "screenLineDepth";
	material.colorWrite = false;
	material.depthWrite = true;
	material.depthFunc = THREE.LessEqualDepth;
	material.blending = THREE.NoBlending;
	material.transparent = false;
	material.side = THREE.DoubleSide;
	material.forceSinglePass = true;
	material.fog = false;
	material.toneMapped = false;
	material.onBeforeCompile = (shader) =>
		patchScreenLineShader(shader, uniforms, true);
	material.customProgramCacheKey = () => SCREEN_LINE_DEPTH_PROGRAM_KEY;
	return material;
}

/** Copy what changes the pre-pass coverage of a pixel from the batch material. */
export function syncScreenLineDepthMaterial(
	depth: THREE.Material,
	source: THREE.Material,
): void {
	depth.clippingPlanes = source.clippingPlanes;
	depth.clipIntersection = source.clipIntersection;
	depth.depthTest = source.depthTest;
}
