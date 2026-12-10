import {
	BUSY_MODE_DISPLAY,
	LOADING_PROGRESS_DISPLAY,
	SPINNER_POSITIONING,
} from "@shapediver/viewer.shared.types";

/**
 * The branding options used by the rendering engine.
 */
export type RenderingBranding = {
	logo: string | null;
	backgroundColor: string;
	busyModeSpinner: string;
	busyModeDisplay: BUSY_MODE_DISPLAY;
	spinnerPositioning: SPINNER_POSITIONING;
	loadingProgressDisplay: LOADING_PROGRESS_DISPLAY;
	loadingStatusText: boolean;
	loadingStatusLabels: {[phase: string]: string};
	loadingStatusColor?: string;
};

export type LoadingProgressUpdate = {
	/** The progress between 0 and 1. */
	progress: number;
	/** The loading phase, used to look up the label of the status line. */
	phase?: string;
	/** The number of finished items of the phase. */
	done?: number;
	/** The total number of items of the phase. */
	total?: number;
};

export const DEFAULT_LOADING_STATUS_LABELS: {[phase: string]: string} = {
	session: "Connecting",
	download: "Loading model {done}/{total}",
	geometry: "Decoding geometry {done}/{total}",
	scene: "Building scene {done}/{total}",
	attributes: "Loading attributes {done}/{total}",
	environment: "Loading environment",
	conversion: "Preparing scene {done}/{total}",
	shaders: "Compiling shaders {done}/{total}",
};

/**
 * Clamp a progress value to 0..1, NaN becomes 0.
 */
export const clampProgress = (value: number): number => {
	if (typeof value !== "number" || Number.isNaN(value)) return 0;
	return Math.min(1, Math.max(0, value));
};

/**
 * Build the text of the status line. A label in `labels` overrides the default
 * label of the phase (non-string overrides are ignored). `{done}` and `{total}`
 * are replaced. If `total` is not a positive number, the label is cut before its
 * first placeholder and trimmed. A phase without a label, or with an empty
 * label, gives an empty string (the line is hidden).
 */
export const formatLoadingStatus = (
	phase: string | undefined,
	done: number | undefined,
	total: number | undefined,
	labels: {[phase: string]: string} = {},
): string => {
	if (!phase) return "";
	const custom = labels[phase];
	const label =
		typeof custom === "string"
			? custom
			: DEFAULT_LOADING_STATUS_LABELS[phase];
	if (typeof label !== "string" || !label) return "";

	if (typeof total !== "number" || !(total > 0)) {
		const indices = ["{done}", "{total}"]
			.map((p) => label.indexOf(p))
			.filter((i) => i >= 0);
		return (
			indices.length > 0 ? label.slice(0, Math.min(...indices)) : label
		).trim();
	}

	const doneText = String(typeof done === "number" ? done : 0);
	return label
		.split("{done}")
		.join(doneText)
		.split("{total}")
		.join(String(total))
		.trim();
};

/**
 * The logo overlay with the loading progress and the status line.
 */
export class LoadingOverlay {
	// #region Properties (5)

	private _lastOpacity?: string;
	private _lastProgress?: string;
	private _lastText?: string;
	private readonly _progressElement?: HTMLDivElement;
	private readonly _statusElement?: HTMLDivElement;

	// #endregion Properties (5)

	// #region Constructors (1)

	constructor(
		public readonly container: HTMLDivElement,
		private readonly _branding: RenderingBranding,
	) {
		const display = _branding.loadingProgressDisplay;
		const withProgress = display !== LOADING_PROGRESS_DISPLAY.NONE;

		if (_branding.logo) {
			if (withProgress) {
				const progress = document.createElement("div");
				progress.classList.add("sdv-logo-progress", "sdv-logo-breath");

				const track = new Image();
				track.classList.add("sdv-logo-track");
				track.style.opacity = "0.25";
				track.src = _branding.logo;

				const fill = new Image();
				fill.classList.add("sdv-logo-fill");
				if (display === LOADING_PROGRESS_DISPLAY.FILL)
					fill.style.clipPath =
						"inset(0 calc(100% - var(--sdv-loading-progress, 0%)) 0 0)";
				else
					fill.style.opacity =
						"var(--sdv-loading-progress-opacity, 0)";
				fill.src = _branding.logo;

				progress.appendChild(track);
				progress.appendChild(fill);
				container.appendChild(progress);
				this._progressElement = progress;
			} else {
				const img = new Image();
				img.classList.add("sdv-logo");
				img.src = _branding.logo;
				container.appendChild(img);
			}
		}

		if (_branding.loadingStatusText) {
			const status = document.createElement("div");
			status.classList.add("sdv-loading-status");
			status.setAttribute("aria-live", "polite");
			status.setAttribute("role", "status");
			if (_branding.loadingStatusColor)
				status.style.color = _branding.loadingStatusColor;
			container.appendChild(status);
			this._statusElement = status;
		}
	}

	// #endregion Constructors (1)

	// #region Public Methods (1)

	/**
	 * Update the progress and the status line. The DOM is only touched if the
	 * rounded progress or the text changed.
	 */
	public update(value: LoadingProgressUpdate): void {
		if (this._progressElement) {
			const progress = clampProgress(value.progress);
			const percent = Math.round(progress * 1000) / 10 + "%";
			if (percent !== this._lastProgress) {
				this._lastProgress = percent;
				this._progressElement.style.setProperty(
					"--sdv-loading-progress",
					percent,
				);
			}
			const opacity = String(Math.round(progress * 1000) / 1000);
			if (opacity !== this._lastOpacity) {
				this._lastOpacity = opacity;
				this._progressElement.style.setProperty(
					"--sdv-loading-progress-opacity",
					opacity,
				);
			}
		}

		if (this._statusElement) {
			const text = formatLoadingStatus(
				value.phase,
				value.done,
				value.total,
				{
					...this._branding.loadingStatusLabels,
				},
			);
			if (text !== this._lastText) {
				this._lastText = text;
				this._statusElement.textContent = text;
			}
		}
	}

	// #endregion Public Methods (1)
}
