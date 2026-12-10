import * as THREE from "three";

/**
 * SS-10835: three.js rebuilds each render list in scene-traversal order on
 * every `renderer.render` and sorts it from scratch (painterSortStable and
 * reversePainterSortStable, about n log n comparator calls). V8's
 * Array.prototype.sort is TimSort and needs about n comparisons on sorted
 * input. In engines whose sort gains nothing from sorted input, the seed and
 * remember passes are a small O(n) overhead per list.
 *
 * The comparators order different objects totally (the last key is the
 * object id). Items of one object (geometry groups) can tie, and the stable
 * sort keeps their traversal order. So before the original sort, each list is
 * put into the order it had after its last sort, moving whole objects (the
 * consecutive items of one object, three.js pushes them together) and
 * keeping the traversal order inside each object. The output then equals
 * what three.js produces without it, as long as the comparator is
 * consistent (a NaN depth already makes three.js's order depend on the
 * input order). Lists sorted with a custom comparator from setOpaqueSort or
 * setTransparentSort are not seeded: it may tie different objects, and
 * three.js keeps their traversal order. Whatever the ranks say, the output
 * stays correct: a wrong rank only costs comparisons.
 */

interface RenderItem {
	object: THREE.Object3D;
}

interface RenderListLike {
	opaque: RenderItem[];
	transmissive: RenderItem[];
	transparent: RenderItem[];
	sort: (
		customOpaqueSort?: ((a: unknown, b: unknown) => number) | null,
		customTransparentSort?: ((a: unknown, b: unknown) => number) | null,
	) => void;
}

/**
 * Positions of an object's first item after its last sorts: ENTRIES entries
 * of FIELDS numbers each (material key, override material id, list kind,
 * rank, epoch). A pass that draws the object with another material or an
 * override material, and each of the three lists, has its own entry, so the
 * passes do not overwrite each other. The entry written least recently (the
 * lowest epoch) is replaced.
 */
type RankRecord = number[];

const ENTRIES = 4;
const FIELDS = 5;
const KEY = 0;
const OVERRIDE = 1;
const KIND = 2;
const RANK = 3;
const EPOCH = 4;

const RANKS = Symbol("renderListRanks");
const SEEDED = Symbol("renderListSeeded");

type WithRanks = {[RANKS]?: RankRecord};

/** Scratch, reused across calls; holds no item references once a call returns. */
const buffer: (RenderItem | undefined)[] = [];
/** Per rank: start index and length of the block placed there, or -1. */
const slotStart: number[] = [];
const slotLength: number[] = [];
/** Start and length of the blocks without a free rank, in traversal order. */
const extraStart: number[] = [];
const extraLength: number[] = [];
/** Length of each list array at its last sort. */
const lastLength = new WeakMap<RenderItem[], number>();
const wrappedLists = new WeakSet<object>();
let epoch = 0;
/** Id of `scene.overrideMaterial` of the render being sorted, or -1. */
let overrideId = -1;

/** Number of items the scratch arrays still reference. For tests. */
export function renderListScratchReferences(): number {
	let count = 0;
	for (let i = 0; i < buffer.length; i++)
		if (buffer[i] !== undefined) count++;
	return count;
}

/** Id of the material the object is drawn with; an array gets -(id) - 1. */
const passKey = (object: THREE.Object3D): number => {
	const material = (object as unknown as {material?: unknown}).material;
	if (Array.isArray(material)) {
		return material.length > 0 ? -(material[0] as {id: number}).id - 1 : -1;
	}
	const id = (material as {id?: number} | undefined)?.id;
	return typeof id === "number" ? id : -1;
};

const rankOf = (object: THREE.Object3D, key: number, kind: number): number => {
	const record = (object as WithRanks)[RANKS];
	if (!record) return -1;
	for (let e = 0; e < ENTRIES * FIELDS; e += FIELDS) {
		if (
			record[e + KEY] === key &&
			record[e + OVERRIDE] === overrideId &&
			record[e + KIND] === kind
		)
			return record[e + RANK];
	}
	return -1;
};

const seed = (items: RenderItem[], kind: number): void => {
	const n = items.length;
	if (n < 2) return;
	const size = Math.max(n, lastLength.get(items) ?? 0);
	while (slotStart.length < size) {
		slotStart.push(-1);
		slotLength.push(0);
	}
	let extraCount = 0;
	let start = 0;
	while (start < n) {
		const object = items[start].object;
		let end = start + 1;
		while (end < n && items[end].object === object) end++;
		const r = rankOf(object, passKey(object), kind);
		if (r >= 0 && r < size && slotStart[r] === -1) {
			slotStart[r] = start;
			slotLength[r] = end - start;
		} else {
			extraStart[extraCount] = start;
			extraLength[extraCount] = end - start;
			extraCount++;
		}
		start = end;
	}
	for (let i = 0; i < n; i++) buffer[i] = items[i];
	let w = 0;
	for (let r = 0; r < size; r++) {
		const s = slotStart[r];
		if (s === -1) continue;
		const end = s + slotLength[r];
		for (let i = s; i < end; i++) items[w++] = buffer[i] as RenderItem;
		slotStart[r] = -1;
	}
	for (let e = 0; e < extraCount; e++) {
		const end = extraStart[e] + extraLength[e];
		for (let i = extraStart[e]; i < end; i++)
			items[w++] = buffer[i] as RenderItem;
	}
	// keep the capacity, drop the references
	for (let i = 0; i < n; i++) buffer[i] = undefined;
};

const remember = (items: RenderItem[], kind: number): void => {
	lastLength.set(items, items.length);
	const sortEpoch = ++epoch;
	for (let i = 0; i < items.length; i++) {
		const object = items[i].object as THREE.Object3D & WithRanks;
		let record = object[RANKS];
		if (!record) {
			// a plain array stays on the heap (a small typed array gets its own buffer)
			record = new Array<number>(ENTRIES * FIELDS).fill(0);
			for (let e = 0; e < ENTRIES * FIELDS; e += FIELDS) {
				record[e + KIND] = -1;
				record[e + RANK] = -1;
			}
			object[RANKS] = record;
		}
		const key = passKey(object);
		let found = -1;
		let oldest = 0;
		for (let e = 0; e < ENTRIES * FIELDS; e += FIELDS) {
			if (
				record[e + KEY] === key &&
				record[e + OVERRIDE] === overrideId &&
				record[e + KIND] === kind
			) {
				found = e;
				break;
			}
			if (record[e + EPOCH] < record[oldest + EPOCH]) oldest = e;
		}
		if (found >= 0) {
			// the first item of the object in this sort sets the rank
			if (record[found + EPOCH] === sortEpoch) continue;
		} else {
			found = oldest;
			record[found + KEY] = key;
			record[found + OVERRIDE] = overrideId;
			record[found + KIND] = kind;
		}
		record[found + RANK] = i;
		record[found + EPOCH] = sortEpoch;
	}
};

type CustomSort = ((a: unknown, b: unknown) => number) | null | undefined;

const wrapList = (list: RenderListLike): void => {
	const wrapped = list as RenderListLike & {[SEEDED]?: boolean};
	if (wrapped[SEEDED]) return;
	wrapped[SEEDED] = true;
	const originalSort = list.sort;
	list.sort = function (
		this: RenderListLike,
		customOpaqueSort: CustomSort,
		customTransparentSort: CustomSort,
	) {
		// a custom comparator may tie different objects; three.js then keeps
		// the traversal order, so such a list is sorted as it is
		const opaque = !customOpaqueSort;
		const transparent = !customTransparentSort;
		if (opaque) seed(this.opaque, 0);
		if (transparent) {
			seed(this.transmissive, 1);
			seed(this.transparent, 2);
		}
		originalSort.call(this, customOpaqueSort, customTransparentSort);
		if (opaque) remember(this.opaque, 0);
		if (transparent) {
			remember(this.transmissive, 1);
			remember(this.transparent, 2);
		}
	};
};

/**
 * Makes every render list of the renderer sort starting from its previous
 * order. Safe to call again; call it again when three.js replaced
 * `renderer.renderLists` (WebGL context restore).
 */
export function installSeededRenderListSort(
	renderer: THREE.WebGLRenderer,
): void {
	const renderLists = renderer.renderLists;
	if (wrappedLists.has(renderLists)) return;
	wrappedLists.add(renderLists);
	const originalGet = renderLists.get;
	renderLists.get = function (scene: THREE.Scene, renderCallDepth: number) {
		// three.js asks for the list right before it fills and sorts it
		const override = scene.overrideMaterial as unknown as {
			id: number;
		} | null;
		overrideId = override ? override.id : -1;
		const list = originalGet.call(renderLists, scene, renderCallDepth);
		wrapList(list as unknown as RenderListLike);
		return list;
	};
}
