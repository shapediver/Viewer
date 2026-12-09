import {
	BUSY_MODE_DISPLAY,
	LOADING_PROGRESS_DISPLAY,
	SPINNER_POSITIONING,
} from "@shapediver/viewer.shared.types";
import {
	clampProgress,
	DEFAULT_LOADING_STATUS_LABELS,
	formatLoadingStatus,
	LoadingOverlay,
	type RenderingBranding,
} from "../src/managers/LoadingOverlay";

describe("clampProgress", () => {
	it("keeps values inside 0..1", () => {
		expect(clampProgress(0.4)).toBe(0.4);
	});

	it("clamps values outside 0..1", () => {
		expect(clampProgress(-1)).toBe(0);
		expect(clampProgress(2)).toBe(1);
	});

	it("turns NaN into 0", () => {
		expect(clampProgress(NaN)).toBe(0);
	});
});

describe("formatLoadingStatus", () => {
	it("uses the default label and replaces done and total", () => {
		expect(formatLoadingStatus("attributes", 3, 12)).toBe(
			"Loading attributes 3/12",
		);
	});

	it("prefers a custom label", () => {
		expect(
			formatLoadingStatus("attributes", 3, 12, {
				attributes: "Lade {done} von {total} ({done})",
			}),
		).toBe("Lade 3 von 12 (3)");
	});

	it("cuts at the first placeholder when total is not positive", () => {
		expect(formatLoadingStatus("download", 0, 0)).toBe("Loading model");
		expect(formatLoadingStatus("download", 1, undefined)).toBe(
			"Loading model",
		);
	});

	it("keeps labels without placeholders", () => {
		expect(formatLoadingStatus("session", 1, 2)).toBe("Connecting");
	});

	it("returns an empty string for unknown or missing phases", () => {
		expect(formatLoadingStatus("unknown", 1, 2)).toBe("");
		expect(formatLoadingStatus(undefined, 1, 2)).toBe("");
	});

	it("has a default label for every phase", () => {
		expect(Object.keys(DEFAULT_LOADING_STATUS_LABELS).sort()).toEqual([
			"attributes",
			"conversion",
			"download",
			"environment",
			"geometry",
			"scene",
			"session",
			"shaders",
		]);
	});
});

describe("formatLoadingStatus overrides", () => {
	it("hides a phase with an empty string", () => {
		expect(formatLoadingStatus("session", 1, 2, {session: ""})).toBe("");
	});

	it("cuts custom labels at the first placeholder without total", () => {
		const labels = {
			files: "{done} of {total} files",
			files2: "Files: {done}/{total}",
		};
		expect(formatLoadingStatus("files", 1, undefined, labels)).toBe("");
		expect(formatLoadingStatus("files2", 1, undefined, labels)).toBe(
			"Files:",
		);
	});

	it("uses 0 for a missing done", () => {
		expect(formatLoadingStatus("attributes", undefined, 12)).toBe(
			"Loading attributes 0/12",
		);
	});

	it("supports phases without a default label", () => {
		expect(
			formatLoadingStatus("custom", 1, 2, {custom: "C {done}/{total}"}),
		).toBe("C 1/2");
	});

	it("falls back to the default for a non-string override", () => {
		expect(
			formatLoadingStatus("session", 1, 2, {
				session: 5 as unknown as string,
			}),
		).toBe("Connecting");
	});
});

// A minimal fake DOM that records what the overlay does.
class FakeElement {
	public children: FakeElement[] = [];
	public classes: string[] = [];
	public attributes: {[name: string]: string} = {};
	public style = {setProperty: jest.fn()} as {
		setProperty: jest.Mock;
		[name: string]: any;
	};
	public src = "";
	public textSets = 0;
	private _text = "";

	constructor(public tag: string) {}

	public get classList() {
		return {add: (...c: string[]) => this.classes.push(...c)};
	}

	public get textContent(): string {
		return this._text;
	}

	public set textContent(value: string) {
		this._text = value;
		this.textSets++;
	}

	public appendChild(child: FakeElement) {
		this.children.push(child);
	}

	public setAttribute(name: string, value: string) {
		this.attributes[name] = value;
	}
}

const branding = (
	overrides: Partial<RenderingBranding> = {},
): RenderingBranding => ({
	logo: "logo.png",
	backgroundColor: "#000",
	busyModeSpinner: "spinner.svg",
	busyModeDisplay: BUSY_MODE_DISPLAY.SPINNER,
	spinnerPositioning: SPINNER_POSITIONING.BOTTOM_RIGHT,
	loadingProgressDisplay: LOADING_PROGRESS_DISPLAY.NONE,
	loadingStatusText: false,
	loadingStatusLabels: {},
	...overrides,
});

describe("LoadingOverlay", () => {
	const g = globalThis as unknown as {document?: unknown; Image?: unknown};
	let savedDocument: unknown;
	let savedImage: unknown;

	beforeEach(() => {
		savedDocument = g.document;
		savedImage = g.Image;
		g.document = {createElement: (tag: string) => new FakeElement(tag)};
		g.Image = class extends FakeElement {
			constructor() {
				super("img");
			}
		};
	});

	afterEach(() => {
		g.document = savedDocument;
		g.Image = savedImage;
	});

	const create = (overrides: Partial<RenderingBranding> = {}) => {
		const container = new FakeElement("div");
		const overlay = new LoadingOverlay(
			container as unknown as HTMLDivElement,
			branding(overrides),
		);
		return {container, overlay};
	};

	it("keeps the old DOM for NONE", () => {
		const {container, overlay} = create();
		expect(container.children).toHaveLength(1);
		const img = container.children[0];
		expect(img.tag).toBe("img");
		expect(img.classes).toEqual(["sdv-logo"]);
		expect(img.src).toBe("logo.png");
		expect(() => overlay.update({progress: 0.5})).not.toThrow();
		expect(container.children).toHaveLength(1);
		expect(img.style.setProperty).not.toHaveBeenCalled();
	});

	it("builds track and fill for FILL", () => {
		const {container, overlay} = create({
			loadingProgressDisplay: LOADING_PROGRESS_DISPLAY.FILL,
		});
		expect(container.children).toHaveLength(1);
		const wrapper = container.children[0];
		expect(wrapper.classes).toEqual([
			"sdv-logo-progress",
			"sdv-logo-breath",
		]);
		const [track, fill] = wrapper.children;
		expect(track.classes).toEqual(["sdv-logo-track"]);
		expect(track.style.opacity).toBe("0.25");
		expect(fill.classes).toEqual(["sdv-logo-fill"]);
		expect(fill.style.clipPath).toBe(
			"inset(0 calc(100% - var(--sdv-loading-progress, 0%)) 0 0)",
		);
		expect(fill.style.opacity).toBeUndefined();

		overlay.update({progress: 0.12345});
		expect(wrapper.style.setProperty).toHaveBeenCalledWith(
			"--sdv-loading-progress",
			"12.3%",
		);
		overlay.update({progress: 2});
		expect(wrapper.style.setProperty).toHaveBeenCalledWith(
			"--sdv-loading-progress",
			"100%",
		);
		overlay.update({progress: NaN});
		expect(wrapper.style.setProperty).toHaveBeenCalledWith(
			"--sdv-loading-progress",
			"0%",
		);
	});

	it("uses the opacity variable for OPACITY", () => {
		const {container, overlay} = create({
			loadingProgressDisplay: LOADING_PROGRESS_DISPLAY.OPACITY,
		});
		const wrapper = container.children[0];
		const fill = wrapper.children[1];
		expect(fill.style.opacity).toContain("--sdv-loading-progress-opacity");
		expect(fill.style.clipPath).toBeUndefined();
		overlay.update({progress: 0.5});
		expect(wrapper.style.setProperty).toHaveBeenCalledWith(
			"--sdv-loading-progress-opacity",
			"0.5",
		);
	});

	it("only touches the DOM on change", () => {
		const {container, overlay} = create({
			loadingProgressDisplay: LOADING_PROGRESS_DISPLAY.FILL,
			loadingStatusText: true,
		});
		const wrapper = container.children[0];
		const status = container.children[1];
		const update = (done: number, progress = 0.5) =>
			overlay.update({progress, phase: "download", done, total: 4});

		update(1);
		const calls = wrapper.style.setProperty.mock.calls.length;
		expect(status.textSets).toBe(1);
		expect(status.textContent).toBe("Loading model 1/4");

		update(1);
		update(1, 0.50001);
		expect(wrapper.style.setProperty.mock.calls).toHaveLength(calls);
		expect(status.textSets).toBe(1);

		update(2);
		expect(wrapper.style.setProperty.mock.calls).toHaveLength(calls);
		expect(status.textSets).toBe(2);
		expect(status.textContent).toBe("Loading model 2/4");
	});

	it("builds the status line without a logo", () => {
		const {container, overlay} = create({
			logo: null,
			loadingStatusText: true,
			loadingStatusColor: "#f00",
			loadingStatusLabels: {session: "Hi"},
		});
		expect(container.children).toHaveLength(1);
		const status = container.children[0];
		expect(status.tag).toBe("div");
		expect(status.classes).toEqual(["sdv-loading-status"]);
		expect(status.attributes.role).toBe("status");
		expect(status.attributes["aria-live"]).toBe("polite");
		expect(status.style.color).toBe("#f00");
		overlay.update({progress: 0, phase: "session"});
		expect(status.textContent).toBe("Hi");
	});
});
