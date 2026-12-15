import {expect, type Page} from "@playwright/test";
import {
	HDR,
	installEnvironmentMapProbe,
	serveEnvironmentAssets,
} from "../fixtures/environmentMap";
import {open, test} from "./harness";

/**
 * SS-10926: without KHR_parallel_shader_compile (Firefox), the .hdr prefilter
 * programs (EquirectangularToCubeUV and PMREMGGXConvolution) are linked
 * before the file is decoded, not in one long main-thread block after it.
 *
 * Values on `development` before the change (extension hidden, cold load):
 * equirectLinkedAtDecode 0 and ggxLinkedAtDecode 0, i.e. all prefilter
 * programs were linked only after the file was downloaded and decoded.
 */

const pixels = (map: {width: number; height: number}) =>
	map.width * map.height * 4;

/** Open the page with KHR_parallel_shader_compile hidden, create the viewport and install the counters. */
async function setup(page: Page) {
	await serveEnvironmentAssets(page);
	await open(page);
	await page.evaluate(() => {
		for (const context of [WebGL2RenderingContext, WebGLRenderingContext]) {
			const getExtension = context.prototype.getExtension;
			context.prototype.getExtension = function (
				this: WebGLRenderingContext,
				name: string,
			) {
				if (name === "KHR_parallel_shader_compile") return null;
				return getExtension.call(this, name);
			} as typeof getExtension;
		}
	});
	await page.evaluate(() => (window as any).__perf.create());
	await page.evaluate(installEnvironmentMapProbe);
}

test.describe("SS-10926 prefilter programs link before the decode", () => {
	test("without parallel shader compile the links start before the file is decoded", async ({
		page,
	}) => {
		await setup(page);
		expect(
			await page.evaluate(() => (window as any).__perf.env.parallel),
		).toBe(false);
		await page.evaluate(async () => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			perf.addBoxes(
				1,
				new SDV.MaterialStandardData({
					color: "#ffffff",
					side: SDV.MATERIAL_SIDE.FRONT,
				}),
			);
			perf.viewport.show = true;
			perf.viewport.update();
			await perf.nextFrame();
		});

		const {result, counters, hash} = await page.evaluate(
			async ({url, expectPixels}) => {
				const perf = (window as any).__perf;
				perf.env.reset();
				const result = await perf.env.load(url, expectPixels);
				perf.viewport.update();
				await perf.nextFrame();
				return {
					result,
					counters: perf.env.read(),
					hash: perf.env.mapHash(),
				};
			},
			{url: HDR.a.url, expectPixels: pixels(HDR.a)},
		);
		const detail = JSON.stringify({result, counters, hash});

		expect(result.status, detail).toBe("end");
		expect(counters.hdrDecodesInWorker, detail).toBe(1);
		// already linked when the file was posted to the decode worker
		expect(counters.equirectLinkedAtDecode, detail).toBeGreaterThan(0);
		expect(counters.ggxLinkedAtDecode, detail).toBeGreaterThan(0);
		// and the prefilter used them: none linked after the decode
		// (HDR.a matches the guessed cube size of 256)
		expect(counters.equirectProgramsLinked, detail).toBe(
			counters.equirectLinkedAtDecode,
		);
		expect(counters.ggxProgramsLinked, detail).toBe(
			counters.ggxLinkedAtDecode,
		);
		// the map still lights the scene
		expect(hash, detail).not.toBeNull();
		expect(hash.nonZero, detail).toBeGreaterThan(0);
	});
});
