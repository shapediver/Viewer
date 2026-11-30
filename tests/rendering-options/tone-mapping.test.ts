import {expect} from "@playwright/test";

import {collectErrors, test} from "./scene";

/**
 * Tone mapping AGX and NEUTRAL (SS-10469, SS-10503), drawn by the materials
 * (no effect) and by the HDR post-processing composer. Each must give an
 * image of its own: a mode that is ignored or mapped to another one fails.
 * Pixels are compared inside the page, see `scene.ts`.
 */

const MODES = ["linear", "aces_filmic", "agx", "neutral"] as const;

test.describe("tone mapping AGX and NEUTRAL", () => {
	// one page per worker, the tests run in order and restore what they change
	test.describe.configure({mode: "default"});

	for (const path of ["materials", "hdr composer"] as const)
		test(`AGX and NEUTRAL each give their own image (${path})`, async ({
			scenePage,
		}) => {
			const errors = collectErrors(scenePage);
			const result = await scenePage.evaluate(
				async ({path, modes}) => {
					const w = <any>window;
					const viewer = w.viewer;
					const pp = viewer.postProcessing;
					const before = viewer.toneMapping;
					let token: string | undefined;
					if (path === "hdr composer") {
						pp.hdr = true;
						token = pp.addEffect({
							type: w.SDV.POST_PROCESSING_EFFECT_TYPE.VIGNETTE,
							properties: {darkness: 0},
						});
					}
					for (const mode of modes) {
						viewer.toneMapping = mode;
						await w.capture(mode);
					}
					// compare on the model, not on the black background
					w.mask("model", "linear");
					// and once more, to show that switching is deterministic
					viewer.toneMapping = "agx";
					await w.capture("agx again");
					viewer.toneMapping = before;
					if (token) pp.removeEffect(token);
					pp.hdr = false;
					await w.rendered();
					const pairs: {[pair: string]: any} = {};
					for (const mode of ["agx", "neutral"])
						for (const other of modes)
							if (other !== mode && !pairs[`${other}/${mode}`])
								pairs[`${mode}/${other}`] = w.compare(
									mode,
									other,
									"model",
								);
					return {
						agxAgain: w.compare("agx", "agx again"),
						pairs,
					};
				},
				{path, modes: [...MODES]},
			);
			test.info().annotations.push({
				type: "measured",
				description: JSON.stringify(result),
			});

			expect(result.agxAgain.max).toBe(0);
			for (const [pair, comparison] of Object.entries(result.pairs))
				expect(
					comparison.mad,
					`${pair} must differ clearly`,
				).toBeGreaterThan(5);
			expect(errors).toEqual([]);
		});
});
