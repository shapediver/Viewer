import {expect, type Page} from "@playwright/test";
import {
	CUBE_FACES,
	HDR,
	installEnvironmentMapProbe,
	serveEnvironmentAssets,
} from "../fixtures/environmentMap";
import {open, test} from "./harness";

/**
 * SS-10892: on a software renderer (SwiftShader) the GGX prefilter takes 16
 * samples per pixel instead of 256 where the GGX lobe is smaller than one
 * source texel (a 1024 px six-image map blocked the page for 20 to 55 s). On a
 * GPU the shader stays the one of three.js. The test checks which loop the live
 * `PMREMGGXConvolution` programs contain; it measures no time.
 *
 * Run it on SwiftShader with `PERF_RENDERER=swiftshader`.
 */

const ADAPTIVE = "i < N_";
const ORIGINAL = "i < uint(GGX_SAMPLES)";

/** One box with a standard material, drawn once. */
async function showBox(page: Page) {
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
}

/** Load a map, draw the next frame and return the sources of the GGX programs. */
async function loadAndReadGgxSources(page: Page, value: string | string[]) {
	await serveEnvironmentAssets(page);
	await open(page);
	await page.evaluate(() => (window as any).__perf.create());
	await page.evaluate(installEnvironmentMapProbe);
	await showBox(page);
	return page.evaluate(async (value) => {
		const perf = (window as any).__perf;
		const result = await perf.env.load(value);
		perf.viewport.update();
		await perf.nextFrame();
		const gl = perf.gl as WebGL2RenderingContext;
		const sources: string[] = [];
		const broken: string[] = [];
		for (const program of perf.renderer.info.programs ?? [])
			if (program.name === "PMREMGGXConvolution") {
				sources.push(gl.getShaderSource(program.fragmentShader) ?? "");
				if (
					// three.js also sets diagnostics for compiler warnings
					// (runnable: true), so only a program that is not runnable fails.
					(program.diagnostics !== undefined &&
						program.diagnostics.runnable !== true) ||
					gl.getProgramParameter(program.program, gl.LINK_STATUS) !==
						true
				)
					broken.push(
						JSON.stringify(
							program.diagnostics?.programLog ??
								"link status false",
						),
					);
			}
		const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
		const rendererName = debugInfo
			? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
			: "";
		return {
			status: (result as any).status as string,
			sources,
			broken,
			swiftShader: /swiftshader/i.test(rendererName),
		};
	}, value);
}

async function expectSampleLoop(page: Page, value: string | string[]) {
	const {status, sources, broken, swiftShader} = await loadAndReadGgxSources(
		page,
		value,
	);
	const software = swiftShader;
	const detail = JSON.stringify({
		software,
		status,
		count: sources.length,
		broken,
	});
	expect(swiftShader, detail).toBe(
		process.env.PERF_RENDERER === "swiftshader",
	);
	expect(status, detail).toBe("end");
	expect(sources.length, detail).toBeGreaterThan(0);
	expect(broken, detail).toEqual([]);
	for (const source of sources) {
		if (software) {
			expect(source, detail).toContain(ADAPTIVE);
			expect(source, detail).not.toContain(ORIGINAL);
		} else {
			expect(source, detail).toContain(ORIGINAL);
			expect(source, detail).not.toContain("uint N_");
		}
	}
}

test.describe("SS-10892 GGX prefilter sample loop", () => {
	test("a six-image map", async ({page}) => {
		await expectSampleLoop(page, CUBE_FACES);
	});

	test("an .hdr map", async ({page}) => {
		await expectSampleLoop(page, HDR.a.url);
	});
});
