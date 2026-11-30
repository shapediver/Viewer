import {expect, Page} from "@playwright/test";

import {collectErrors, openScenePage, test} from "./scene";

/**
 * Gem tracing against the facet planes, its sphere fallback on devices
 * without float colour buffers, and the gem normal map resolution
 * (SS-10470, SS-10495, SS-10503). Pixels are compared inside the page, see
 * `scene.ts`.
 */

/** Captures the stones with "sphere", "facets" and "sphere" again. */
const captureTracing = () =>
	(async () => {
		const w = <any>window;
		const defaultValue = w.viewer.gemTracing;
		await w.show("gem");
		await w.capture("default");
		w.mask("gem", "default");
		w.viewer.gemTracing = "sphere";
		await w.capture("sphere");
		w.viewer.gemTracing = "facets";
		await w.capture("facets");
		w.viewer.gemTracing = "sphere";
		await w.capture("back");
		await w.show("all");
		return {
			defaultValue,
			sphere: w.compare("default", "sphere", "gem"),
			facets: w.compare("default", "facets", "gem"),
			back: w.compare("default", "back", "gem"),
		};
	})();

test.describe("gem tracing", () => {
	// one page per worker, the tests run in order and restore what they change
	test.describe.configure({mode: "default"});

	test("facets changes the stones, sphere is the default and stays unchanged", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		const result = await scenePage.evaluate(captureTracing);
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.defaultValue).toBe("sphere");
		expect(result.sphere.count).toBeGreaterThan(5000);
		expect(result.sphere.max).toBe(0);
		expect(result.back.max).toBe(0);
		expect(result.facets.mad).toBeGreaterThan(2);
		expect(errors).toEqual([]);
	});

	test("without float colour buffers facets falls back to the sphere tracing", async ({
		browser,
	}) => {
		// Without these extensions the environment maps are drawn black (they
		// are prefiltered into half-float targets), so the stone is lit by
		// scene lights here, the same way in both pages.
		const lit = () =>
			(async () => {
				const w = <any>window;
				const viewer = w.viewer;
				viewer.gemLighting = "all";
				const lights =
					viewer.lightScene ??
					viewer.createLightScene({standard: false});
				lights.addAmbientLight({intensity: 0.5});
				lights.addDirectionalLight({
					intensity: 3,
					direction: [0.3, 1, -1],
				});
				lights.addDirectionalLight({
					color: "#ffcc88",
					intensity: 2,
					direction: [-1, -0.5, -0.5],
				});
				await w.rendered();
			})();
		const normal = await openScenePage(browser);
		let hidden: Page | undefined;
		try {
			hidden = await openScenePage(browser, {
				hideFloatColorBuffers: true,
			});
			const normalErrors = collectErrors(normal);
			const hiddenErrors = collectErrors(hidden);
			await normal.evaluate(lit);
			await hidden.evaluate(lit);
			const result = {
				normal: await normal.evaluate(captureTracing),
				hidden: await hidden.evaluate(captureTracing),
			};
			test.info().annotations.push({
				type: "measured",
				description: JSON.stringify(result),
			});

			// with float colour buffers the lit stone shows the facet tracing
			expect(result.normal.sphere.count).toBeGreaterThan(5000);
			expect(result.normal.facets.mad).toBeGreaterThan(2);
			// without them, "facets" draws exactly the sphere tracing
			expect(result.hidden.sphere.count).toBeGreaterThan(5000);
			expect(result.hidden.sphere.max).toBe(0);
			expect(result.hidden.facets.max).toBe(0);
			expect(result.hidden.back.max).toBe(0);
			expect([...normalErrors, ...hiddenErrors]).toEqual([]);
		} finally {
			await normal.context().close();
			await hidden?.context().close();
		}
	});

	for (const gemTracing of ["sphere", "facets"] as const)
		test(`a lower gemNormalMapResolution changes the stones, 1024 is the default (${gemTracing} tracing)`, async ({
			scenePage,
		}) => {
			const errors = collectErrors(scenePage);
			const result = await scenePage.evaluate(async (gemTracing) => {
				const w = <any>window;
				const viewer = w.viewer;
				const defaultValue = viewer.gemNormalMapResolution;
				viewer.gemTracing = gemTracing;
				await w.show("gem");
				await w.capture("default");
				w.mask("gem", "default");
				viewer.gemNormalMapResolution = 1024;
				await w.capture("1024");
				viewer.gemNormalMapResolution = 256;
				await w.capture("256");
				viewer.gemNormalMapResolution = 1024;
				await w.capture("back");
				viewer.gemTracing = "sphere";
				await w.show("all");
				return {
					defaultValue,
					explicit: w.compare("default", "1024", "gem"),
					low: w.compare("default", "256", "gem"),
					back: w.compare("default", "back", "gem"),
				};
			}, gemTracing);
			test.info().annotations.push({
				type: "measured",
				description: JSON.stringify(result),
			});

			expect(result.defaultValue).toBe(1024);
			expect(result.explicit.max).toBe(0);
			expect(result.back.max).toBe(0);
			expect(result.low.mad).toBeGreaterThan(0.3);
			expect(errors).toEqual([]);
		});
});
