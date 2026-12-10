import * as THREE from "three";

/**
 * SS-10786: whether the viewer can wait for programs that the driver links in
 * the background (KHR_parallel_shader_compile).
 *
 * The viewport (SS-10384) and the environment map prefilter (SS-10619) wait
 * until every new program reports COMPLETION_STATUS_KHR. A driver that never
 * reports it would keep the viewport hidden forever. So:
 * - a tiny probe program is linked when the renderer is created. Every check
 *   of a wait also reads the probe, until it is ready. If it is still not
 *   ready after {@link PARALLEL_COMPILE_PROBE_AGE}, the status counts as
 *   unreliable;
 * - every wait ends after {@link PARALLEL_COMPILE_WAIT_LIMIT}. That ends only
 *   that wait: three.js links what is left on first use, and later waits
 *   still wait in the background (SS-10836).
 * With an unreliable status nothing waits any more: three.js links each
 * program on its first use, as without the extension. The status is kept per
 * renderer.
 *
 * Time is counted from check to check, and a gap between two checks counts
 * as {@link PARALLEL_COMPILE_MAX_GAP} at most. A page that slept, a hidden tab
 * or a fake clock that jumps forward (the performance tests) does not use up
 * the time of a wait.
 */

/** The longest wait for programs that are still linking, in milliseconds. */
export const PARALLEL_COMPILE_WAIT_LIMIT = 5000;

/**
 * How long the probe program may take to link before the status counts as
 * unreliable, in milliseconds.
 */
export const PARALLEL_COMPILE_PROBE_AGE = 1000;

/** The most that one gap between two checks counts, in milliseconds. */
export const PARALLEL_COMPILE_MAX_GAP = 250;

const EXTENSION = "KHR_parallel_shader_compile";

/** Valid in GLSL ES 1.00 and so in WebGL 1 and 2. */
const PROBE_VERTEX_SHADER = "void main() { gl_Position = vec4(0.0); }";
const PROBE_FRAGMENT_SHADER =
	"precision mediump float;\nvoid main() { gl_FragColor = vec4(1.0); }";

type Warn = (message: string) => void;

/**
 * Time spent in a wait, counted from check to check with each gap capped at
 * {@link PARALLEL_COMPILE_MAX_GAP}.
 */
class WaitClock {
	private _last = performance.now();
	private _waited = 0;

	/** Counts the time since the last check and returns the total. */
	public tick(): number {
		const now = performance.now();
		this._waited += Math.min(
			Math.max(now - this._last, 0),
			PARALLEL_COMPILE_MAX_GAP,
		);
		this._last = now;
		return this._waited;
	}
}

interface IParallelCompileState {
	/** The probe program, until it is ready or the context was lost. */
	probe: WebGLProgram | null;
	/** The time the probe has been waited for. */
	probeClock: WaitClock | null;
	/** false once the driver did not report a finished program in time */
	reliable: boolean;
	/** Where the warning goes. */
	warn: Warn;
}

const states = new WeakMap<THREE.WebGLRenderer, IParallelCompileState>();

function completionStatus(renderer: THREE.WebGLRenderer): number | null {
	if (!renderer.extensions.has(EXTENSION)) return null;
	const extension = renderer.extensions.get(EXTENSION) as {
		COMPLETION_STATUS_KHR?: number;
	} | null;
	return extension?.COMPLETION_STATUS_KHR ?? null;
}

function state(renderer: THREE.WebGLRenderer): IParallelCompileState {
	let current = states.get(renderer);
	if (!current) {
		current = {
			probe: null,
			probeClock: null,
			reliable: true,
			warn: (message) => console.warn(message),
		};
		states.set(renderer, current);
	}
	return current;
}

/**
 * Link the probe program. Call once, right after the renderer is created.
 * Without the extension nothing is linked.
 *
 * @param warn where the warning goes when the status turns out unreliable
 */
export function startParallelCompileProbe(
	renderer: THREE.WebGLRenderer,
	warn?: Warn,
): void {
	const current = state(renderer);
	if (warn) current.warn = warn;
	// an unreliable status never reads the probe again: don't link one
	if (
		completionStatus(renderer) === null ||
		current.probe ||
		!current.reliable
	)
		return;
	try {
		const gl = renderer.getContext();
		const program = gl.createProgram();
		const vertex = gl.createShader(gl.VERTEX_SHADER);
		const fragment = gl.createShader(gl.FRAGMENT_SHADER);
		if (!program || !vertex || !fragment) return;
		gl.shaderSource(vertex, PROBE_VERTEX_SHADER);
		gl.shaderSource(fragment, PROBE_FRAGMENT_SHADER);
		gl.compileShader(vertex);
		gl.compileShader(fragment);
		gl.attachShader(program, vertex);
		gl.attachShader(program, fragment);
		gl.linkProgram(program);
		// the shaders go with the program
		gl.deleteShader(vertex);
		gl.deleteShader(fragment);
		// send the link to the driver now, not with the next draw
		gl.flush();
		current.probe = program;
		current.probeClock = new WaitClock();
	} catch {
		// no probe: the waits end by their time limit
	}
}

/**
 * Forget the probe without reading it. Call when the WebGL context is lost:
 * a program of the lost context never reports ready.
 */
export function dropParallelCompileProbe(renderer: THREE.WebGLRenderer): void {
	const current = states.get(renderer);
	if (!current) return;
	current.probe = null;
	current.probeClock = null;
}

/** Stop waiting for programs on this renderer from now on. Warns once. */
function markUnreliable(renderer: THREE.WebGLRenderer, reason: string): void {
	const current = state(renderer);
	if (!current.reliable) return;
	current.reliable = false;
	current.warn(
		`The graphics driver did not report finished shader programs (${reason}). Programs are linked when they are first drawn instead.`,
	);
}

/**
 * Whether a wait for programs that link in the background can go on: the
 * extension exists and its status was not found unreliable. Reads the probe
 * while it is not ready; call it on every check of a wait.
 */
export function canWaitForParallelCompile(
	renderer: THREE.WebGLRenderer,
): boolean {
	const status = completionStatus(renderer);
	if (status === null) return false;
	const current = state(renderer);
	if (!current.reliable) return false;

	const probe = current.probe;
	if (!probe || !current.probeClock) return true;
	const gl = renderer.getContext();
	// a lost context reports no program as ready; the probe is dropped then
	if (gl.isContextLost()) return true;
	if (gl.getProgramParameter(probe, status) === true) {
		gl.deleteProgram(probe);
		current.probe = null;
		current.probeClock = null;
		return true;
	}
	if (current.probeClock.tick() < PARALLEL_COMPILE_PROBE_AGE) return true;
	gl.deleteProgram(probe);
	current.probe = null;
	current.probeClock = null;
	markUnreliable(
		renderer,
		`a test program was not ready after ${PARALLEL_COMPILE_PROBE_AGE} ms`,
	);
	return false;
}

/**
 * A wait for programs that link in the background. Started when the wait
 * starts, checked on every check of the wait.
 */
export class ParallelCompileWait {
	private readonly _clock = new WaitClock();

	constructor(private readonly _renderer: THREE.WebGLRenderer) {}

	/**
	 * Whether the wait has to end now: the status is unreliable, or the wait
	 * ran longer than {@link PARALLEL_COMPILE_WAIT_LIMIT}. The limit ends only
	 * this wait (SS-10836): later waits still wait in the background.
	 */
	public expired(): boolean {
		if (!canWaitForParallelCompile(this._renderer)) return true;
		return this._clock.tick() >= PARALLEL_COMPILE_WAIT_LIMIT;
	}
}
