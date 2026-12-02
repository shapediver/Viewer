import {
	CONTROLS,
	differences,
	type IControl,
	type IPreset,
	PRESETS,
	type State,
	type Value,
} from "./options";

/** The width the panel takes from the canvas. */
export const PANEL_WIDTH = "21rem";

const STYLE = `
#settings-panel {
	position: absolute; top: 0; right: 0; bottom: 0; width: ${PANEL_WIDTH};
	box-sizing: border-box; overflow-y: auto; padding: 10px 12px;
	background: #1f2937; color: #e5e7eb;
	font: 12px/1.4 system-ui, sans-serif;
}
#settings-panel h1 { font-size: 14px; font-weight: 600; margin: 0 0 8px; }
#settings-panel h2 {
	font-size: 11px; font-weight: 600; text-transform: uppercase;
	letter-spacing: 0.04em; color: #9ca3af; margin: 12px 0 4px;
}
#settings-panel .buttons { display: flex; flex-wrap: wrap; gap: 4px; }
#settings-panel button {
	font: inherit; color: inherit; background: #374151; border: 1px solid #4b5563;
	border-radius: 4px; padding: 4px 8px; cursor: pointer;
}
#settings-panel button:hover { background: #4b5563; }
#settings-panel button.active { background: #2563eb; border-color: #2563eb; }
#settings-panel .presets button { flex: 1 1 45%; text-align: left; }
#settings-panel .note { color: #9ca3af; margin: 6px 0 0; }
#settings-panel details { border-top: 1px solid #374151; margin-top: 10px; }
#settings-panel summary {
	cursor: pointer; padding: 6px 0 2px; font-weight: 600; list-style-position: inside;
}
#settings-panel label.row {
	display: flex; align-items: center; justify-content: space-between;
	gap: 8px; padding: 2px 0;
}
#settings-panel label.row > span { flex: 1 1 auto; }
#settings-panel label.row.changed > span { color: #fbbf24; }
#settings-panel .why { color: #60a5fa; cursor: help; margin-left: 4px; }
#settings-panel select, #settings-panel input[type="number"] {
	font: inherit; color: #e5e7eb; background: #111827; border: 1px solid #4b5563;
	border-radius: 4px; padding: 1px 4px; width: 7.5rem; box-sizing: border-box;
	height: auto; line-height: inherit;
}
#settings-panel input[type="checkbox"] { width: 14px; height: 14px; margin: 0; }
#settings-panel input[type="color"] { width: 3rem; height: 1.4rem; padding: 0; border: 0; background: none; }
`;

export interface IPanel {
	/** Shows the given state and marks the values that differ from the preset. */
	refresh(state: State, preset: IPreset): void;
}

export const createPanel = (callbacks: {
	/** a control was changed by hand */
	onChange: (id: string, value: Value) => void;
	/** a preset button was pressed */
	onPreset: (preset: IPreset) => void;
	/** a camera button was pressed */
	onShot: (shot: string) => void;
	shots: string[];
}): IPanel => {
	const style = document.createElement("style");
	style.textContent = STYLE;
	document.head.appendChild(style);

	const panel = document.createElement("div");
	panel.id = "settings-panel";
	const element = <K extends keyof HTMLElementTagNameMap>(
		tag: K,
		parent: HTMLElement,
		text?: string,
	): HTMLElementTagNameMap[K] => {
		const e = document.createElement(tag);
		if (text !== undefined) e.textContent = text;
		parent.appendChild(e);
		return e;
	};

	element("h1", panel, "Jewelry rendering options");

	element("h2", panel, "Presets");
	const presetButtons = new Map<string, HTMLButtonElement>();
	const presetRow = element("div", panel);
	presetRow.className = "buttons presets";
	for (const preset of PRESETS) {
		const button = element("button", presetRow, preset.label);
		button.title = preset.description;
		button.dataset.preset = preset.id;
		button.addEventListener("click", () => callbacks.onPreset(preset));
		presetButtons.set(preset.id, button);
	}
	const note = element("p", panel);
	note.className = "note";

	element("h2", panel, "Camera");
	const shotRow = element("div", panel);
	shotRow.className = "buttons";
	for (const shot of callbacks.shots) {
		const button = element("button", shotRow, shot);
		button.dataset.shot = shot;
		button.addEventListener("click", () => callbacks.onShot(shot));
	}

	const rows = new Map<
		string,
		{
			row: HTMLLabelElement;
			input: HTMLInputElement | HTMLSelectElement;
			why: HTMLSpanElement;
		}
	>();
	const groups = new Map<string, HTMLElement>();
	const addControl = (control: IControl) => {
		let group = groups.get(control.group);
		if (!group) {
			group = element("details", panel);
			(<HTMLDetailsElement>group).open = true;
			element("summary", group, control.group);
			groups.set(control.group, group);
		}
		const row = element("label", group);
		row.className = "row";
		if (control.hint) row.title = control.hint;
		const label = element(
			"span",
			row,
			control.reload ? `${control.label} (reloads)` : control.label,
		);
		const why = element("span", label, "ⓘ");
		why.className = "why";

		let input: HTMLInputElement | HTMLSelectElement;
		let read: () => Value | undefined;
		if (control.kind === "select") {
			const select = element("select", row);
			for (const option of control.options ?? [])
				element("option", select, String(option)).value =
					String(option);
			read = () =>
				control.options?.find((o) => String(o) === select.value) ??
				// a .hdr address given as URL parameter
				select.value;
			input = select;
		} else {
			const field = element("input", row);
			if (control.kind === "boolean") {
				field.type = "checkbox";
				read = () => field.checked;
			} else if (control.kind === "color") {
				field.type = "color";
				read = () => field.value;
			} else {
				field.type = "number";
				if (control.min !== undefined) field.min = String(control.min);
				if (control.max !== undefined) field.max = String(control.max);
				if (control.step !== undefined)
					field.step = String(control.step);
				// kept inside the range of the control
				read = () =>
					field.value !== "" && Number.isFinite(field.valueAsNumber)
						? Math.min(
								control.max ?? Infinity,
								Math.max(
									control.min ?? -Infinity,
									field.valueAsNumber,
								),
							)
						: undefined;
			}
			input = field;
		}
		input.dataset.control = control.id;
		input.addEventListener("change", () => {
			const value = read();
			if (value !== undefined) callbacks.onChange(control.id, value);
			// an empty or invalid number: show the value that is in use again
			else input.value = input.dataset.value ?? "";
		});
		rows.set(control.id, {row, input, why});
	};
	CONTROLS.forEach(addControl);

	document.body.appendChild(panel);

	return {
		refresh: (state, preset) => {
			const changed = differences(state, preset);
			const changedInPreset = changed.filter(
				(id) => CONTROLS.find((c) => c.id === id)?.preset !== false,
			);
			for (const [id, button] of presetButtons)
				button.classList.toggle(
					"active",
					id === preset.id && changedInPreset.length === 0,
				);
			note.textContent =
				changedInPreset.length === 0
					? preset.description
					: `${preset.label}, with ${changedInPreset.length} value${
							changedInPreset.length === 1 ? "" : "s"
						} changed by hand (yellow).`;

			for (const control of CONTROLS) {
				const {row, input, why} = rows.get(control.id)!;
				const value = state[control.id];
				if (input instanceof HTMLSelectElement) {
					// a .hdr address given as URL parameter gets its own entry
					const text = String(value);
					if (
						!Array.from(input.options).some((o) => o.value === text)
					) {
						const option = document.createElement("option");
						option.value = text;
						option.textContent = "custom .hdr";
						input.appendChild(option);
					}
					input.value = text;
				} else if (input.type === "checkbox") {
					input.checked = value === true;
				} else {
					input.value = String(value);
					input.dataset.value = String(value);
				}
				row.classList.toggle(
					"changed",
					control.preset !== false && changed.includes(control.id),
				);
				// why the preset differs from "Reference matching" here
				const reason = preset.reasons[control.id];
				why.style.display = reason ? "" : "none";
				why.title = reason ?? "";
			}
		},
	};
};
