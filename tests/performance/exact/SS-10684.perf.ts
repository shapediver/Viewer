import {expect, type Page} from "@playwright/test";
import {
	HDR,
	installEnvironmentMapProbe,
	serveEnvironmentAssets,
} from "../fixtures/environmentMap";
import {open, test} from "./harness";

/**
 * SS-10684: an .hdr map links exactly one GGX prefilter program. The loader
 * prepares the program for a guessed cube size while the file downloads; for
 * the built-in Khronos maps (4096 wide, cube size 1024) the guess of 256 was
 * wrong, so a second program was linked after the decode.
 *
 * Values on `development` before the change: ggxProgramsLinked 2 for the
 * `neutral` map and for an unknown url with a 512 x 256 file, 1 for a built-in
 * 1k map.
 */

type Counters = {
	programsLinked: number;
	pmremProgramsLinked: number;
	ggxProgramsLinked: number;
	equirectProgramsLinked: number;
	blockingProgramQueries: number;
};

/** Open the page, create the viewport and install the counters. */
async function setup(page: Page) {
	await serveEnvironmentAssets(page);
	await open(page);
	await page.evaluate(() => (window as any).__perf.create());
	await page.evaluate(installEnvironmentMapProbe);
}

/** Load a map and draw the next frame. Counts from the call on. */
async function load(page: Page, value: string) {
	return page.evaluate(async (value) => {
		const perf = (window as any).__perf;
		perf.env.reset();
		const result = await perf.env.load(value);
		perf.viewport.update();
		await perf.nextFrame();
		return {result, counters: perf.env.read() as Counters};
	}, value);
}

test.describe("SS-10684 one prefilter program per .hdr", () => {
	test("the built-in neutral map (4096 wide) links one GGX program", async ({
		page,
	}) => {
		await setup(page);
		const {result, counters} = await load(page, "neutral");
		const detail = JSON.stringify({result, counters});
		expect(result.status, detail).toBe("end");
		expect(counters.ggxProgramsLinked, detail).toBe(1);
		// guards: the other programs are linked once, the link does not block
		expect(counters.equirectProgramsLinked, detail).toBe(1);
		const parallel = await page.evaluate(
			() => (window as any).__perf.env.parallel,
		);
		if (parallel) expect(counters.blockingProgramQueries, detail).toBe(0);
	});

	test("a built-in 1k map still links one GGX program", async ({page}) => {
		await setup(page);
		const {result, counters} = await load(page, "ballroom");
		const detail = JSON.stringify({result, counters});
		expect(result.status, detail).toBe("end");
		expect(counters.ggxProgramsLinked, detail).toBe(1);
		expect(counters.equirectProgramsLinked, detail).toBe(1);
	});

	test("an unknown url keeps the guess of 256, which is wrong for a 512 wide file", async ({
		page,
	}) => {
		await setup(page);
		const {result, counters} = await load(page, HDR.c.url);
		const detail = JSON.stringify({result, counters});
		expect(result.status, detail).toBe("end");
		// documents the fallback: the guess (256) and the real size (128).
		// Without parallel compile (SwiftShader) the guess links nothing.
		const parallel = await page.evaluate(
			() => (window as any).__perf.env.parallel,
		);
		expect(counters.ggxProgramsLinked, detail).toBe(parallel ? 2 : 1);
	});
});
