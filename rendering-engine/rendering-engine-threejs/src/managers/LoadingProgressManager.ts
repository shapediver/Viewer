import {
	EVENTTYPE_VIEWPORT,
	LoadingProgressReporter,
	LoadingProgressTracker,
} from "@shapediver/viewer.shared.services";
import {
	type ILoadingProgress,
	type IViewportLoadingProgressEvent,
	type LOADING_PHASE,
	VISIBILITY_MODE,
} from "@shapediver/viewer.shared.types";

/** The part of the event engine that the manager needs. */
interface ILoadingProgressEmitter {
	emitEvent(type: string, event: IViewportLoadingProgressEvent): void;
}

/** The part of a session that decides whether a viewport counts its work. */
interface ICountedSession {
	readonly excludeViewports: string[];
	readonly id: string;
	readonly sessionId?: string;
}

/**
 * Whether the work of a session counts to the loading progress of a viewport.
 * The reports carry the id of the session engine, or the id of the session at
 * the backend (the loaders of the download, geometry, scene and attributes).
 * Call it at report time: a session can be created later.
 *
 * - No session id, or an unknown one: counts.
 * - `VISIBILITY_MODE.SESSIONS`: counts only if the engine id of the session is
 * in `visibilitySessionIds`.
 * - Otherwise: counts unless the session excludes the viewport.
 */
export function sessionCountsForViewport(
	sessionId: string | undefined,
	sessions: {[key: string]: ICountedSession | undefined},
	viewportId: string,
	visibility: VISIBILITY_MODE,
	visibilitySessionIds: string[] | undefined,
): boolean {
	if (sessionId === undefined) return true;

	const session =
		sessions[sessionId] ??
		Object.values(sessions).find((s) => s?.sessionId === sessionId);
	if (!session) return true;

	if (visibility === VISIBILITY_MODE.SESSIONS)
		return (visibilitySessionIds ?? []).includes(session.id);

	return !session.excludeViewports.includes(viewportId);
}

/**
 * SS-10802: the loading progress of one viewport. It collects the reports of
 * the loaders (`LoadingProgressReporter`) and the work of the viewport itself
 * in a {@link LoadingProgressTracker}, and sends
 * `EVENTTYPE_VIEWPORT.LOADING_PROGRESS` at most once per animation frame.
 *
 * A cycle starts with the construction and with {@link start}, and ends with
 * {@link finish}.
 */
export class LoadingProgressManager {
	// #region Properties (6)

	private _closed = false;
	private _emittedVersion = -1;
	private _frameHandle: unknown = undefined;
	private _framePending = false;
	private readonly _token: string;
	private readonly _tracker = new LoadingProgressTracker();

	// #endregion Properties (6)

	// #region Constructors (1)

	/**
	 * @param _countsSession tells whether the work of a session counts for the
	 * viewport (the argument is the id of the report, if it has one). It is
	 * called at report time. Without it, every report counts.
	 */
	constructor(
		private readonly _viewportId: string,
		private readonly _eventEngine: ILoadingProgressEmitter,
		private readonly _countsSession?: (sessionId?: string) => boolean,
	) {
		this._token = LoadingProgressReporter.instance.addListener(
			(phase, totalDelta, doneDelta, sessionId) => {
				if (this._countsSession && !this._countsSession(sessionId))
					return;
				this.addWork(phase, totalDelta, doneDelta);
			},
		);
	}

	// #endregion Constructors (1)

	// #region Public Getters And Setters (1)

	/** The current loading progress. */
	public get value(): ILoadingProgress {
		return this._tracker.value;
	}

	// #endregion Public Getters And Setters (1)

	// #region Public Methods (6)

	/**
	 * Change the counts of a phase by the given deltas.
	 */
	public addWork(
		phase: LOADING_PHASE,
		totalDelta: number,
		doneDelta: number,
	): void {
		if (this._closed) return;
		this._tracker.add(phase, totalDelta, doneDelta);
		this._scheduleEmit();
	}

	public close(): void {
		this._closed = true;
		LoadingProgressReporter.instance.removeListener(this._token);
		this._cancelFrame();
	}

	/**
	 * Complete the cycle: progress 1. The event is sent synchronously.
	 */
	public finish(): void {
		if (this._closed) return;
		this._tracker.finish();
		this._cancelFrame();
		this._emit();
	}

	/**
	 * Set the absolute counts of a phase that is tracked in the viewport.
	 * `RenderingEngine.updateInSlices` sets CONVERSION here (SS-10804), the
	 * `RenderingManager` sets SHADERS (SS-10805). A phase that is set must not
	 * also get `addWork` counts, or it counts twice.
	 */
	public set(phase: LOADING_PHASE, done: number, total: number): void {
		if (this._closed) return;
		this._tracker.set(phase, done, total);
		this._scheduleEmit();
	}

	/**
	 * Mark a phase as having no work, so it does not hold back the progress.
	 * A later total of the phase counts it again.
	 */
	public skip(phase: LOADING_PHASE): void {
		if (this._closed) return;
		this._tracker.skip(phase);
		this._scheduleEmit();
	}

	/**
	 * Start a new cycle (the viewport was hidden again).
	 */
	public start(): void {
		if (this._closed) return;
		this._tracker.reset();
		this._scheduleEmit();
	}

	/** True while a cycle is running (before {@link finish}). */
	public get active(): boolean {
		return this._tracker.active;
	}

	// #endregion Public Methods (6)

	// #region Private Methods (3)

	private _cancelFrame(): void {
		if (!this._framePending) return;
		this._framePending = false;
		if (typeof cancelAnimationFrame !== "undefined")
			cancelAnimationFrame(this._frameHandle as number);
		else clearTimeout(this._frameHandle as ReturnType<typeof setTimeout>);
	}

	private _emit(): void {
		if (this._closed) return;
		if (this._tracker.version === this._emittedVersion) return;
		this._emittedVersion = this._tracker.version;
		this._eventEngine.emitEvent(EVENTTYPE_VIEWPORT.LOADING_PROGRESS, {
			viewportId: this._viewportId,
			loadingProgress: this._tracker.value,
		});
	}

	private _scheduleEmit(): void {
		if (this._framePending || this._closed) return;
		if (this._tracker.version === this._emittedVersion) return;
		this._framePending = true;
		const callback = () => {
			this._framePending = false;
			this._emit();
		};
		this._frameHandle =
			typeof requestAnimationFrame !== "undefined"
				? requestAnimationFrame(callback)
				: setTimeout(callback, 16);
	}

	// #endregion Private Methods (3)
}

/**
 * SS-10805: the counts of the shaders phase. The total is the programs of the
 * cycle plus the estimated programs of the slices that are still pending, so
 * it is known early. The done count only has programs of the cycle, so it
 * never exceeds the total.
 */
export function shaderProgressCounts<T>(
	cyclePrograms: Iterable<T>,
	pendingKeys: number,
	isDone: (program: T) => boolean,
): {done: number; total: number} {
	let size = 0;
	let done = 0;
	for (const program of cyclePrograms) {
		size++;
		if (isDone(program)) done++;
	}

	return {done, total: size + Math.max(0, pendingKeys)};
}

/**
 * SS-10805: what to report next for the shaders phase, or `null` for nothing.
 * Within a cycle the done count never drops (the parallel compile can turn
 * unreliable between slices) and the total is never below it. A total that
 * falls to 0 after a report means the slices created no program: the phase
 * is complete. Without a report yet, a total of 0 means the phase has no work.
 */
export function shaderProgressReport(
	counts: {done: number; total: number},
	last: {done: number; total: number} | null,
): {done: number; total: number} | null {
	let {done, total} = counts;
	if (total === 0) {
		if (!last) return null;
		total = Math.max(1, last.total);
		done = total;
	}
	if (last) done = Math.max(done, last.done);
	total = Math.max(total, done);
	if (last && last.done === done && last.total === total) return null;

	return {done, total};
}
