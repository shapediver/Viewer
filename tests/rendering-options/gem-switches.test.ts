import {expect} from "@playwright/test";

import {ASSET_HOST, STUDIO_HDR_URL, collectErrors, test} from "./scene";

/**
 * Adds helpers to the page:
 * - `setGemEnvironmentMap(url, base, name, mask)` sets the gem map and waits
 *   for the TASK_END of its loading task (it throws after 20 seconds without
 *   one), then renders and captures until the pixels of `mask` differ from
 *   capture `base` and two captures in a row are identical; the stable image is
 *   kept as `name`. It throws if that never happens.
 * - `settle(name, mask)` captures until two captures in a row are identical
 *   (for changes that reload several maps), the stable image is kept as `name`.
 * - `gemState()` and `restoreGemState(state)` keep and restore the viewport
 *   rotation, the orientation and the filtering, and reset the gem map and
 *   its rotation, so that one failing test does not break the next.
 */
const installGemMapHelper = () => {
	const w = <any>window;
	w.setGemEnvironmentMap = async (
		url: string,
		base: string,
		name: string,
		mask: string,
	) => {
		let timer: any;
		await Promise.race([
			w.reloadingEnvironment(() => {
				w.viewer.gemEnvironmentMap = url;
			}),
			new Promise((_, reject) => {
				timer = setTimeout(
					() => reject(new Error("the gem map task did not end")),
					20000,
				);
			}),
		]);
		clearTimeout(timer);
		return w.settleChanged(base, name, mask);
	};
	w.settleChanged = async (base: string, name: string, mask: string) => {
		let changed = false;
		for (let i = 0; i < 100; i++) {
			await w.capture(name);
			if (!changed) {
				changed = w.compare(base, name, mask).max > 0;
				continue;
			}
			await w.capture(`${name} next`);
			if (w.compare(name, `${name} next`, mask).max === 0) return i;
		}
		throw new Error(
			changed
				? "the gem map did not settle"
				: "the stones did not change after setting the gem map",
		);
	};
	/**
	 * Applies the current settings of the viewport with another gem map and
	 * rotation, for the given sections only (nothing else changes). Waits for the
	 * gem map task to end if there is a gem map.
	 */
	w.applyGemSettings = async (
		sections: object,
		map: string | null,
		rotation: object,
	) => {
		const viewer = w.viewer;
		const settings = JSON.parse(
			JSON.stringify(viewer.getViewportSettings()),
		);
		// TODO: drop once the @shapediver/viewer.settings pin includes settings 7.2
		settings.settings_version = "7.1";
		settings.material.gemEnvironmentMap = map;
		settings.material.gemEnvironmentMapRotation = rotation;
		// without a map no task ends, so nothing may wait for (or listen to) one
		if (map === null) {
			await viewer.applyViewportSettings(settings, sections);
			return;
		}
		let applying: Promise<void> | undefined;
		const loading = w.reloadingEnvironment(() => {
			applying = viewer.applyViewportSettings(settings, sections);
		});
		await applying;
		await loading;
	};
	/**
	 * Records the events of the environment map loading tasks in order. `until`
	 * resolves when `condition` holds (checked after every event), it throws
	 * after 20 seconds. `stop` removes the listeners.
	 */
	w.trackEnvironmentTasks = () => {
		const SDV = w.SDV;
		const events: {kind: "start" | "end" | "cancel"; id: string}[] = [];
		const waiting: (() => void)[] = [];
		const tokens = (
			[
				["start", SDV.EVENTTYPE.TASK.TASK_START],
				["end", SDV.EVENTTYPE.TASK.TASK_END],
				["cancel", SDV.EVENTTYPE.TASK.TASK_CANCEL],
			] as const
		).map(([kind, type]) =>
			SDV.addListener(type, (e: any) => {
				if (e.type !== SDV.TASK_TYPE.ENVIRONMENT_MAP_LOADING) return;
				events.push({kind, id: e.id});
				waiting.slice().forEach((check) => check());
			}),
		);
		return {
			events,
			until: (condition: () => boolean, what: string) =>
				new Promise<void>((resolve, reject) => {
					const timer = setTimeout(
						() => reject(new Error(`timeout: ${what}`)),
						20000,
					);
					const check = () => {
						if (!condition()) return;
						clearTimeout(timer);
						waiting.splice(waiting.indexOf(check), 1);
						resolve();
					};
					waiting.push(check);
					check();
				}),
			stop: () => tokens.forEach((token) => SDV.removeListener(token)),
		};
	};
	/** The settings without the gem map and its rotation, as text. */
	w.settingsWithoutGemMap = () => {
		const settings = JSON.parse(
			JSON.stringify(w.viewer.getViewportSettings()),
		);
		delete settings.material.gemEnvironmentMap;
		delete settings.material.gemEnvironmentMapRotation;
		return JSON.stringify(settings);
	};
	w.settle = async (name: string, mask: string) => {
		for (let i = 0; i < 100; i++) {
			await w.capture(name);
			await w.capture(`${name} next`);
			if (w.compare(name, `${name} next`, mask).max === 0) return i;
		}
		throw new Error("the image did not settle");
	};
	w.gemState = () => ({
		rotation: Array.from(w.viewer.environmentMapRotation),
		orientation: w.viewer.environmentMapOrientation,
		filtering: w.viewer.environmentMapFiltering,
		resolution: w.viewer.environmentMapResolution,
	});
	w.restoreGemState = async (state: any) => {
		const viewer = w.viewer;
		viewer.gemEnvironmentMap = undefined;
		viewer.gemEnvironmentMapRotation = [0, 0, 0, 1];
		if (viewer.environmentMapResolution !== state.resolution)
			await w.reloadingEnvironment(() => {
				viewer.environmentMapResolution = state.resolution;
			});
		viewer.environmentMapRotation = state.rotation;
		viewer.environmentMapOrientation = state.orientation;
		if (viewer.environmentMapFiltering !== state.filtering)
			await w.reloadingEnvironment(() => {
				viewer.environmentMapFiltering = state.filtering;
			});
		await w.show("all");
	};
};

/**
 * The gem switches of SS-10469 that had no test of their look (SS-10503):
 * `physicalGemDispersion`, `physicalGemFresnel`, `gemEnvironmentMapIntensity`,
 * `gemLighting` and `gemClampColor`. For each, the default set explicitly and
 * switching back leave the stones bit-identical, the new value changes them.
 * Pixels are compared inside the page, see `scene.ts`.
 */

test.describe("gem switches", () => {
	// one page per worker, the tests run in order and restore what they change
	test.describe.configure({mode: "default"});

	const cases = [
		{option: "physicalGemDispersion", defaultValue: false, value: true},
		{option: "physicalGemFresnel", defaultValue: false, value: true},
		{option: "gemEnvironmentMapIntensity", defaultValue: 1, value: 2},
	];
	for (const {option, defaultValue, value} of cases)
		test(`${option}: ${JSON.stringify(value)} changes the stones, ${JSON.stringify(defaultValue)} is the default and stays unchanged`, async ({
			scenePage,
		}) => {
			const errors = collectErrors(scenePage);
			const result = await scenePage.evaluate(
				({option, defaultValue, value}) =>
					(async () => {
						const w = <any>window;
						const viewer = w.viewer;
						const before = viewer[option];
						await w.show("gem");
						await w.capture("default");
						w.mask("gem", "default");
						viewer[option] = defaultValue;
						await w.capture("explicit");
						viewer[option] = value;
						await w.capture("changed");
						viewer[option] = defaultValue;
						await w.capture("back");
						await w.show("all");
						return {
							before,
							explicit: w.compare("default", "explicit", "gem"),
							changed: w.compare("default", "changed", "gem"),
							back: w.compare("default", "back", "gem"),
						};
					})(),
				{option, defaultValue, value},
			);
			test.info().annotations.push({
				type: "measured",
				description: JSON.stringify(result),
			});

			expect(result.before).toBe(defaultValue);
			expect(result.explicit.count).toBeGreaterThan(5000);
			expect(result.explicit.max).toBe(0);
			expect(result.back.max).toBe(0);
			expect(result.changed.mad).toBeGreaterThan(1);
			expect(errors).toEqual([]);
		});

	test("gemEnvironmentMapIntensity brightens the stones only, not the metal", async ({
		scenePage,
	}) => {
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const viewer = w.viewer;
			await w.show("gem");
			await w.capture("gem 1");
			w.mask("gem", "gem 1");
			viewer.gemEnvironmentMapIntensity = 2;
			await w.capture("gem 2");
			await w.show("metal");
			await w.capture("metal 2");
			w.mask("metal", "metal 2");
			viewer.gemEnvironmentMapIntensity = 1;
			await w.capture("metal 1");
			await w.show("all");
			return {
				gem: w.compare("gem 1", "gem 2", "gem"),
				metal: w.compare("metal 1", "metal 2", "metal"),
			};
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.gem.meanB).toBeGreaterThan(result.gem.meanA + 2);
		expect(result.metal.count).toBeGreaterThan(5000);
		expect(result.metal.max).toBe(0);
	});

	test("gemLighting environment: the stones ignore scene lights, all is the default and uses them", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const viewer = w.viewer;
			const defaultValue = viewer.gemLighting;
			const ownScene = !viewer.lightScene;
			const lightScene =
				viewer.lightScene ?? viewer.createLightScene({standard: false});
			// a strong red light from the camera side
			const light = lightScene.addDirectionalLight({
				color: "#ff0000",
				intensity: 0,
				direction: [0.3, 1, -1],
			});
			await w.show("gem");
			const lit: {[mode: string]: object} = {};
			for (const mode of ["all", "environment"]) {
				viewer.gemLighting = mode;
				light.intensity = 0;
				await w.capture(`${mode} dark`);
				w.mask(mode, `${mode} dark`);
				light.intensity = 3;
				await w.capture(`${mode} lit`);
				lit[mode] = w.compare(`${mode} dark`, `${mode} lit`, mode);
			}
			viewer.gemLighting = defaultValue;
			lightScene.removeLight(light.id);
			if (ownScene) viewer.removeLightScene(lightScene.id);
			await w.show("all");
			return {defaultValue, lit};
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.defaultValue).toBe("all");
		expect((<any>result.lit.all).mad).toBeGreaterThan(1);
		expect((<any>result.lit.environment).count).toBeGreaterThan(5000);
		expect((<any>result.lit.environment).max).toBe(0);
		expect(errors).toEqual([]);
	});

	test("gemClampColor false: the highlights of the stones pass 1 without effects", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const viewer = w.viewer;
			const toneMapping = viewer.toneMapping;
			const exposure = viewer.toneMappingExposure;
			// at half exposure a colour clamped at 1 stays well below white,
			// unclamped highlights of 2 and more reach it
			viewer.toneMapping = "linear";
			viewer.toneMappingExposure = 0.5;
			const defaultValue = viewer.gemClampColor;
			await w.show("gem");
			await w.capture("default");
			w.mask("gem", "default");
			viewer.gemClampColor = true;
			await w.capture("true");
			viewer.gemClampColor = false;
			await w.capture("false");
			viewer.gemClampColor = true;
			await w.capture("back");
			viewer.toneMapping = toneMapping;
			viewer.toneMappingExposure = exposure;
			await w.show("all");
			return {
				defaultValue,
				explicit: w.compare("default", "true", "gem"),
				unclamped: w.compare("default", "false", "gem"),
				back: w.compare("default", "back", "gem"),
			};
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.defaultValue).toBe(true);
		expect(result.explicit.max).toBe(0);
		expect(result.back.max).toBe(0);
		// clamped at 1, half exposure: at most 0.5, sRGB 188
		expect(result.unclamped.peakA).toBeLessThanOrEqual(189);
		expect(result.unclamped.peakB).toBeGreaterThan(
			Math.max(189, result.unclamped.peakA + 40),
		);
		expect(result.unclamped.meanB).toBeGreaterThan(
			result.unclamped.meanA + 5,
		);
		expect(errors).toEqual([]);
	});

	test("gemEnvironmentMap changes the stones only, undefined is the default and restores them", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		await scenePage.evaluate(installGemMapHelper);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const viewer = w.viewer;
			const state = w.gemState();
			try {
				const before = viewer.gemEnvironmentMap;
				await w.show("gem");
				await w.capture("gem plain");
				w.mask("gem", "gem plain");
				await w.show("metal");
				await w.capture("metal plain");
				w.mask("metal", "metal plain");
				await w.show("gem");
				const tries = await w.setGemEnvironmentMap(
					"photo_studio",
					"gem plain",
					"gem mapped",
					"gem",
				);
				const after = viewer.gemEnvironmentMap;
				await w.show("metal");
				await w.capture("metal mapped");
				await w.show("gem");
				viewer.gemEnvironmentMap = undefined;
				await w.capture("gem restored");
				const unset = viewer.gemEnvironmentMap;
				return {
					before,
					after,
					unset,
					tries,
					gem: w.compare("gem plain", "gem mapped", "gem"),
					metal: w.compare("metal plain", "metal mapped", "metal"),
					restored: w.compare("gem plain", "gem restored", "gem"),
				};
			} finally {
				await w.restoreGemState(state);
			}
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.before).toBeUndefined();
		expect(result.after).toBe("photo_studio");
		expect(result.unset).toBeUndefined();
		expect(result.gem.count).toBeGreaterThan(5000);
		expect(result.gem.mad).toBeGreaterThan(1);
		expect(result.metal.count).toBeGreaterThan(5000);
		expect(result.metal.max).toBe(0);
		expect(result.restored.max).toBe(0);
		expect(errors).toEqual([]);
	});

	test("gemEnvironmentMapRotation turns the gem map only, environmentMapRotation the viewport map only", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		await scenePage.evaluate(installGemMapHelper);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const viewer = w.viewer;
			const state = w.gemState();
			try {
				const quarterTurn = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
				const identity = [0, 0, 0, 1];
				const defaultGemRotation = viewer.gemEnvironmentMapRotation;
				await w.show("gem");
				await w.capture("gem plain");
				w.mask("gem", "gem plain");
				await w.setGemEnvironmentMap(
					"photo_studio",
					"gem plain",
					"gem mapped",
					"gem",
				);
				viewer.gemEnvironmentMapRotation = quarterTurn;
				await w.capture("gem turned");
				viewer.gemEnvironmentMapRotation = identity;
				await w.capture("gem back");
				// the viewport rotation must not move the stones on the gem map
				viewer.environmentMapRotation = quarterTurn;
				await w.capture("gem viewport turned");
				viewer.environmentMapRotation = identity;
				await w.show("metal");
				await w.capture("metal 0");
				w.mask("metal", "metal 0");
				// the gem rotation must not move the metal
				viewer.gemEnvironmentMapRotation = quarterTurn;
				await w.capture("metal gem turned");
				viewer.gemEnvironmentMapRotation = identity;
				viewer.environmentMapRotation = quarterTurn;
				await w.capture("metal turned");
				return {
					defaultGemRotation,
					gemTurned: w.compare("gem mapped", "gem turned", "gem"),
					gemBack: w.compare("gem mapped", "gem back", "gem"),
					gemViewportTurned: w.compare(
						"gem mapped",
						"gem viewport turned",
						"gem",
					),
					metalGemTurned: w.compare(
						"metal 0",
						"metal gem turned",
						"metal",
					),
					metalTurned: w.compare("metal 0", "metal turned", "metal"),
				};
			} finally {
				await w.restoreGemState(state);
			}
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(Array.from(result.defaultGemRotation)).toEqual([0, 0, 0, 1]);
		expect(result.gemTurned.mad).toBeGreaterThan(1);
		expect(result.gemBack.max).toBe(0);
		expect(result.gemViewportTurned.count).toBeGreaterThan(5000);
		expect(result.gemViewportTurned.max).toBe(0);
		expect(result.metalGemTurned.count).toBeGreaterThan(5000);
		expect(result.metalGemTurned.max).toBe(0);
		expect(result.metalTurned.count).toBeGreaterThan(5000);
		expect(result.metalTurned.mad).toBeGreaterThan(1);
		expect(errors).toEqual([]);
	});

	test("gemEnvironmentMapRotation changes nothing without a gem map", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		await scenePage.evaluate(installGemMapHelper);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const viewer = w.viewer;
			const state = w.gemState();
			try {
				await w.show("gem");
				await w.capture("plain");
				w.mask("gem", "plain");
				viewer.gemEnvironmentMapRotation = [
					0,
					Math.SQRT1_2,
					0,
					Math.SQRT1_2,
				];
				await w.capture("turned");
				viewer.gemEnvironmentMapRotation = [0, 0, 0, 1];
				await w.capture("back");
				return {
					turned: w.compare("plain", "turned", "gem"),
					back: w.compare("plain", "back", "gem"),
				};
			} finally {
				await w.restoreGemState(state);
			}
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.turned.count).toBeGreaterThan(5000);
		expect(result.turned.max).toBe(0);
		expect(result.back.max).toBe(0);
		expect(errors).toEqual([]);
	});

	test("gemEnvironmentMap with a failing URL logs one error, cancels the task and keeps the applied map", async ({
		scenePage,
	}) => {
		const logged: string[] = [];
		scenePage.on("console", (message) => {
			if (message.type() === "error") logged.push(message.text());
		});
		const errors = collectErrors(scenePage);
		await scenePage.evaluate(installGemMapHelper);
		const result = await scenePage.evaluate(async (url) => {
			const w = <any>window;
			const SDV = w.SDV;
			const viewer = w.viewer;
			const state = w.gemState();
			const listeners: any[] = [];
			try {
				await w.show("gem");
				await w.capture("plain");
				w.mask("gem", "plain");
				await w.setGemEnvironmentMap(
					"photo_studio",
					"plain",
					"gem mapped",
					"gem",
				);
				// the failing load cancels its task
				// (the listeners stay until the end, to see a second cancel or an end)
				let cancelled = 0;
				let ended = 0;
				let onCancel = () => {};
				const cancelledOnce = new Promise<void>((resolve, reject) => {
					onCancel = resolve;
					setTimeout(
						() =>
							reject(
								new Error("the failing load was not cancelled"),
							),
						20000,
					);
				});
				listeners.push(
					SDV.addListener(
						SDV.EVENTTYPE.TASK.TASK_CANCEL,
						(e: any) => {
							if (
								e.type !== SDV.TASK_TYPE.ENVIRONMENT_MAP_LOADING
							)
								return;
							cancelled++;
							onCancel();
						},
					),
					SDV.addListener(SDV.EVENTTYPE.TASK.TASK_END, (e: any) => {
						if (e.type === SDV.TASK_TYPE.ENVIRONMENT_MAP_LOADING)
							ended++;
					}),
				);
				viewer.gemEnvironmentMap = url;
				await cancelledOnce;
				// the viewer falls back to the applied map
				for (let i = 0; i < 5; i++) await w.capture("after");
				const after = viewer.gemEnvironmentMap;
				return {
					after,
					cancelled,
					ended,
					stones: w.compare("gem mapped", "after", "gem"),
					changedFromPlain:
						w.compare("plain", "after", "gem").max > 0,
				};
			} finally {
				listeners.forEach((token) => SDV.removeListener(token));
				await w.restoreGemState(state);
			}
		}, `${ASSET_HOST}/missing.hdr`);
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify({...result, logged}),
		});

		// Chromium also logs the 404 of the request itself, without the URL
		const reported = logged.filter(
			(text) => !text.startsWith("Failed to load resource"),
		);
		expect(reported).toHaveLength(1);
		expect(reported[0]).toMatch(/missing\.hdr/);
		expect(result.cancelled).toBe(1);
		expect(result.ended).toBe(0);
		expect(result.changedFromPlain).toBe(true);
		expect(result.stones.count).toBeGreaterThan(5000);
		expect(result.stones.max).toBe(0);
		expect(result.after).toBe("photo_studio");
		expect(errors).toEqual([]);
	});

	test("a failing gemEnvironmentMap reloads the applied map when the filtering changed meanwhile", async ({
		scenePage,
	}) => {
		const logged: string[] = [];
		scenePage.on("console", (message) => {
			if (message.type() === "error") logged.push(message.text());
		});
		const errors = collectErrors(scenePage);
		await scenePage.evaluate(installGemMapHelper);
		const result = await scenePage.evaluate(
			async ({hdrUrl, missingUrl}) => {
				const w = <any>window;
				const viewer = w.viewer;
				const state = w.gemState();
				const tracker = w.trackEnvironmentTasks();
				try {
					await w.show("gem");
					await w.capture("plain");
					w.mask("gem", "plain");
					await w.setGemEnvironmentMap(
						"photo_studio",
						"plain",
						"built-in",
						"gem",
					);
					await w.setGemEnvironmentMap(
						hdrUrl,
						"built-in",
						"old",
						"gem",
					);
					const other =
						state.filtering === "ggx" ? "gaussian" : "ggx";
					const mark = tracker.events.length;
					// one tick: the filtering reloads the applied map, the failing map
					// replaces that load, its failure reverts to the applied map
					viewer.environmentMapFiltering = other;
					viewer.gemEnvironmentMap = missingUrl;
					await tracker.until(
						() =>
							tracker.events.some(
								(e, i) => i >= mark && e.kind === "cancel",
							),
						"the cancel of the failing load",
					);
					const cancelAt = tracker.events.findIndex(
						(e, i) => i >= mark && e.kind === "cancel",
					);
					// the revert load starts in the catch after the cancel
					await tracker.until(
						() =>
							tracker.events.some(
								(e, i) => i > cancelAt && e.kind === "start",
							),
						"the start of the revert load",
					);
					const revert = tracker.events.find(
						(e, i) => i > cancelAt && e.kind === "start",
					)!.id;
					await tracker.until(
						() =>
							tracker.events.some(
								(e) => e.kind === "end" && e.id === revert,
							),
						"the end of the revert load",
					);
					// every task that started has ended or been cancelled
					await tracker.until(() => {
						const done = new Set(
							tracker.events
								.filter((e) => e.kind !== "start")
								.map((e) => e.id),
						);
						return tracker.events
							.filter((e) => e.kind === "start")
							.every((e) => done.has(e.id));
					}, "all tasks done");
					const afterCancel = tracker.events.slice(cancelAt);
					await w.settle("reverted", "gem");
					const reverted = viewer.gemEnvironmentMap;

					// the reference: the same map, loaded directly with the new filtering
					await w.setGemEnvironmentMap(
						"photo_studio",
						"reverted",
						"other built-in",
						"gem",
					);
					await w.setGemEnvironmentMap(
						hdrUrl,
						"other built-in",
						"reference",
						"gem",
					);
					return {
						other,
						reverted,
						events: tracker.events.map((e) => e.kind),
						startsAfterCancel: afterCancel.filter(
							(e) => e.kind === "start",
						).length,
						old: w.compare("old", "reverted", "gem"),
						stones: w.compare("reference", "reverted", "gem"),
					};
				} finally {
					tracker.stop();
					await w.restoreGemState(state);
				}
			},
			{hdrUrl: STUDIO_HDR_URL, missingUrl: `${ASSET_HOST}/missing.hdr`},
		);
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify({...result, logged}),
		});

		// Chromium also logs the 404 of the request itself, without the URL
		const reported = logged.filter(
			(text) => !text.startsWith("Failed to load resource"),
		);
		expect(reported).toHaveLength(1);
		expect(reported[0]).toMatch(/missing\.hdr/);
		expect(result.reverted).toBe(STUDIO_HDR_URL);
		// the filtering changed the stones, the revert did not keep the old ones
		expect(result.old.changed).toBeGreaterThan(2000);
		expect(result.stones.count).toBeGreaterThan(5000);
		expect(result.stones.max).toBe(0);
		expect(errors).toEqual([]);
	});

	test("a gemEnvironmentMap that is unset while loading is dropped", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		await scenePage.evaluate(installGemMapHelper);
		const result = await scenePage.evaluate(async (staleMap) => {
			const w = <any>window;
			const viewer = w.viewer;
			const state = w.gemState();
			const tracker = w.trackEnvironmentTasks();
			try {
				await w.show("gem");
				await w.capture("plain");
				w.mask("gem", "plain");
				await w.setGemEnvironmentMap(
					"photo_studio",
					"plain",
					"built-in",
					"gem",
				);
				const mark = tracker.events.length;
				// one tick: the unset overtakes the load of the stale map,
				// a map that differs from the viewport map and from the start state,
				// so that a late texture of the stale load would show on the stones
				viewer.gemEnvironmentMap = staleMap;
				viewer.gemEnvironmentMap = undefined;
				await tracker.until(
					() =>
						tracker.events.some(
							(e, i) => i >= mark && e.kind === "end",
						),
					"the end of the dropped load",
				);
				await tracker.until(() => {
					const done = new Set(
						tracker.events
							.filter((e) => e.kind !== "start")
							.map((e) => e.id),
					);
					return tracker.events
						.filter((e) => e.kind === "start")
						.every((e) => done.has(e.id));
				}, "all tasks done");
				await w.settle("unset", "gem");
				const after = viewer.gemEnvironmentMap;
				const events = tracker.events.slice(mark).map((e) => e.kind);
				// the control: the same map applied normally looks different
				await w.setGemEnvironmentMap(
					staleMap,
					"unset",
					"stale map",
					"gem",
				);
				return {
					after,
					events,
					builtIn: w.compare("plain", "built-in", "gem"),
					stones: w.compare("plain", "unset", "gem"),
					control: w.compare("plain", "stale map", "gem"),
				};
			} finally {
				tracker.stop();
				await w.restoreGemState(state);
			}
		}, "jewelry_high_contrast");
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.after).toBeUndefined();
		// the dropped map would have changed the stones, so a stale load shows
		expect(result.control.changed).toBeGreaterThan(1000);
		// the applied map was a change, so that the unset is one back
		expect(result.builtIn.changed).toBeGreaterThan(1000);
		expect(result.stones.count).toBeGreaterThan(5000);
		expect(result.stones.max).toBe(0);
		expect(errors).toEqual([]);
	});

	test("gemEnvironmentMap ends its loading task", async ({scenePage}) => {
		await scenePage.evaluate(installGemMapHelper);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const SDV = w.SDV;
			const state = w.gemState();
			const counts = {start: 0, end: 0, cancel: 0};
			const tokens = (
				[
					["start", SDV.EVENTTYPE.TASK.TASK_START],
					["end", SDV.EVENTTYPE.TASK.TASK_END],
					["cancel", SDV.EVENTTYPE.TASK.TASK_CANCEL],
				] as const
			).map(([key, type]) =>
				SDV.addListener(type, (e: any) => {
					if (e.type === SDV.TASK_TYPE.ENVIRONMENT_MAP_LOADING)
						counts[key]++;
				}),
			);
			try {
				await w.show("gem");
				await w.capture("plain");
				w.mask("gem", "plain");
				// resolves on the TASK_END of the gem map, throws without one
				await w.setGemEnvironmentMap(
					"photo_studio",
					"plain",
					"gem mapped",
					"gem",
				);
				return {...counts};
			} finally {
				tokens.forEach((token) => SDV.removeListener(token));
				await w.restoreGemState(state);
			}
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.start).toBeGreaterThanOrEqual(1);
		expect(result.end).toBe(result.start);
		expect(result.cancel).toBe(0);
	});

	test("environmentMapFiltering reloads a custom .hdr gem map, switching back restores the stones", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		await scenePage.evaluate(installGemMapHelper);
		const result = await scenePage.evaluate(async (hdrUrl) => {
			const w = <any>window;
			const viewer = w.viewer;
			const state = w.gemState();
			try {
				await w.show("gem");
				await w.capture("plain");
				w.mask("gem", "plain");
				// the viewport map is the same .hdr, so "plain" is no base for it
				await w.setGemEnvironmentMap(
					"photo_studio",
					"plain",
					"built-in",
					"gem",
				);
				await w.setGemEnvironmentMap(hdrUrl, "built-in", "ggx", "gem");
				const other = state.filtering === "ggx" ? "gaussian" : "ggx";
				// the viewport map is the same .hdr, so the metal changes too and is
				// not compared here
				await w.reloadingEnvironment(() => {
					viewer.environmentMapFiltering = other;
				});
				await w.settle("other", "gem");
				await w.reloadingEnvironment(() => {
					viewer.environmentMapFiltering = state.filtering;
				});
				await w.settle("back", "gem");
				return {
					other,
					changed: w.compare("ggx", "other", "gem"),
					back: w.compare("ggx", "back", "gem"),
				};
			} finally {
				await w.restoreGemState(state);
			}
		}, STUDIO_HDR_URL);
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.changed.count).toBeGreaterThan(5000);
		expect(result.changed.changed).toBeGreaterThan(2000);
		expect(result.back.max).toBe(0);
		expect(errors).toEqual([]);
	});

	test("environmentMapResolution reloads a built-in .jpg gem map, switching back restores the stones", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		await scenePage.evaluate(installGemMapHelper);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const viewer = w.viewer;
			const state = w.gemState();
			const tracker = w.trackEnvironmentTasks();
			try {
				// the viewport map (a custom .hdr) and the gem map both load again
				const setResolution = async (value: string) => {
					const mark = tracker.events.length;
					viewer.environmentMapResolution = value;
					await tracker.until(() => {
						const after = tracker.events.slice(mark);
						const started = after
							.filter((e) => e.kind === "start")
							.map((e) => e.id);
						const done = new Set(
							after
								.filter((e) => e.kind !== "start")
								.map((e) => e.id),
						);
						return (
							started.length >= 2 &&
							started.every((id) => done.has(id))
						);
					}, `both maps loaded with resolution ${value}`);
					return tracker.events.slice(mark).map((e) => e.kind);
				};
				await w.show("metal");
				await w.capture("metal plain");
				w.mask("metal", "metal plain");
				await w.show("gem");
				await w.capture("plain");
				w.mask("gem", "plain");
				// a .jpg cube map: only these are loaded with the resolution
				await w.setGemEnvironmentMap(
					"piazza_san_marco",
					"plain",
					"start",
					"gem",
				);
				const other = state.resolution === "512" ? "1024" : "512";
				const events = await setResolution(other);
				await w.settle("other", "gem");
				await w.show("metal");
				await w.settle("metal other", "metal");
				await w.show("gem");
				await setResolution(state.resolution);
				await w.settle("back", "gem");
				return {
					other,
					events,
					changed: w.compare("start", "other", "gem"),
					back: w.compare("start", "back", "gem"),
					// the .hdr viewport map keeps its look
					metal: w.compare("metal plain", "metal other", "metal"),
				};
			} finally {
				tracker.stop();
				await w.restoreGemState(state);
			}
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.events).not.toContain("cancel");
		// the prefiltered map differs a little between resolutions (194 px measured)
		expect(result.changed.changed).toBeGreaterThan(50);
		expect(result.back.max).toBe(0);
		expect(result.metal.max).toBe(0);
		expect(errors).toEqual([]);
	});

	test("environmentMapOrientation threejs turns a custom .hdr gem map but no built-in one", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		await scenePage.evaluate(installGemMapHelper);
		const result = await scenePage.evaluate(async (hdrUrl) => {
			const w = <any>window;
			const viewer = w.viewer;
			const state = w.gemState();
			try {
				await w.show("gem");
				await w.capture("plain");
				w.mask("gem", "plain");
				viewer.environmentMapOrientation = "legacy";
				await w.setGemEnvironmentMap(
					"photo_studio",
					"plain",
					"built-in legacy",
					"gem",
				);
				viewer.environmentMapOrientation = "threejs";
				await w.capture("built-in threejs");
				viewer.environmentMapOrientation = "legacy";

				// the viewport map is the same .hdr, so "plain" is no base here
				await w.setGemEnvironmentMap(
					hdrUrl,
					"built-in legacy",
					"custom legacy",
					"gem",
				);
				viewer.environmentMapOrientation = "threejs";
				await w.capture("custom threejs");
				viewer.environmentMapOrientation = "legacy";
				await w.capture("custom back");
				return {
					custom: w.compare("custom legacy", "custom threejs", "gem"),
					customBack: w.compare(
						"custom legacy",
						"custom back",
						"gem",
					),
					builtIn: w.compare(
						"built-in legacy",
						"built-in threejs",
						"gem",
					),
				};
			} finally {
				await w.restoreGemState(state);
			}
		}, STUDIO_HDR_URL);
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.custom.count).toBeGreaterThan(5000);
		expect(result.custom.mad).toBeGreaterThan(1);
		expect(result.customBack.max).toBe(0);
		expect(result.builtIn.count).toBeGreaterThan(5000);
		expect(result.builtIn.max).toBe(0);
		expect(errors).toEqual([]);
	});

	test("the gem map and its rotation are applied from the settings and saved", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		await scenePage.evaluate(installGemMapHelper);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const viewer = w.viewer;
			const state = w.gemState();
			// the page is shared with other tests: only the gem map and its rotation
			// of the current settings change
			const before = w.settingsWithoutGemMap();
			const sections = {
				ar: false,
				camera: false,
				environment: false,
				general: true,
				light: false,
				postprocessing: false,
				scene: false,
			};
			const apply = async (map: string | null, rotation: object) => {
				await w.applyGemSettings(sections, map, rotation);
				return {
					map: viewer.gemEnvironmentMap,
					rotation: Array.from(viewer.gemEnvironmentMapRotation),
					saved: {
						map: viewer.getViewportSettings().material
							.gemEnvironmentMap,
						rotation:
							viewer.getViewportSettings().material
								.gemEnvironmentMapRotation,
					},
				};
			};
			try {
				const set = await apply("photo_studio", {
					x: 0,
					y: 0.7071068,
					z: 0,
					w: 0.7071068,
				});
				const unset = await apply(null, {x: 0, y: 0, z: 0, w: 1});
				return {
					set,
					unset,
					otherSettingsUnchanged:
						w.settingsWithoutGemMap() === before,
				};
			} finally {
				await w.restoreGemState(state);
			}
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.set.map).toBe("photo_studio");
		expect(result.set.rotation[1]).toBeCloseTo(0.7071068, 5);
		expect(result.set.rotation[3]).toBeCloseTo(0.7071068, 5);
		expect(result.set.saved.map).toBe("photo_studio");
		expect(result.set.saved.rotation.y).toBeCloseTo(0.7071068, 5);
		expect(result.set.saved.rotation.w).toBeCloseTo(0.7071068, 5);
		expect(result.unset.map).toBeUndefined();
		expect(result.unset.rotation).toEqual([0, 0, 0, 1]);
		expect(result.unset.saved.map).toBeNull();
		expect(result.unset.saved.rotation).toEqual({x: 0, y: 0, z: 0, w: 1});
		expect(result.otherSettingsUnchanged).toBe(true);
		expect(errors).toEqual([]);
	});

	test("the gem map from the general and environment settings changes the stones", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		await scenePage.evaluate(installGemMapHelper);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const state = w.gemState();
			const before = w.settingsWithoutGemMap();
			// the model load path: the environment section sets the gem map right
			// after the filtering, the viewport map stays (taken from the settings)
			const sections = {
				ar: false,
				camera: false,
				environment: true,
				general: true,
				light: false,
				postprocessing: false,
				scene: false,
			};
			try {
				await w.show("gem");
				await w.capture("plain");
				w.mask("gem", "plain");
				await w.applyGemSettings(sections, "photo_studio", {
					x: 0,
					y: 0,
					z: 0,
					w: 1,
				});
				await w.settleChanged("plain", "mapped", "gem");
				const applied = w.viewer.gemEnvironmentMap;
				await w.applyGemSettings(sections, null, {
					x: 0,
					y: 0,
					z: 0,
					w: 1,
				});
				await w.settle("back", "gem");
				return {
					applied,
					changed: w.compare("plain", "mapped", "gem"),
					back: w.compare("plain", "back", "gem"),
					otherSettingsUnchanged:
						w.settingsWithoutGemMap() === before,
				};
			} finally {
				await w.restoreGemState(state);
			}
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.applied).toBe("photo_studio");
		expect(result.changed.count).toBeGreaterThan(5000);
		expect(result.changed.changed).toBeGreaterThan(1000);
		expect(result.back.max).toBe(0);
		expect(result.otherSettingsUnchanged).toBe(true);
		expect(errors).toEqual([]);
	});
});
