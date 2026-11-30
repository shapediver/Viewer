import {expect} from "@playwright/test";

import {collectErrors, test} from "./scene";

/**
 * Environment map options of SS-10469 on a custom .hdr (SS-10503):
 * `environmentMapFiltering` (SS-10626) and `environmentMapOrientation`
 * (SS-10522). Both are seen on the metal ring alone. Pixels are compared
 * inside the page, see `scene.ts`.
 */

test.describe("environment map options", () => {
	// one page per worker, the tests run in order and restore what they change
	test.describe.configure({mode: "default"});

	test("environmentMapFiltering gaussian changes the blurred reflections, ggx is the default and stays unchanged", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const viewer = w.viewer;
			const defaultValue = viewer.environmentMapFiltering;
			await w.show("metal");
			await w.capture("default");
			w.mask("metal", "default");
			// the default again: no reload
			viewer.environmentMapFiltering = "ggx";
			await w.capture("ggx");
			// another filtering reloads and prefilters the map again
			await w.reloadingEnvironment(() => {
				viewer.environmentMapFiltering = "gaussian";
			});
			await w.capture("gaussian");
			await w.reloadingEnvironment(() => {
				viewer.environmentMapFiltering = "ggx";
			});
			await w.capture("back");
			await w.show("all");
			return {
				defaultValue,
				explicit: w.compare("default", "ggx", "metal"),
				gaussian: w.compare("default", "gaussian", "metal"),
				back: w.compare("default", "back", "metal"),
			};
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.defaultValue).toBe("ggx");
		expect(result.explicit.count).toBeGreaterThan(5000);
		expect(result.explicit.max).toBe(0);
		expect(result.back.max).toBe(0);
		expect(result.gaussian.mad).toBeGreaterThan(0.3);
		expect(errors).toEqual([]);
	});

	test("environmentMapOrientation threejs turns a custom .hdr but no built-in map, legacy is the default", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const viewer = w.viewer;
			const defaultValue = viewer.environmentMapOrientation;
			const custom = viewer.environmentMap;
			await w.show("metal");
			await w.capture("default");
			w.mask("metal", "default");
			viewer.environmentMapOrientation = "legacy";
			await w.capture("legacy");
			viewer.environmentMapOrientation = "threejs";
			await w.capture("threejs");
			viewer.environmentMapOrientation = "legacy";
			await w.capture("back");

			// a built-in map looks the same in both orientations
			await w.reloadingEnvironment(() => {
				viewer.environmentMap = "photo_studio";
			});
			await w.capture("built-in legacy");
			w.mask("built-in", "built-in legacy");
			viewer.environmentMapOrientation = "threejs";
			await w.capture("built-in threejs");
			viewer.environmentMapOrientation = "legacy";
			await w.reloadingEnvironment(() => {
				viewer.environmentMap = custom;
			});
			await w.show("all");
			return {
				defaultValue,
				explicit: w.compare("default", "legacy", "metal"),
				threejs: w.compare("default", "threejs", "metal"),
				back: w.compare("default", "back", "metal"),
				builtIn: w.compare(
					"built-in legacy",
					"built-in threejs",
					"built-in",
				),
			};
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.defaultValue).toBe("legacy");
		expect(result.explicit.count).toBeGreaterThan(5000);
		expect(result.explicit.max).toBe(0);
		expect(result.back.max).toBe(0);
		expect(result.threejs.mad).toBeGreaterThan(3);
		expect(result.builtIn.count).toBeGreaterThan(5000);
		expect(result.builtIn.max).toBe(0);
		expect(errors).toEqual([]);
	});
});
