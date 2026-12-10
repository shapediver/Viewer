/**
 * The phases of loading a viewport, in pipeline order.
 */
export enum LOADING_PHASE {
	/** Creating the session (requests to the backend). */
	SESSION = "session",
	/** Loading the output content (download and parse); done when a content item is loaded. */
	DOWNLOAD = "download",
	/** Reading the geometry data: Draco meshes, accessors and textures, including the texture downloads (glTF 2 only). */
	GEOMETRY = "geometry",
	/** Converting the glTF nodes to scene nodes (glTF 2 only). */
	SCENE = "scene",
	/** Parsing the sdTF attributes. */
	ATTRIBUTES = "attributes",
	/** Loading the environment map: one item per load of the viewport's environment map (maps of materials are not counted). */
	ENVIRONMENT = "environment",
	/** Converting the scene tree to objects of the viewport. Counted only for the first load of a hidden viewport, which converts in slices; otherwise it never appears. */
	CONVERSION = "conversion",
	/** Compiling the shaders. One item per shader program; only counted when the browser reports finished programs (KHR_parallel_shader_compile) and new programs are compiled, otherwise it never appears. */
	SHADERS = "shaders",
	/** The viewport is shown: progress 1, done = total = 1. Set right before VIEWPORT_VISIBLE and kept while the viewport stays visible. */
	FIRST_FRAME = "firstFrame",
}

/**
 * The loading progress of a viewport. The object is a snapshot that is
 * replaced on each change; read the property again or listen to
 * `LOADING_PROGRESS`.
 *
 * Which work counts: a viewport counts the work of the sessions it shows. It
 * skips sessions whose `excludeViewports` contains it. With
 * `VISIBILITY_MODE.SESSIONS` it counts only its `visibilitySessionIds`. The
 * environment map and the shaders of the viewport itself always count.
 *
 * Known limits:
 * - Only the load until the viewport is shown counts; computations while it
 *   is shown do not change the value.
 * - Work that started before the viewport was created is not counted
 *   reliably (the value can run ahead). The same goes for the work of a
 *   session that is closed while it still loads: viewports that filtered it
 *   out count it again, because its id is unknown then.
 * - The value is 1 as soon as the viewport is shown, also when sessions are
 *   still loading (`INSTANT`, `MANUAL` with an early `show = true`,
 *   `VISIBILITY_MODE.SESSION` with `sessionSettingsMode` `NONE`).
 * - When a load cycle gets no download at all (the session loaded before the
 *   viewport existed, `loadOutputs: false`, a re-hide without a new load),
 *   the value stays low (only the environment map and shaders move it) and
 *   jumps to 1 when the viewport is shown.
 * - `conversion` only counts for a first load that converts in slices (a
 *   hidden viewport with a large scene), and `shaders` only counts when the
 *   browser reports finished programs and new programs are compiled.
 */
export interface ILoadingProgress {
	/**
	 * The overall progress between 0 and 1. It never goes down within one
	 * load and is 1 only when the viewport becomes visible.
	 */
	readonly progress: number;
	/**
	 * The earliest phase in pipeline order that still has open work. While
	 * loaded content is parsed, this is `geometry`, `scene` or `attributes`
	 * rather than `download`. When no phase has open work, the phase that
	 * most recently got new work, with `done` equal to `total`.
	 */
	readonly phase: LOADING_PHASE;
	/** The number of work items done in the current phase, summed over all counted sessions, files and the viewport's own work. */
	readonly done: number;
	/** The number of work items known so far in the current phase, summed over all counted sessions, files and the viewport's own work; it can grow while the phase runs. 0 while nothing is known yet (at the start of a load, phase `session`). */
	readonly total: number;
}
