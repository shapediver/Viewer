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
	/** Loading the environment map. */
	ENVIRONMENT = "environment",
	/** Converting the scene tree to objects of the viewport (not counted yet, so it never appears). */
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
 */
export interface ILoadingProgress {
	/**
	 * The overall progress between 0 and 1. It never goes down within one
	 * load and is 1 only when the viewport becomes visible.
	 */
	readonly progress: number;
	/**
	 * The step that runs now. While loaded content is parsed, this is
	 * `geometry`, `scene` or `attributes` rather than `download`. When nothing
	 * is open, the last phase that got work, with `done` equal to `total`.
	 */
	readonly phase: LOADING_PHASE;
	/** The number of work items done in the current phase, summed over all counted sessions and files. */
	readonly done: number;
	/** The number of work items known so far in the current phase, summed over all counted sessions and files; it can grow while the phase runs. 0 while nothing is known yet (at the start of a load, phase `session`). */
	readonly total: number;
}
