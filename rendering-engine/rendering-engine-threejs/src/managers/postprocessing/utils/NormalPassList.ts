import {
	Line,
	LineLoop,
	LineSegments,
	Material,
	Mesh,
	MeshPhysicalMaterial,
	MeshStandardMaterial,
	Object3D,
	Points,
} from "three";
import {GemMaterial} from "../../../materials/GemMaterial";
import {SpecularGlossinessMaterial} from "../../../materials/SpecularGlossinessMaterial";
import {renderInScope} from "../../../objects/SDObject";

/** The exclusion class of a mesh: a transparent physical material, left out of the normal pass. */
export const CLASS_TRANSPARENT = 1;
/** The exclusion class of a mesh: a gem material (on any entry of an array). */
export const CLASS_GEM = 2;

/**
 * What the ambient occlusion normal pass draws (SS-10620), found by one walk
 * of the scene and reused until the scene changes. The parallel arrays
 * `watched*` hold what the walk read from each object it entered, so
 * {@link isListStale} can tell whether that is still true.
 */
export interface NormalPassList {
	/** Every object the walk entered, in walk order. */
	watched: Object3D[];
	/** `visible` of each watched object at build time. */
	watchedVisible: boolean[];
	/** `userData.ambientOcclusion !== false` of each watched object. */
	watchedAO: boolean[];
	/** Exclusion class (bit flags) of each watched object, `0` for non-meshes. */
	watchedClass: number[];
	/** Objects hidden for the normal draw; the walk did not go below them. */
	excluded: Object3D[];
	/** Visible meshes that are drawn with a normal material. */
	swap: Mesh[];
	/** Gem meshes with ambient occlusion (only when built with gems). */
	gems: Mesh[];
	/** The same gem meshes as a set. */
	gemSet: Set<Object3D>;
	/** Everything else that is drawn and has to be hidden for the gem mask. */
	gemHidden: Object3D[];
	/** The list was built with the gem lists. */
	withGems: boolean;
	/** The walk met an object whose draw changes by itself (an LOD). */
	cacheable: boolean;
	/** `renderListCut` the walk ran with. */
	cut: boolean;
}

function isTransparentExcluded(material: Material): boolean {
	// physical, and the plain materials of the material loader that are
	// standard since SS-10395 (they carry a cache key); not gems or
	// specular-glossiness
	return (
		(material instanceof MeshPhysicalMaterial ||
			(material instanceof MeshStandardMaterial &&
				typeof material.userData.cacheKey === "string")) &&
		!(material instanceof GemMaterial) &&
		!(material instanceof SpecularGlossinessMaterial) &&
		material.transparent
	);
}

/** The exclusion class of a mesh, from its current material. */
export function meshClass(mesh: Mesh): number {
	const material = mesh.material as Material | Material[] | undefined;
	if (!material) return 0;
	let result = 0;
	if (Array.isArray(material)) {
		// a back and front pair has the same properties in both
		if (material.length > 0 && isTransparentExcluded(material[0]))
			result |= CLASS_TRANSPARENT;
		if (material.some((m) => m instanceof GemMaterial)) result |= CLASS_GEM;
	} else {
		if (isTransparentExcluded(material)) result |= CLASS_TRANSPARENT;
		if (material instanceof GemMaterial) result |= CLASS_GEM;
	}
	return result;
}

function isLineOrPoints(object: Object3D): boolean {
	return (
		object instanceof Line ||
		object instanceof LineLoop ||
		object instanceof LineSegments ||
		object instanceof Points ||
		// A batch of line objects (SS-10561) is a mesh class with `isLine`.
		(object as {isLine?: boolean}).isLine === true
	);
}

/**
 * Walk the scene once and build the list. Stops at `visible === false`, as
 * the render-list walk of three.js does, and runs in the render scope, so
 * branches that `renderListCut` leaves out are left out here too.
 *
 * @returns the list and the number of objects entered
 */
export function buildNormalPassList(
	scene: Object3D,
	cut: boolean,
	withGems: boolean,
): {list: NormalPassList; visits: number} {
	const list: NormalPassList = {
		watched: [],
		watchedVisible: [],
		watchedAO: [],
		watchedClass: [],
		excluded: [],
		swap: [],
		gems: [],
		gemSet: new Set(),
		gemHidden: [],
		withGems,
		cacheable: true,
		cut,
	};

	const visit = (object: Object3D, excludedAbove: boolean) => {
		const visible = object.visible === true;
		const ao = object.userData.ambientOcclusion !== false;
		const isMesh = (object as Mesh).isMesh === true;
		const klass = isMesh ? meshClass(object as Mesh) : 0;
		list.watched.push(object);
		list.watchedVisible.push(visible);
		list.watchedAO.push(ao);
		list.watchedClass.push(klass);
		if (!visible) return;

		if ((object as {isLOD?: boolean}).isLOD) list.cacheable = false;

		let excluded = excludedAbove;
		if (!excludedAbove) {
			if (
				(isMesh && (klass & CLASS_TRANSPARENT) !== 0) ||
				isLineOrPoints(object) ||
				!ao
			) {
				list.excluded.push(object);
				excluded = true;
			} else if (isMesh) {
				list.swap.push(object as Mesh);
			}
		}

		if (withGems) {
			const renderable = object as Mesh & Line & Points;
			if (
				renderable.isMesh ||
				renderable.isLine ||
				renderable.isPoints ||
				(object as {isSprite?: boolean}).isSprite
			) {
				if (isMesh && (klass & CLASS_GEM) !== 0 && ao) {
					list.gems.push(object as Mesh);
					list.gemSet.add(object);
				} else list.gemHidden.push(object);
			}
		}

		// the walk does not go below excluded objects, unless the gem lists
		// need what is there (they are drawn separately)
		if (excluded && !withGems) return;
		const children = object.children;
		for (let i = 0; i < children.length; i++) visit(children[i], excluded);
	};

	renderInScope(cut, () => visit(scene, false));
	return {list, visits: list.watched.length};
}

/**
 * Whether anything the walk read has changed: an object's visibility, its
 * ambient occlusion flag or its exclusion class. O(list), no allocation.
 * Runs in the render scope, so cut objects read as they did at build time.
 */
export function isListStale(list: NormalPassList): boolean {
	return renderInScope(list.cut, () => {
		const {watched, watchedVisible, watchedAO, watchedClass} = list;
		for (let i = 0; i < watched.length; i++) {
			const object = watched[i];
			if ((object.visible === true) !== watchedVisible[i]) return true;
			if ((object.userData.ambientOcclusion !== false) !== watchedAO[i])
				return true;
			if (
				(object as Mesh).isMesh &&
				meshClass(object as Mesh) !== watchedClass[i]
			)
				return true;
		}
		return false;
	});
}
