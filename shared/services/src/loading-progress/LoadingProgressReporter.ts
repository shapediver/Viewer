import {type LOADING_PHASE} from "@shapediver/viewer.shared.types";

/**
 * A listener of the {@link LoadingProgressReporter}. It receives the change of
 * the total and of the done count of a phase. One of the two deltas is 0.
 * The session id is the session that the work belongs to, if the loader knows it.
 */
export type LoadingProgressListener = (
	phase: LOADING_PHASE,
	totalDelta: number,
	doneDelta: number,
	sessionId?: string,
) => void;

/**
 * Collects the work items that loaders announce (`addTotal`) and finish
 * (`addDone`) per loading phase, and passes them on to the registered
 * listeners (the loading progress of the viewports).
 * The reports carry the id of their session (if known), so the viewports can
 * count only the sessions they show.
 */
export class LoadingProgressReporter {
	// #region Properties (3)

	private static _instance: LoadingProgressReporter;

	private readonly _listeners = new Map<string, LoadingProgressListener>();
	private _tokenCounter = 0;

	// #endregion Properties (3)

	// #region Constructors (1)

	private constructor() {}

	// #endregion Constructors (1)

	// #region Public Static Accessors (1)

	public static get instance() {
		return this._instance || (this._instance = new this());
	}

	// #endregion Public Static Accessors (1)

	// #region Public Methods (4)

	/**
	 * Register a listener.
	 *
	 * @returns the token to remove the listener again
	 */
	public addListener(listener: LoadingProgressListener): string {
		const token = `loadingProgressListener_${++this._tokenCounter}`;
		this._listeners.set(token, listener);

		return token;
	}

	/**
	 * Report finished work items of a phase.
	 */
	public addDone(
		phase: LOADING_PHASE,
		count: number = 1,
		sessionId?: string,
	): void {
		if (this._listeners.size === 0 || !(count > 0)) return;
		this._notify(phase, 0, count, sessionId);
	}

	/**
	 * Report additional work items of a phase.
	 */
	public addTotal(
		phase: LOADING_PHASE,
		count: number = 1,
		sessionId?: string,
	): void {
		if (this._listeners.size === 0 || !(count > 0)) return;
		this._notify(phase, count, 0, sessionId);
	}

	/**
	 * Remove a listener.
	 *
	 * @returns true if a listener was removed
	 */
	public removeListener(token: string): boolean {
		return this._listeners.delete(token);
	}

	// #endregion Public Methods (4)

	// #region Private Methods (1)

	private _notify(
		phase: LOADING_PHASE,
		totalDelta: number,
		doneDelta: number,
		sessionId?: string,
	): void {
		for (const listener of [...this._listeners.values()]) {
			listener(phase, totalDelta, doneDelta, sessionId);
		}
	}

	// #endregion Private Methods (1)
}
