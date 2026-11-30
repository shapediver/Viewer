import {expect} from "@playwright/test";

import {collectErrors, test} from "./scene";

/**
 * HDR post-processing and the bloom options of SS-10469 (SS-10503):
 * `IPostProcessingApi.hdr`, bloom `backgroundBloom`, `filter`,
 * `highlightsOnly` with `luminanceThreshold`, and `highlightLimit`.
 * Pixels are compared inside the page, see `scene.ts`.
 */

test.describe("hdr and bloom options", () => {
	// one page per worker, the tests run in order and restore what they change
	test.describe.configure({mode: "default"});

	test("hdr: bloom of light above white changes, false is the default and keeps the 8-bit look", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const pp = w.viewer.postProcessing;
			const defaultValue = pp.hdr;
			const token = pp.addEffect({
				type: w.SDV.POST_PROCESSING_EFFECT_TYPE.BLOOM,
			});
			await w.capture("default");
			pp.hdr = false;
			await w.capture("off");
			pp.hdr = true;
			await w.capture("on");
			pp.hdr = false;
			await w.capture("back");
			pp.removeEffect(token);
			await w.rendered();
			return {
				defaultValue,
				off: w.compare("default", "off"),
				on: w.compare("default", "on"),
				back: w.compare("default", "back"),
			};
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.defaultValue).toBe(false);
		expect(result.off.max).toBe(0);
		expect(result.back.max).toBe(0);
		// the softbox reflections are far above white: with half-float buffers
		// they bloom much more than the clamped 8-bit image
		expect(result.on.mad).toBeGreaterThan(2);
		expect(result.on.meanB).toBeGreaterThan(result.on.meanA + 2);
		expect(errors).toEqual([]);
	});

	test("backgroundBloom false: a white background does not wash out the model and stays white", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const SDV = w.SDV;
			const pp = w.viewer.postProcessing;
			w.viewer.clearColor = "#ffffff";
			pp.hdr = true;
			// a neutral effect, so every capture goes through the same composer
			const vignette = pp.addEffect({
				type: SDV.POST_PROCESSING_EFFECT_TYPE.VIGNETTE,
				properties: {darkness: 0},
			});
			await w.capture("plain");
			w.mask("model", "plain", [255, 255, 255]);
			w.invertMask("background", "model");
			// below white, so that the white background passes the threshold
			// (at the stock threshold of 1 it never blooms)
			const bloom = (properties: object) =>
				pp.addEffect({
					type: SDV.POST_PROCESSING_EFFECT_TYPE.BLOOM,
					properties: {luminanceThreshold: 0.5, ...properties},
				});
			let token = bloom({});
			await w.capture("unset");
			pp.removeEffect(token);
			token = bloom({backgroundBloom: true});
			await w.capture("true");
			pp.removeEffect(token);
			token = bloom({backgroundBloom: false});
			await w.capture("false");
			pp.removeEffect(token);
			pp.removeEffect(vignette);
			pp.hdr = false;
			w.viewer.clearColor = "#000000";
			await w.rendered();
			return {
				explicitTrue: w.compare("unset", "true"),
				washedTrue: w.compare("plain", "unset", "model"),
				washedFalse: w.compare("plain", "false", "model"),
				background: w.compare("plain", "false", "background"),
			};
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.explicitTrue.max).toBe(0);
		expect(result.washedTrue.count).toBeGreaterThan(5000);
		// the white background blooms over the model unless it is masked
		const washTrue = result.washedTrue.meanB - result.washedTrue.meanA;
		const washFalse = result.washedFalse.meanB - result.washedFalse.meanA;
		expect(washTrue).toBeGreaterThan(washFalse + 5);
		// the background stays white
		expect(result.background.count).toBeGreaterThan(100000);
		// (a few anti-aliased edge pixels next to the model are almost white)
		expect(result.background.whiteB).toBeGreaterThanOrEqual(
			result.background.whiteA,
		);
		expect(result.background.whiteB).toBeGreaterThan(
			result.background.count - 50,
		);
		expect(errors).toEqual([]);
	});

	test("filter: dualFilter changes the bloom, unset is mipmap", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const pp = w.viewer.postProcessing;
			pp.hdr = true;
			const bloom = (properties: object) =>
				pp.addEffect({
					type: w.SDV.POST_PROCESSING_EFFECT_TYPE.BLOOM,
					properties: {highlightsOnly: true, ...properties},
				});
			let token = bloom({});
			await w.capture("unset");
			pp.removeEffect(token);
			token = bloom({filter: "mipmap"});
			await w.capture("mipmap");
			pp.removeEffect(token);
			token = bloom({filter: "dualFilter"});
			await w.capture("dualFilter");
			pp.removeEffect(token);
			pp.hdr = false;
			await w.rendered();
			return {
				mipmap: w.compare("unset", "mipmap"),
				dualFilter: w.compare("unset", "dualFilter"),
			};
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.mipmap.max).toBe(0);
		// a wider glow that adds about 2.4 times the light let through
		expect(result.dualFilter.mad).toBeGreaterThan(1);
		expect(result.dualFilter.meanB).toBeGreaterThan(
			result.dualFilter.meanA,
		);
		expect(errors).toEqual([]);
	});

	test("highlightsOnly: only the light above the threshold blooms", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const SDV = w.SDV;
			const pp = w.viewer.postProcessing;
			pp.hdr = true;
			const vignette = pp.addEffect({
				type: SDV.POST_PROCESSING_EFFECT_TYPE.VIGNETTE,
				properties: {darkness: 0},
			});
			await w.capture("none");
			const bloom = (properties: object) =>
				pp.addEffect({
					type: SDV.POST_PROCESSING_EFFECT_TYPE.BLOOM,
					properties: {luminanceThreshold: 2, ...properties},
				});
			let token = bloom({});
			await w.capture("unset");
			pp.removeEffect(token);
			token = bloom({highlightsOnly: false});
			await w.capture("false");
			pp.removeEffect(token);
			token = bloom({highlightsOnly: true});
			await w.capture("true");
			pp.removeEffect(token);
			pp.removeEffect(vignette);
			pp.hdr = false;
			await w.rendered();
			return {
				explicitFalse: w.compare("unset", "false"),
				all: w.compare("none", "false"),
				highlights: w.compare("none", "true"),
				between: w.compare("false", "true"),
			};
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.explicitFalse.max).toBe(0);
		expect(result.between.mad).toBeGreaterThan(0.5);
		// the highlights still bloom, but far fewer pixels change
		expect(result.highlights.changed).toBeGreaterThan(100);
		expect(result.highlights.changed).toBeLessThan(
			result.all.changed * 0.7,
		);
		expect(errors).toEqual([]);
	});

	test("highlightLimit: a lower cap dims the bloom of the brightest highlights, 8 is the default", async ({
		scenePage,
	}) => {
		const errors = collectErrors(scenePage);
		const result = await scenePage.evaluate(async () => {
			const w = <any>window;
			const pp = w.viewer.postProcessing;
			pp.hdr = true;
			const bloom = (properties: object) =>
				pp.addEffect({
					type: w.SDV.POST_PROCESSING_EFFECT_TYPE.BLOOM,
					properties: {
						highlightsOnly: true,
						luminanceThreshold: 1,
						intensity: 2,
						...properties,
					},
				});
			let token = bloom({});
			await w.capture("unset");
			pp.removeEffect(token);
			token = bloom({highlightLimit: 8});
			await w.capture("8");
			pp.removeEffect(token);
			token = bloom({highlightLimit: 1});
			await w.capture("1");
			pp.removeEffect(token);
			pp.hdr = false;
			await w.rendered();
			return {
				explicit: w.compare("unset", "8"),
				low: w.compare("unset", "1"),
			};
		});
		test.info().annotations.push({
			type: "measured",
			description: JSON.stringify(result),
		});

		expect(result.explicit.max).toBe(0);
		expect(result.low.mad).toBeGreaterThan(0.5);
		expect(result.low.meanB).toBeLessThan(result.low.meanA);
		expect(errors).toEqual([]);
	});
});
