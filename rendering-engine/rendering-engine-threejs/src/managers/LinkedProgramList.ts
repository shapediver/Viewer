import * as THREE from "three";

/**
 * SS-10870: the programs this browser linked before.
 *
 * The background link of a program (KHR_parallel_shader_compile, SS-10836)
 * ignores the browser's program cache: a program that was linked on an earlier
 * visit still takes seconds to report ready. A synchronous link of such a
 * cached program is fast (about 10 to 70 ms). A synchronous link of a program
 * the browser never saw blocks for seconds, so a first visit must never link
 * synchronously.
 *
 * The list keeps a short hash of the GLSL of every program that reported ready
 * in the background or was linked synchronously and quickly. It is stored in localStorage, per GPU and browser: a
 * program on the list is expected to be in the program cache. Without storage
 * the list is disabled and nothing changes.
 */

/** The localStorage key of the list. */
export const LINKED_PROGRAMS_STORAGE_KEY = "shapediver.viewer.linkedPrograms";

/** The most hashes the list keeps; the oldest drop out first. */
export const LINKED_PROGRAMS_MAX = 500;

/** The hash of the GLSL of a program and the length of that GLSL. */
export interface IProgramSource {
	hash: string;
	length: number;
}

/** FNV-1a over the UTF-16 code units of the text, in base 36. */
function fnv1a(text: string, seed: number): string {
	let hash = seed >>> 0;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(36);
}

/**
 * The hash of the vertex and fragment GLSL of a three.js `WebGLProgram` as
 * compiled, and the length of both. Null when the source cannot be read.
 */
export function programSourceHash(
	gl: WebGLRenderingContext | WebGL2RenderingContext,
	program: {vertexShader?: unknown; fragmentShader?: unknown},
): IProgramSource | null {
	try {
		if (!program.vertexShader || !program.fragmentShader) return null;
		const vertex = gl.getShaderSource(program.vertexShader as WebGLShader);
		const fragment = gl.getShaderSource(
			program.fragmentShader as WebGLShader,
		);
		if (!vertex || !fragment) return null;
		// two seeds: a 32 bit hash alone would collide too easily
		const text = vertex + "\u0000" + fragment;
		return {
			hash: fnv1a(text, 0x811c9dc5) + fnv1a(text, 0x01000193),
			length: text.length,
		};
	} catch {
		return null;
	}
}

/** What is stored for one environment key. */
interface IStoredEntry {
	key: string;
	hashes: string[];
	/** A slow link turned the list off for this key. */
	off?: boolean;
}

/** The most environment keys the storage keeps; the least recently written drop. */
export const LINKED_PROGRAMS_MAX_KEYS = 4;

/**
 * The hashes of the programs linked before, per environment key (the GPU and
 * the browser). The storage holds up to {@link LINKED_PROGRAMS_MAX_KEYS} keys,
 * the least recently written first, so renderers of different GPUs on one page
 * do not wipe each other. A slow link means the browser does not serve its
 * cache to a synchronous link here, so {@link turnOff} turns the list off for
 * this GPU and browser until the key changes: at most one slow link per GPU
 * and browser version. A throwing, null or full storage disables the list:
 * {@link has} is false and {@link add} and {@link turnOff} do nothing.
 */
export class LinkedProgramList {
	private _hashes: string[] = [];
	private _off = false;
	private _enabled: boolean;

	constructor(
		private readonly _storage: Storage | null,
		private readonly _key: string,
	) {
		this._enabled = !!_storage;
		this.load();
	}

	/** Whether the list has a storage to read and write and is not off. */
	public get enabled(): boolean {
		return this._enabled && !this._off;
	}

	/**
	 * Reads the storage again: another viewer or tab may have added hashes or
	 * turned the list off since. Called once per compile batch.
	 */
	public refresh(): void {
		if (this._enabled) this.load();
	}

	/** Whether the program with this hash was linked before. */
	public has(hash: string): boolean {
		return this.enabled && this._hashes.includes(hash);
	}

	/**
	 * Adds hashes, the newest last. A hash that is on the list moves to the
	 * end. Writes only when the list changed.
	 */
	public add(hashes: string[]): void {
		if (!this._enabled || hashes.length === 0) return;
		// another viewer of the page may have added hashes since
		this.load();
		if (!this.enabled) return;
		const before = this._hashes.join(",");
		let next = this._hashes;
		for (const hash of hashes)
			next = next.filter((h) => h !== hash).concat(hash);
		if (next.length > LINKED_PROGRAMS_MAX)
			next = next.slice(next.length - LINKED_PROGRAMS_MAX);
		if (next.join(",") === before) return;
		this._hashes = next;
		this.save();
	}

	/**
	 * Turns the list off for this key and forgets its hashes, because a program
	 * on the list linked slowly. It stays off in later sessions.
	 */
	public turnOff(): void {
		if (!this._enabled || this._off) return;
		this._off = true;
		this._hashes = [];
		this.save();
	}

	private readAll(): IStoredEntry[] {
		const text = this._storage!.getItem(LINKED_PROGRAMS_STORAGE_KEY);
		if (!text) return [];
		const stored = JSON.parse(text) as unknown;
		if (!Array.isArray(stored)) return [];
		return stored.filter(
			(e): e is IStoredEntry =>
				!!e &&
				typeof e.key === "string" &&
				Array.isArray(e.hashes) &&
				e.hashes.every((h: unknown) => typeof h === "string"),
		);
	}

	private load(): void {
		if (!this._storage) return;
		this._hashes = [];
		this._off = false;
		try {
			const entry = this.readAll().find((e) => e.key === this._key);
			if (entry) {
				this._hashes = entry.hashes.slice(-LINKED_PROGRAMS_MAX);
				this._off = entry.off === true;
			}
		} catch (e) {
			// a throwing storage is disabled; broken JSON is an empty list
			if (!(e instanceof SyntaxError)) this._enabled = false;
		}
	}

	private save(): void {
		if (!this._storage) return;
		try {
			let entries: IStoredEntry[] = [];
			try {
				entries = this.readAll();
			} catch {
				// broken data is replaced
			}
			entries = entries.filter((e) => e.key !== this._key);
			const entry: IStoredEntry = {key: this._key, hashes: this._hashes};
			if (this._off) entry.off = true;
			entries.push(entry);
			if (entries.length > LINKED_PROGRAMS_MAX_KEYS)
				entries = entries.slice(-LINKED_PROGRAMS_MAX_KEYS);
			this._storage.setItem(
				LINKED_PROGRAMS_STORAGE_KEY,
				JSON.stringify(entries),
			);
		} catch {
			// quota full or storage blocked: disabled from now on
			this._enabled = false;
		}
	}
}

/** The environment key: the GPU name and the user agent. */
function environmentKey(gl: WebGLRenderingContext | WebGL2RenderingContext) {
	let gpu = "";
	try {
		const info = gl.getExtension("WEBGL_debug_renderer_info");
		const name = info
			? gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
			: gl.getParameter(gl.RENDERER);
		gpu = String(name ?? "");
	} catch {
		// the key has no GPU name
	}
	let agent = "";
	try {
		agent = globalThis.navigator?.userAgent ?? "";
	} catch {
		// the key has no user agent
	}
	return `${gpu}|${agent}`;
}

function globalStorage(): Storage | null {
	try {
		// the getter throws in a sandboxed frame
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}

const lists = new WeakMap<THREE.WebGLRenderer, LinkedProgramList>();

/** The list of a renderer, created on first use. */
export function linkedProgramList(
	renderer: THREE.WebGLRenderer,
): LinkedProgramList {
	let list = lists.get(renderer);
	if (!list) {
		let key = "";
		try {
			key = environmentKey(renderer.getContext());
		} catch {
			// the key has no GPU name
		}
		list = new LinkedProgramList(globalStorage(), key);
		lists.set(renderer, list);
	}
	return list;
}

/** The hash and the source length of a program, set when it starts to link. */
export const programSources = new WeakMap<object, IProgramSource>();

/**
 * The longest a synchronous link of a program on the list may take, in
 * milliseconds. A slower link means the browser did not serve its cache to a
 * synchronous link here: the list is turned off for this GPU and browser.
 */
export const CACHED_LINK_SLOW = 150;

/**
 * The longest the synchronous links of one batch may take together, in
 * milliseconds. What is left waits in the background; the list stays on.
 */
export const CACHED_LINK_BUDGET = 750;

/** The part of a three.js `WebGLProgram` that the synchronous link needs. */
interface ILinkableProgram {
	getUniforms?(): unknown;
}

/**
 * SS-10870: links the programs of a batch synchronously when every one of
 * them is on the list, smallest source first. The browser has them in its
 * program cache, so each link is fast, and the background link would ignore
 * that cache. Nothing is linked unless all programs are known: a first visit
 * never links synchronously.
 *
 * Stops after a link slower than {@link CACHED_LINK_SLOW}; then the list is
 * turned off (a slow link means the browser does not serve its cache to a
 * synchronous link here, so at most one slow link per GPU and browser version).
 * Also stops when the batch took more than {@link CACHED_LINK_BUDGET} in
 * total, but then the list stays on: no single link was slow. The programs
 * that are left stay in `programs` for the background wait, like a normal
 * batch. The finished programs leave `programs`; they are added to the list
 * only when no link was slow.
 *
 * @param programs the programs of the batch, the finished ones are removed
 * @param onLinked called for each program that was linked
 * @returns whether the programs were linked here (false: nothing was done)
 */
export function linkCachedPrograms<T extends ILinkableProgram>(
	gl: WebGLRenderingContext | WebGL2RenderingContext,
	programs: Set<T>,
	list: LinkedProgramList,
	onLinked: (program: T) => void,
): boolean {
	// another viewer or tab may have turned the list off since the last batch
	list.refresh();
	if (!list.enabled || programs.size === 0 || gl.isContextLost())
		return false;
	for (const program of programs) {
		const source = programSources.get(program);
		if (
			!source ||
			typeof program.getUniforms !== "function" ||
			!list.has(source.hash)
		)
			return false;
	}
	const sorted = [...programs].sort(
		(a, b) => programSources.get(a)!.length - programSources.get(b)!.length,
	);
	const start = performance.now();
	const linked: string[] = [];
	let slow = false;
	for (const program of sorted) {
		const before = performance.now();
		program.getUniforms!();
		const after = performance.now();
		programs.delete(program);
		onLinked(program);
		linked.push(programSources.get(program)!.hash);
		if (after - before > CACHED_LINK_SLOW) {
			slow = true;
			break;
		}
		// many quick links add up (a hidden viewport links every slice here)
		if (after - start > CACHED_LINK_BUDGET) break;
	}
	if (slow) list.turnOff();
	else list.add(linked);
	return true;
}
