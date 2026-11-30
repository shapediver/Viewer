import {expect} from "@playwright/test";

import {collectErrors, test} from "./scene";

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
});
