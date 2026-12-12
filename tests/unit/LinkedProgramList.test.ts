import {expect, test} from "@playwright/test";
import {
	LINKED_PROGRAMS_MAX,
	LINKED_PROGRAMS_MAX_KEYS,
	LINKED_PROGRAMS_STORAGE_KEY,
	LinkedProgramList,
	linkCachedPrograms,
	programSourceHash,
	programSources,
} from "../../rendering-engine/rendering-engine-threejs/src/managers/LinkedProgramList";

/** A storage in memory that counts its writes. */
function memoryStorage(initial?: string) {
	const items = new Map<string, string>();
	if (initial !== undefined) items.set(LINKED_PROGRAMS_STORAGE_KEY, initial);
	const control = {writes: 0, throwOn: "" as "" | "get" | "set"};
	const storage = {
		getItem: (key: string) => {
			if (control.throwOn === "get") throw new Error("blocked");
			return items.get(key) ?? null;
		},
		setItem: (key: string, value: string) => {
			if (control.throwOn === "set") throw new Error("quota");
			control.writes++;
			items.set(key, value);
		},
	} as unknown as Storage;
	return {storage, control, items};
}

/** The entry of one key in the storage. */
const stored = (items: Map<string, string>, key = "k") =>
	(
		JSON.parse(items.get(LINKED_PROGRAMS_STORAGE_KEY)!) as {
			key: string;
			hashes: string[];
			off?: boolean;
		}[]
	).find((e) => e.key === key)!;

test.describe("source hash", () => {
	const gl = (sources: Record<string, string | null>) =>
		({getShaderSource: (s: string) => sources[s]}) as any;

	test("the same GLSL gives the same hash and another GLSL another", () => {
		const a = programSourceHash(gl({v: "void main(){}", f: "a"}), {
			vertexShader: "v",
			fragmentShader: "f",
		});
		const b = programSourceHash(gl({v: "void main(){}", f: "a"}), {
			vertexShader: "v",
			fragmentShader: "f",
		});
		const c = programSourceHash(gl({v: "void main(){}", f: "b"}), {
			vertexShader: "v",
			fragmentShader: "f",
		});
		expect(a).not.toBeNull();
		expect(a!.hash).toBe(b!.hash);
		expect(a!.hash).not.toBe(c!.hash);
		expect(a!.length).toBe("void main(){}".length + 1 + 1);
	});

	test("an unreadable source gives null", () => {
		expect(programSourceHash(gl({}), {})).toBeNull();
		expect(
			programSourceHash(gl({v: null, f: "a"}), {
				vertexShader: "v",
				fragmentShader: "f",
			}),
		).toBeNull();
		expect(
			programSourceHash(
				{
					getShaderSource: () => {
						throw new Error("lost");
					},
				} as any,
				{vertexShader: "v", fragmentShader: "f"},
			),
		).toBeNull();
	});
});

test.describe("list", () => {
	test("hashes are kept for the same key", () => {
		const {storage, items} = memoryStorage();
		const list = new LinkedProgramList(storage, "gpu|agent");
		expect(list.has("a")).toBe(false);
		list.add(["a", "b"]);
		expect(list.has("a")).toBe(true);
		expect(stored(items, "gpu|agent")).toEqual({
			key: "gpu|agent",
			hashes: ["a", "b"],
		});
		// a new list (the next visit) reads it back
		expect(new LinkedProgramList(storage, "gpu|agent").has("b")).toBe(true);
	});

	test("another key starts empty", () => {
		const {storage} = memoryStorage();
		new LinkedProgramList(storage, "gpu1|agent").add(["a"]);
		const other = new LinkedProgramList(storage, "gpu2|agent");
		expect(other.has("a")).toBe(false);
	});

	test("two keys coexist", () => {
		const {storage} = memoryStorage();
		const one = new LinkedProgramList(storage, "gpu1|agent");
		const two = new LinkedProgramList(storage, "gpu2|agent");
		one.add(["a"]);
		two.add(["b"]);
		one.add(["c"]);
		expect(new LinkedProgramList(storage, "gpu1|agent").has("a")).toBe(
			true,
		);
		expect(new LinkedProgramList(storage, "gpu1|agent").has("c")).toBe(
			true,
		);
		expect(new LinkedProgramList(storage, "gpu2|agent").has("b")).toBe(
			true,
		);
		expect(new LinkedProgramList(storage, "gpu2|agent").has("a")).toBe(
			false,
		);
	});

	test("only the most recently written keys are kept", () => {
		const {storage} = memoryStorage();
		for (let i = 0; i <= LINKED_PROGRAMS_MAX_KEYS; i++)
			new LinkedProgramList(storage, `gpu${i}`).add(["a"]);
		expect(new LinkedProgramList(storage, "gpu0").has("a")).toBe(false);
		for (let i = 1; i <= LINKED_PROGRAMS_MAX_KEYS; i++)
			expect(new LinkedProgramList(storage, `gpu${i}`).has("a")).toBe(
				true,
			);
	});

	test("a slow link turns the list off for this key, also for the next visit", () => {
		const {storage, items} = memoryStorage();
		const list = new LinkedProgramList(storage, "k");
		list.add(["a"]);
		list.turnOff();
		expect(list.enabled).toBe(false);
		expect(list.has("a")).toBe(false);
		list.add(["b"]);
		expect(list.has("b")).toBe(false);
		expect(stored(items)).toEqual({key: "k", hashes: [], off: true});
		const next = new LinkedProgramList(storage, "k");
		expect(next.enabled).toBe(false);
		next.add(["c"]);
		expect(next.has("c")).toBe(false);
		expect(stored(items).hashes).toEqual([]);
	});

	test("turning one key off does not affect another key", () => {
		const {storage} = memoryStorage();
		const other = new LinkedProgramList(storage, "gpu2");
		other.add(["a"]);
		new LinkedProgramList(storage, "gpu1").turnOff();
		expect(other.has("a")).toBe(true);
		other.add(["b"]);
		expect(new LinkedProgramList(storage, "gpu2").has("b")).toBe(true);
		expect(new LinkedProgramList(storage, "gpu1").enabled).toBe(false);
	});

	test("refresh reads a flag another list of the same key stored", () => {
		const {storage} = memoryStorage();
		const a = new LinkedProgramList(storage, "k");
		const b = new LinkedProgramList(storage, "k");
		a.add(["x"]);
		b.refresh();
		expect(b.has("x")).toBe(true);
		a.turnOff();
		// b still has its old copy until it refreshes
		expect(b.has("x")).toBe(true);
		b.refresh();
		expect(b.enabled).toBe(false);
		expect(b.has("x")).toBe(false);
	});

	test("a batch links nothing after another list of the same key turned off", () => {
		const {storage} = memoryStorage();
		const a = new LinkedProgramList(storage, "k");
		const b = new LinkedProgramList(storage, "k");
		a.add(["x"]);
		b.refresh();
		const linked: string[] = [];
		const program = {getUniforms: () => linked.push("x")};
		programSources.set(program, {hash: "x", length: 1});
		a.turnOff();
		const gl = {isContextLost: () => false} as any;
		const programs = new Set([program]);
		expect(linkCachedPrograms(gl, programs, b, () => {})).toBe(false);
		expect(linked).toEqual([]);
		expect(programs.size).toBe(1);
	});

	test("old single-slot data gives an empty map", () => {
		const {storage, items} = memoryStorage(
			JSON.stringify({key: "k", hashes: ["a"]}),
		);
		const list = new LinkedProgramList(storage, "k");
		expect(list.has("a")).toBe(false);
		list.add(["b"]);
		expect(stored(items).hashes).toEqual(["b"]);
	});

	test("the list is capped and the oldest drop out", () => {
		const {storage, items} = memoryStorage();
		const list = new LinkedProgramList(storage, "k");
		const hashes = Array.from(
			{length: LINKED_PROGRAMS_MAX + 5},
			(_, i) => `h${i}`,
		);
		list.add(hashes);
		expect(stored(items).hashes).toHaveLength(LINKED_PROGRAMS_MAX);
		expect(list.has("h0")).toBe(false);
		expect(list.has("h4")).toBe(false);
		expect(list.has("h5")).toBe(true);
		expect(list.has(`h${LINKED_PROGRAMS_MAX + 4}`)).toBe(true);
	});

	test("adding a known hash moves it to the end, so it outlives newer ones", () => {
		const {storage, items} = memoryStorage();
		const list = new LinkedProgramList(storage, "k");
		list.add(["a", "b", "c"]);
		list.add(["a"]);
		expect(stored(items).hashes).toEqual(["b", "c", "a"]);
		const fill = Array.from(
			{length: LINKED_PROGRAMS_MAX - 1},
			(_, i) => `n${i}`,
		);
		list.add(fill);
		// "b" and "c" dropped out, "a" stayed
		expect(list.has("b")).toBe(false);
		expect(list.has("c")).toBe(false);
		expect(list.has("a")).toBe(true);
	});

	test("nothing is written when nothing changed", () => {
		const {storage, control} = memoryStorage();
		const list = new LinkedProgramList(storage, "k");
		list.add(["a"]);
		expect(control.writes).toBe(1);
		list.add(["a"]);
		list.add([]);
		expect(control.writes).toBe(1);
		list.turnOff();
		expect(control.writes).toBe(2);
		list.turnOff();
		expect(control.writes).toBe(2);
		expect(list.has("a")).toBe(false);
	});

	test("a storage that throws on read disables the list", () => {
		const {storage, control} = memoryStorage();
		control.throwOn = "get";
		const list = new LinkedProgramList(storage, "k");
		expect(list.enabled).toBe(false);
		list.add(["a"]);
		list.turnOff();
		expect(list.has("a")).toBe(false);
		expect(control.writes).toBe(0);
	});

	test("a full storage disables the list from then on", () => {
		const {storage, control} = memoryStorage();
		const list = new LinkedProgramList(storage, "k");
		list.add(["a"]);
		control.throwOn = "set";
		list.add(["b"]);
		expect(list.enabled).toBe(false);
		expect(list.has("a")).toBe(false);
		expect(() => list.turnOff()).not.toThrow();
	});

	test("broken JSON gives an empty list that still works", () => {
		for (const text of [
			"{nope",
			"null",
			JSON.stringify({key: "k", hashes: "x"}),
			JSON.stringify({key: "k", hashes: [1]}),
		]) {
			const {storage, items} = memoryStorage(text);
			const list = new LinkedProgramList(storage, "k");
			expect(list.enabled).toBe(true);
			expect(list.has("a")).toBe(false);
			list.add(["a"]);
			expect(stored(items).hashes).toEqual(["a"]);
		}
	});

	test("no storage disables the list", () => {
		const list = new LinkedProgramList(null, "k");
		expect(list.enabled).toBe(false);
		list.add(["a"]);
		expect(list.has("a")).toBe(false);
		expect(() => list.turnOff()).not.toThrow();
	});
});
