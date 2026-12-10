import * as THREE from "three";
import {
	installSeededRenderListSort,
	renderListScratchReferences,
} from "../src/managers/RenderListOrder";

interface Item {
	id: number;
	object: THREE.Mesh;
	material: THREE.Material;
	groupOrder: number;
	renderOrder: number;
	materialVariant: number;
	z: number;
	/** Only for the tests: the index of the geometry group. */
	group: number;
}

type Cmp = (a: Item, b: Item) => number;

const materialId = (item: Item): number =>
	(item.material as unknown as {id: number}).id;

/** three.js 0.184 painterSortStable. */
const opaqueCmp: Cmp = (a, b) => {
	if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
	if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder;
	if (materialId(a) !== materialId(b)) return materialId(a) - materialId(b);
	if (a.materialVariant !== b.materialVariant)
		return a.materialVariant - b.materialVariant;
	if (a.z !== b.z) return a.z - b.z;
	return a.id - b.id;
};
/** three.js 0.184 reversePainterSortStable. */
const transparentCmp: Cmp = (a, b) => {
	if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
	if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder;
	if (a.z !== b.z) return b.z - a.z;
	return a.id - b.id;
};

/** Calls of the default comparators of the fake lists. */
const calls = {o: 0, t: 0};
const countedOpaque: Cmp = (a, b) => (calls.o++, opaqueCmp(a, b));
const countedTransparent: Cmp = (a, b) => (calls.t++, transparentCmp(a, b));

/** WebGLRenderList.sort of three.js 0.184. */
const makeList = () => ({
	opaque: [] as Item[],
	transmissive: [] as Item[],
	transparent: [] as Item[],
	sort(o?: Cmp | null, t?: Cmp | null) {
		if (this.opaque.length > 1) this.opaque.sort(o || countedOpaque);
		if (this.transmissive.length > 1)
			this.transmissive.sort(t || countedTransparent);
		if (this.transparent.length > 1)
			this.transparent.sort(t || countedTransparent);
	},
});
type List = ReturnType<typeof makeList>;

const makeRenderer = () => {
	const lists = new Map<string, List>();
	const renderLists = {
		get(scene: object, depth: number): List {
			const key = `${depth}`;
			let list = lists.get(key);
			if (!list) {
				list = makeList();
				lists.set(key, list);
			}
			return list;
		},
	};
	return {renderLists} as unknown as THREE.WebGLRenderer & {
		renderLists: typeof renderLists;
	};
};

/** Sorts the list; returns the calls of the default comparators. */
const countingSort = (list: List) => {
	calls.o = 0;
	calls.t = 0;
	list.sort();
	return {...calls};
};

/** Deterministic random numbers. */
const rng = (seed: number) => () => {
	seed = (seed * 1664525 + 1013904223) % 4294967296;
	return seed / 4294967296;
};

const shuffle = <T>(a: T[], rand: () => number): T[] => {
	const r = [...a];
	for (let i = r.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		[r[i], r[j]] = [r[j], r[i]];
	}
	return r;
};

/** A mesh with one render item per entry of `groups`, all at depth `z`. */
const makeObject = (
	groups: THREE.Material[],
	z: number,
	renderOrder = 0,
): {mesh: THREE.Mesh; items: Item[]} => {
	const mesh = new THREE.Mesh(
		undefined,
		groups.length === 1 ? groups[0] : groups,
	);
	return {
		mesh,
		items: groups.map((material, group) => ({
			id: mesh.id,
			object: mesh,
			material,
			groupOrder: 0,
			renderOrder,
			materialVariant: 0,
			z,
			group,
		})),
	};
};

const makeMaterials = (n: number) =>
	Array.from({length: n}, () => new THREE.MeshBasicMaterial());

type Entry = {mesh: THREE.Mesh; items: Item[]};

const setList = (target: Item[], entries: Entry[]) => {
	target.length = 0;
	for (const e of entries) target.push(...e.items);
};

describe("installSeededRenderListSort", () => {
	const materials = makeMaterials(4);

	it("produces the same order as an unseeded stable sort", () => {
		const rand = rng(7);
		const renderer = makeRenderer();
		installSeededRenderListSort(renderer);
		const list = renderer.renderLists.get({}, 0);
		const create = (): Entry => {
			const count = 1 + Math.floor(rand() * 3);
			// mixed and repeated materials
			const groups = Array.from(
				{length: count},
				() => materials[Math.floor(rand() * materials.length)],
			);
			return makeObject(
				groups,
				Math.floor(rand() * 200),
				Math.floor(rand() * 2),
			);
		};
		let entries = Array.from({length: 250}, create);
		for (let frame = 0; frame < 40; frame++) {
			entries = entries.filter(() => rand() > 0.05);
			for (let i = Math.floor(rand() * 12); i > 0; i--)
				entries.push(create());
			for (const e of entries)
				if (rand() < 0.2) {
					const z = e.items[0].z + Math.floor(rand() * 10) - 5;
					for (const item of e.items) item.z = z;
				}
			// the traversal order changes, the groups of an object stay together
			const traversal = shuffle(entries, rand);
			const split = (k: number) =>
				traversal.filter((_, i) => i % 3 === k);
			setList(list.opaque, split(0));
			setList(list.transmissive, split(1));
			setList(list.transparent, split(2));
			const expected = {
				opaque: [...list.opaque].sort(opaqueCmp),
				transmissive: [...list.transmissive].sort(transparentCmp),
				transparent: [...list.transparent].sort(transparentCmp),
			};
			list.sort();
			expect(list.opaque).toEqual(expected.opaque);
			expect(list.transmissive).toEqual(expected.transmissive);
			expect(list.transparent).toEqual(expected.transparent);
			// identity, not only equality
			list.opaque.forEach((item, i) =>
				expect(item).toBe(expected.opaque[i]),
			);
			list.transparent.forEach((item, i) =>
				expect(item).toBe(expected.transparent[i]),
			);
		}
	});

	it("needs n - 1 comparisons for an unchanged list", () => {
		const rand = rng(3);
		const renderer = makeRenderer();
		installSeededRenderListSort(renderer);
		const list = renderer.renderLists.get({}, 0);
		const entries = Array.from({length: 500}, (_, i) =>
			makeObject(
				[materials[i % materials.length]],
				Math.floor(rand() * 1000),
			),
		);
		const opaque = entries.slice(0, 300);
		const transparent = entries.slice(300);
		setList(list.opaque, shuffle(opaque, rand));
		setList(list.transparent, shuffle(transparent, rand));
		const first = countingSort(list);
		expect(first.o).toBeGreaterThan(2 * 300);
		setList(list.opaque, shuffle(opaque, rand));
		setList(list.transparent, shuffle(transparent, rand));
		const second = countingSort(list);
		expect(second.o).toBe(299);
		expect(second.t).toBe(199);
	});

	it("keeps the traversal order of the groups of one object", () => {
		const rand = rng(11);
		const renderer = makeRenderer();
		installSeededRenderListSort(renderer);
		const list = renderer.renderLists.get({}, 0);
		const [A, B, C] = materials;
		const others = Array.from({length: 40}, () =>
			makeObject([A], Math.floor(rand() * 100)),
		);
		// material is no key of the transparent comparator: the groups tie
		const abc = makeObject([A, B, C], 50);
		const aba = makeObject([A, B, A], 50);
		for (let frame = 0; frame < 12; frame++) {
			for (const e of others)
				if (rand() < 0.3) e.items[0].z = Math.floor(rand() * 100);
			for (const entry of [abc, aba]) {
				const z = 40 + Math.floor(rand() * 20);
				entry.items.forEach((i) => (i.z = z));
			}
			setList(list.transparent, shuffle([...others, abc, aba], rand));
			list.sort();
			const got = (e: Entry) =>
				list.transparent
					.filter((i) => i.object === e.mesh)
					.map((i) => i.group);
			expect(got(abc)).toEqual([0, 1, 2]);
			expect(got(aba)).toEqual([0, 1, 2]);
		}
	});

	it("keeps back before front when a pass swaps the material", () => {
		const rand = rng(5);
		const renderer = makeRenderer();
		installSeededRenderListSort(renderer);
		const list = renderer.renderLists.get({}, 0);
		const [back, front, swapped] = materials;
		const others = Array.from({length: 150}, () =>
			makeObject([materials[0]], Math.floor(rand() * 1000)),
		);
		const pair = makeObject([back, front], 500);
		const pairMaterial = pair.mesh.material;
		const pairItems = pair.items;
		const swappedItem: Item = {...pairItems[0], material: swapped};
		for (let frame = 0; frame < 6; frame++) {
			// main pass: both items, then the material is swapped
			pair.mesh.material = pairMaterial;
			setList(list.transparent, shuffle([...others, pair], rand));
			const main = countingSort(list);
			const order = list.transparent
				.filter((i) => i.object === pair.mesh)
				.map((i) => i.group);
			expect(order).toEqual([0, 1]);
			pair.mesh.material = swapped;
			setList(list.transparent, shuffle(others, rand));
			list.transparent.splice(
				Math.floor(rand() * list.transparent.length),
				0,
				swappedItem,
			);
			const normal = countingSort(list);
			if (frame > 0) {
				expect(main.t).toBe(others.length + 2 - 1);
				expect(normal.t).toBe(others.length + 1 - 1);
			}
		}
	});

	it("wraps once and wraps a new renderLists object after re-install", () => {
		const renderer = makeRenderer();
		installSeededRenderListSort(renderer);
		const get = renderer.renderLists.get;
		installSeededRenderListSort(renderer);
		expect(renderer.renderLists.get).toBe(get);
		const list = renderer.renderLists.get({}, 0);
		const sort = list.sort;
		renderer.renderLists.get({}, 0);
		expect(list.sort).toBe(sort);

		let originalCalls = 0;
		let inner: ((o?: Cmp | null, t?: Cmp | null) => void) | undefined;
		const fresh = {
			get: (scene: object) => {
				void scene;
				const l = makeList();
				const s = l.sort;
				l.sort = function (o, t) {
					originalCalls++;
					s.call(this, o, t);
				};
				inner = l.sort;
				return l;
			},
		};
		const original = fresh.get;
		(renderer as unknown as {renderLists: unknown}).renderLists = fresh;
		installSeededRenderListSort(renderer);
		expect(fresh.get).not.toBe(original);
		const l2 = fresh.get({});
		// the list of the new object has its sort wrapped
		expect(l2.sort).not.toBe(inner);
		l2.sort();
		expect(originalCalls).toBe(1);
	});

	it("keeps a pass with an override material from overwriting the ranks", () => {
		const rand = rng(21);
		const renderer = makeRenderer();
		installSeededRenderListSort(renderer);
		const scene = {};
		const overridden = {overrideMaterial: {id: 99}};
		const entries = Array.from({length: 200}, () =>
			makeObject([materials[0]], Math.floor(rand() * 1000)),
		);
		for (let frame = 0; frame < 5; frame++) {
			// main pass
			let list = renderer.renderLists.get(scene, 0);
			setList(list.transparent, shuffle(entries, rand));
			const main = countingSort(list);
			// a subset pass (the gem mask) with an override material
			list = renderer.renderLists.get(overridden, 0);
			setList(list.transparent, shuffle(entries.slice(0, 20), rand));
			const subset = countingSort(list);
			if (frame > 0) {
				expect(main.t).toBe(199);
				expect(subset.t).toBe(19);
			}
		}
	});

	it("keeps the ranks of an object that is in two lists apart", () => {
		const rand = rng(23);
		const renderer = makeRenderer();
		installSeededRenderListSort(renderer);
		const list = renderer.renderLists.get({}, 0);
		const [A, B, C] = materials;
		const split = Array.from({length: 40}, () =>
			makeObject([A, B], Math.floor(rand() * 1000)),
		);
		const opaque = Array.from({length: 60}, () =>
			makeObject([C], Math.floor(rand() * 1000)),
		);
		const transparent = Array.from({length: 60}, () =>
			makeObject([A], Math.floor(rand() * 1000)),
		);
		for (let frame = 0; frame < 5; frame++) {
			list.opaque.length = 0;
			list.transparent.length = 0;
			for (const e of shuffle([...opaque, ...split], rand))
				list.opaque.push(e.items[0]);
			for (const e of shuffle([...transparent, ...split], rand))
				list.transparent.push(e.items[e.items.length - 1]);
			const count = countingSort(list);
			if (frame > 0) {
				expect(count.o).toBe(99);
				expect(count.t).toBe(99);
			}
		}
	});

	it("keeps the traversal order of ties of a custom comparator", () => {
		const rand = rng(13);
		const renderer = makeRenderer();
		installSeededRenderListSort(renderer);
		const list = renderer.renderLists.get({}, 0);
		const entries = Array.from({length: 60}, (_, i) =>
			makeObject([materials[0]], i, i % 3),
		);
		// ties every object with the same renderOrder
		const byRenderOrder: Cmp = (a, b) => a.renderOrder - b.renderOrder;
		for (let frame = 0; frame < 4; frame++) {
			setList(list.opaque, shuffle(entries, rand));
			setList(list.transparent, shuffle(entries, rand));
			const expected = {
				opaque: [...list.opaque].sort(byRenderOrder),
				transparent: [...list.transparent].sort(byRenderOrder),
			};
			list.sort(byRenderOrder, byRenderOrder);
			expect(list.opaque).toEqual(expected.opaque);
			expect(list.transparent).toEqual(expected.transparent);
		}
	});

	it("holds no references in the scratch after a sort", () => {
		const rand = rng(9);
		const renderer = makeRenderer();
		installSeededRenderListSort(renderer);
		const list = renderer.renderLists.get({}, 0);
		const entries = Array.from({length: 100}, () =>
			makeObject([materials[0]], Math.floor(rand() * 100)),
		);
		for (let frame = 0; frame < 3; frame++) {
			setList(list.opaque, shuffle(entries, rand));
			list.sort();
		}
		expect(renderListScratchReferences()).toBe(0);
	});
});
