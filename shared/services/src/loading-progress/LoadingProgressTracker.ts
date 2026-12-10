import {
	type ILoadingProgress,
	LOADING_PHASE,
} from "@shapediver/viewer.shared.types";

/** The phases that count to the progress, in pipeline order. */
const PIPELINE: readonly LOADING_PHASE[] = [
	LOADING_PHASE.SESSION,
	LOADING_PHASE.DOWNLOAD,
	LOADING_PHASE.GEOMETRY,
	LOADING_PHASE.SCENE,
	LOADING_PHASE.ATTRIBUTES,
	LOADING_PHASE.ENVIRONMENT,
	LOADING_PHASE.CONVERSION,
	LOADING_PHASE.SHADERS,
];

const WEIGHTS: {readonly [key: string]: number} = {
	[LOADING_PHASE.SESSION]: 5,
	[LOADING_PHASE.DOWNLOAD]: 25,
	[LOADING_PHASE.GEOMETRY]: 20,
	[LOADING_PHASE.SCENE]: 10,
	[LOADING_PHASE.ATTRIBUTES]: 10,
	[LOADING_PHASE.ENVIRONMENT]: 5,
	[LOADING_PHASE.CONVERSION]: 15,
	[LOADING_PHASE.SHADERS]: 10,
};

/** The progress stays below this value until `finish()` is called. */
const MAX_UNFINISHED_PROGRESS = 0.99;

interface IPhaseState {
	done: number;
	total: number;
	skipped: boolean;
}

/**
 * Pure logic of the loading progress of one viewport: it turns the done and
 * total counts per phase into one progress value between 0 and 1.
 *
 * The progress is the weighted share of the phases that have work, divided by
 * the weights of all phases that are not skipped. It never goes down within a
 * load cycle and stays below 1 until {@link finish} is called.
 */
export class LoadingProgressTracker {
	// #region Properties (6)

	private _active = true;
	private _lastTotalPhase?: LOADING_PHASE;
	private _phases: {[key: string]: IPhaseState} = {};
	private _progress = 0;
	// the current state as mutable fields; the frozen value is built lazily
	private _currentDone = 0;
	private _currentPhase: LOADING_PHASE = LOADING_PHASE.SESSION;
	private _currentProgress = 0;
	private _currentTotal = 0;
	private _hasState = false;
	private _value?: ILoadingProgress;
	private _version = 0;

	// #endregion Properties (6)

	// #region Constructors (1)

	constructor() {
		this.reset();
	}

	// #endregion Constructors (1)

	// #region Public Getters And Setters (3)

	/**
	 * True between {@link reset} (or the construction) and {@link finish}.
	 * Changes are ignored while the tracker is not active.
	 */
	public get active(): boolean {
		return this._active;
	}

	/**
	 * The current state. The object is built when it is read after a change
	 * and cached, so the same state always gives the same object.
	 */
	public get value(): ILoadingProgress {
		if (!this._value)
			this._value = Object.freeze({
				progress: this._currentProgress,
				phase: this._currentPhase,
				done: this._currentDone,
				total: this._currentTotal,
			});
		return this._value;
	}

	/**
	 * Counts up every time {@link value} changed. The owner can compare
	 * it with the version of its last emit.
	 */
	public get version(): number {
		return this._version;
	}

	// #endregion Public Getters And Setters (3)

	// #region Public Methods (5)

	/**
	 * Change the counts of a phase by the given deltas. The done count can
	 * only fill up to the total: done counts beyond the announced total are
	 * dropped. This is a limit, not a guarantee: a stray done (work that was
	 * announced before the viewport listened, or before a re-hide reset) can
	 * still complete newer work of the same phase early.
	 */
	public add(
		phase: LOADING_PHASE,
		totalDelta: number,
		doneDelta: number,
	): void {
		if (!this._active) return;
		const state = this._phases[phase];
		if (!state) return;

		// no Math.max/Math.min here: this runs per loader report, and the GPU budgets count those calls
		const sumTotal = state.total + (totalDelta || 0);
		const total = sumTotal > 0 ? sumTotal : 0;
		const sumDone = state.done + (doneDelta || 0);
		const done = sumDone > total ? total : sumDone > 0 ? sumDone : 0;
		if (total === state.total && done === state.done) return;

		this._apply(phase, state, done, total);
	}

	/**
	 * Complete the load cycle: progress 1, phase FIRST_FRAME with 1/1.
	 */
	public finish(): void {
		if (!this._active) return;
		this._active = false;
		this._progress = 1;
		this._setValue(1, LOADING_PHASE.FIRST_FRAME, 1, 1);
	}

	/**
	 * Start a new load cycle: all counts 0, progress 0.
	 */
	public reset(): void {
		this._active = true;
		this._progress = 0;
		this._lastTotalPhase = undefined;
		this._phases = {};
		for (const phase of PIPELINE)
			this._phases[phase] = {done: 0, total: 0, skipped: false};
		this._setValue(0, LOADING_PHASE.SESSION, 0, 0);
	}

	/**
	 * Set the absolute counts of a phase (for phases that are tracked inside
	 * of the viewport).
	 */
	public set(phase: LOADING_PHASE, done: number, total: number): void {
		if (!this._active) return;
		const state = this._phases[phase];
		if (!state) return;

		const newTotal = total > 0 ? total : 0;
		const newDone = done > 0 ? done : 0;
		if (newTotal === state.total && newDone === state.done) return;

		this._apply(phase, state, newDone, newTotal);
	}

	/**
	 * Mark a phase as having no work (while its total is 0). A later total of
	 * the phase counts it again.
	 */
	public skip(phase: LOADING_PHASE): void {
		if (!this._active) return;
		const state = this._phases[phase];
		if (!state || state.total > 0 || state.skipped) return;

		state.skipped = true;
		this._update();
	}

	// #endregion Public Methods (5)

	// #region Private Methods (4)

	private _apply(
		phase: LOADING_PHASE,
		state: IPhaseState,
		done: number,
		total: number,
	): void {
		if (total > state.total) this._lastTotalPhase = phase;
		state.done = done;
		state.total = total;
		// a phase that has work counts again
		if (total > 0) state.skipped = false;

		this._applySkipRules();
		this._update();
	}

	private _applySkipRules(): void {
		const download = this._phases[LOADING_PHASE.DOWNLOAD];
		if (download.total > 0 && download.done >= download.total) {
			for (const phase of [
				LOADING_PHASE.GEOMETRY,
				LOADING_PHASE.SCENE,
				LOADING_PHASE.ATTRIBUTES,
				LOADING_PHASE.ENVIRONMENT,
			]) {
				if (this._phases[phase].total === 0)
					this._phases[phase].skipped = true;
			}
		}

		// a viewport created after the session, or a re-hide cycle: the
		// session and download phases never get work if a later phase of the
		// load pipeline has. The viewport-local phases (environment,
		// conversion, shaders) start at the viewport creation and are no
		// evidence: they would drop the phases early.
		const loadPipeline = [
			LOADING_PHASE.SESSION,
			LOADING_PHASE.DOWNLOAD,
			LOADING_PHASE.GEOMETRY,
			LOADING_PHASE.SCENE,
			LOADING_PHASE.ATTRIBUTES,
		];
		for (const phase of [LOADING_PHASE.SESSION, LOADING_PHASE.DOWNLOAD]) {
			if (this._phases[phase].total !== 0) continue;
			const later = loadPipeline
				.slice(loadPipeline.indexOf(phase) + 1)
				.some((p) => this._phases[p].total > 0);
			if (later) this._phases[phase].skipped = true;
		}

		// the conversion is only reported for a first load in slices
		// (SS-10804); a conversion in one go never counts
		const conversion = this._phases[LOADING_PHASE.CONVERSION];
		if (conversion.total === 0) conversion.skipped = true;

		const environment = this._phases[LOADING_PHASE.ENVIRONMENT];
		if (
			environment.total === 0 &&
			(this._phases[LOADING_PHASE.SHADERS].total > 0 ||
				this._phases[LOADING_PHASE.CONVERSION].total > 0)
		)
			environment.skipped = true;
	}

	private _setValue(
		progress: number,
		phase: LOADING_PHASE,
		done: number,
		total: number,
	): void {
		if (
			this._hasState &&
			this._currentProgress === progress &&
			this._currentPhase === phase &&
			this._currentDone === done &&
			this._currentTotal === total
		)
			return;

		this._hasState = true;
		this._currentProgress = progress;
		this._currentPhase = phase;
		this._currentDone = done;
		this._currentTotal = total;
		// the frozen value is built when it is read
		this._value = undefined;
		this._version++;
	}

	private _update(): void {
		// runs per loader report: no Math.max/Math.min, the GPU budgets count those calls
		let weighted = 0;
		let weights = 0;
		for (const phase of PIPELINE) {
			const state = this._phases[phase];
			if (!state.skipped) weights += WEIGHTS[phase];
			if (state.total > 0)
				weighted +=
					(WEIGHTS[phase] *
						(state.done < state.total ? state.done : state.total)) /
					state.total;
		}

		const share = weights > 0 ? weighted / weights : 0;
		const capped =
			share < MAX_UNFINISHED_PROGRESS ? share : MAX_UNFINISHED_PROGRESS;
		if (capped > this._progress) this._progress = capped;

		// the first phase that is still working, else the last phase with work.
		// The download of a content item only completes after its parse, so
		// it gives way to a parse phase that is still working.
		const working = (phase: LOADING_PHASE) => {
			const state = this._phases[phase];
			return state.total > 0 && state.done < state.total;
		};
		let current: LOADING_PHASE | undefined;
		for (const phase of PIPELINE) {
			if (working(phase)) {
				current = phase;
				break;
			}
		}
		if (current === LOADING_PHASE.DOWNLOAD)
			current =
				[
					LOADING_PHASE.GEOMETRY,
					LOADING_PHASE.SCENE,
					LOADING_PHASE.ATTRIBUTES,
				].find(working) ?? current;
		current = current ?? this._lastTotalPhase ?? LOADING_PHASE.SESSION;
		const state = this._phases[current];

		this._setValue(
			this._progress,
			current,
			state.done < state.total ? state.done : state.total,
			state.total,
		);
	}

	// #endregion Private Methods (4)
}
