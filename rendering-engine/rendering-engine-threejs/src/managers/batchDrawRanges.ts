import * as THREE from "three";

/** Table value of a vertex whose geometry is drawn by more than one instance. */
export const SHARED_VERTEX = 0xffffffff;

/** The geometry fields the range build reads. Units are indices (indexed) or vertices. */
export interface RangeGeometry {
	active: boolean;
	start: number;
	count: number;
	reserved: number;
}

export interface RangeInstance {
	active: boolean;
	visible: boolean;
	geometryIndex: number;
}

export interface DrawRanges {
	/** First element (index or vertex) of each range. */
	starts: number[];
	/** Element count of each range. */
	counts: number[];
	/** The first instance of each range. */
	firsts: number[];
}

/**
 * How many active instances draw each geometry. A geometry that more than
 * one instance draws cannot name its member by vertex.
 */
export function countGeometryUsers(
	instances: readonly RangeInstance[],
	geometryCount: number,
): Uint32Array {
	const users = new Uint32Array(geometryCount);
	for (const instance of instances)
		if (instance.active) users[instance.geometryIndex]++;
	return users;
}

/**
 * The draw list of a batch: the visible instances in buffer order, where
 * neighbouring geometries are one range. A hidden member, a deleted
 * geometry or an instance of a shared geometry ends a range, so nothing
 * that is not meant to be drawn is drawn.
 *
 * An indexed geometry fills its reserved index space with degenerate
 * triangles at its first vertex, so ranges may run across it. A
 * non-indexed geometry has no such fill: ranges join only where the
 * drawn vertices meet.
 */
export function buildDrawRanges(
	instances: readonly RangeInstance[],
	geometries: readonly RangeGeometry[],
	indexed: boolean,
): DrawRanges {
	const users = countGeometryUsers(instances, geometries.length);
	const order: number[] = [];
	for (let i = 0; i < instances.length; i++) {
		const instance = instances[i];
		if (instance.active && instance.visible) order.push(i);
	}
	order.sort((a, b) => {
		const d =
			geometries[instances[a].geometryIndex].start -
			geometries[instances[b].geometryIndex].start;
		return d !== 0 ? d : a - b;
	});

	const ranges: DrawRanges = {starts: [], counts: [], firsts: []};
	let open = false;
	let openEnd = 0; // where the next geometry has to start to join
	for (const i of order) {
		const geometry = geometries[instances[i].geometryIndex];
		const shared = users[instances[i].geometryIndex] > 1;
		if (open && !shared && geometry.start === openEnd) {
			const last = ranges.starts.length - 1;
			ranges.counts[last] =
				geometry.start + geometry.count - ranges.starts[last];
		} else {
			ranges.starts.push(geometry.start);
			ranges.counts.push(geometry.count);
			ranges.firsts.push(i);
		}
		open = !shared;
		openEnd =
			geometry.start + (indexed ? geometry.reserved : geometry.count);
	}
	return ranges;
}

const MEMBER_CALL = "getIndirectIndex( gl_DrawID )";
const MEMBER_FROM_VERTEX = "sdMemberOf( gl_VertexID )";

const DECLARATION = /* glsl */ `
#ifdef USE_BATCHING
	uniform highp usampler2D sdVertexMembers;
	float sdMemberOf( const in int v ) {
		int size = textureSize( sdVertexMembers, 0 ).x;
		uint m = texelFetch( sdVertexMembers, ivec2( v % size, v / size ), 0 ).r;
		return m == 0xFFFFFFFFu ? getIndirectIndex( gl_DrawID ) : float( m );
	}
#endif
`;

/** The chunk text with its one member lookup replaced. Throws if three.js changed it. */
function patchedChunk(name: "batching_vertex" | "color_vertex"): string {
	const chunk = (THREE.ShaderChunk as Record<string, string>)[name];
	const parts = chunk.split(MEMBER_CALL);
	if (parts.length !== 2)
		throw new Error(
			`The three.js chunk ${name} no longer has one "${MEMBER_CALL}".`,
		);
	return parts.join(MEMBER_FROM_VERTEX);
}

/**
 * Make the vertex shader of a batch material read the member of a vertex
 * from the batch's vertex table instead of from the sub-draw number. The
 * table holds `SHARED_VERTEX` where the sub-draw number is still right.
 * The caller adds the `sdVertexMembers` uniform.
 */
export function patchBatchRangeShader(shader: {vertexShader: string}): void {
	const batching = patchedChunk("batching_vertex");
	const color = patchedChunk("color_vertex");
	let source = shader.vertexShader;
	for (const include of [
		"#include <batching_pars_vertex>",
		"#include <batching_vertex>",
		"#include <color_vertex>",
	])
		if (!source.includes(include))
			throw new Error(`A batch vertex shader has no ${include}.`);
	source = source.replace(
		"#include <batching_pars_vertex>",
		() => `#include <batching_pars_vertex>\n${DECLARATION}`,
	);
	source = source.replace("#include <batching_vertex>", () => batching);
	source = source.replace("#include <color_vertex>", () => color);
	shader.vertexShader = source;
}

/**
 * Materials that draw with the vertex table. Only these may be given a
 * range list: any other material reads the member from the sub-draw number.
 */
const rangeMaterials = new WeakSet<THREE.Material>();

export function markBatchRangeMaterial(material: THREE.Material): void {
	rangeMaterials.add(material);
}

export function isBatchRangeMaterial(material: THREE.Material): boolean {
	return rangeMaterials.has(material);
}

/** The shader of such a material has the includes the patch needs. */
export function canPatchBatchMaterial(material: THREE.Material): boolean {
	const flags = material as THREE.Material &
		Record<string, boolean | undefined>;
	// Shader materials and the depth, distance, normal and shadow materials
	// have no (or other) batching and colour includes.
	return !(
		flags.isShaderMaterial ||
		flags.isMeshDepthMaterial ||
		flags.isMeshDistanceMaterial ||
		flags.isMeshNormalMaterial ||
		flags.isShadowMaterial
	);
}
