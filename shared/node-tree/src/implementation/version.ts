/**
 * The change clock of the scene tree.
 *
 * Every version of a tree node or of its data, every change kind a node
 * records (`TreeNode.changeSerials`) and every value a viewport records when
 * it applies a change is a value of this one clock. The counter is shared by
 * all copies of this module (the UMD bundles of the viewer and its features
 * each carry one) through a symbol on the global object.
 */
interface ClockHolder {
	/** The last value given out. */
	n: number;
	/** The value of the clock when the tree was last read (see markTreeRead). */
	read: number;
	/** Counts every edit of a node (see noteEdit). */
	edits: number;
}

const clock: ClockHolder = (() => {
	const key = Symbol.for("shapediver.viewer.treeVersion");
	const holder = globalThis as unknown as Record<symbol, ClockHolder>;
	const value = (holder[key] ??= {n: 0, read: 0, edits: 0});
	// A holder of an older copy of this module has no read marker yet.
	value.read ??= 0;
	value.edits ??= 0;
	return value;
})();

/**
 * The next value of the clock. Values only have to be compared: a larger
 * value is later.
 *
 * @internal
 */
export function nextSerial(): number {
	clock.edits++;
	return ++clock.n;
}

/**
 * The next value of the clock for a record that is not an edit of a node (a
 * viewport recording a change it applied). It does not move
 * {@link currentEditCount}.
 *
 * @internal
 */
export function nextRevision(): number {
	return ++clock.n;
}

/**
 * The last value given out by {@link nextSerial}, without advancing.
 *
 * @internal
 */
export function currentSerial(): number {
	return clock.n;
}

/**
 * Counts an edit that has no new version or noted kind, for a property that
 * the indexes of the tree read (`intersectionTest`, `excludeViewports`,
 * `restrictViewports`, an interaction group).
 *
 * @internal
 */
export function markEdit(): void {
	clock.edits++;
}

/**
 * The number of edits so far: every new version of a node or its data and
 * every change kind a node notes, recorded or not. A reader that keeps it knows later that no
 * node was edited since (SS-10649): unlike the clock, it does not move when
 * a viewport records a change of its own.
 *
 * @internal
 */
export function currentEditCount(): number {
	return clock.edits;
}

/**
 * The next version of a tree node or of its data: `"v"` and the next value
 * of the clock. Versions only have to differ: every reader compares them
 * for equality.
 */
export function nextVersion(): string {
	clock.edits++;
	return "v" + ++clock.n;
}

/**
 * The number of a version made by {@link nextVersion}, `0` for any other
 * string.
 *
 * @internal
 */
export function serialOfVersion(version: string): number {
	if (version.charCodeAt(0) !== 118 /* "v" */) return 0;
	const n = Number(version.slice(1));
	return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * Marks that the tree is read from now on: a change made after this call
 * has to be recorded. A viewport calls it at the start of every scene
 * update and every direct node update.
 *
 * @internal
 */
export function markTreeRead(): void {
	clock.read = clock.n;
}

/**
 * The next value of the clock if the tree was read at or after `createdAt`
 * (see {@link markTreeRead}), else `0`: nobody has read a node created
 * after the last read, so its changes are not recorded.
 *
 * @internal
 */
export function nextSerialIfRead(createdAt: number): number {
	clock.edits++;
	return createdAt > clock.read ? 0 : ++clock.n;
}

/**
 * The value of the clock at the last {@link markTreeRead}. A node created
 * after it has not been read by anyone yet.
 *
 * @internal
 */
export function lastReadSerial(): number {
	return clock.read;
}
