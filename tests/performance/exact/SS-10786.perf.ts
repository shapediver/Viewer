import {expect, type Page} from "@playwright/test";
import {open, skipOnSoftwareRenderer, test} from "./harness";

/**
 * SS-10786: a driver that never reports COMPLETION_STATUS_KHR must not keep
 * the viewport hidden. The status query is patched before the viewport is
 * created; `window.__completionStatus` switches between "never" (always
 * false) and "real".
 */
async function patchCompletionStatus(page: Page) {
	await page.evaluate(() => {
		const COMPLETION_STATUS_KHR = 0x91b1;
		(window as any).__completionStatus = "never";
		for (const context of [WebGL2RenderingContext, WebGLRenderingContext]) {
			const query = context.prototype.getProgramParameter;
			context.prototype.getProgramParameter = function (
				this: WebGLRenderingContext,
				program: WebGLProgram,
				pname: number,
			) {
				if (
					pname === COMPLETION_STATUS_KHR &&
					(window as any).__completionStatus === "never"
				)
					return false;
				return query.call(this, program, pname);
			} as typeof query;
		}
	});
}

/** The warnings the viewer gives when it stops waiting for programs. */
function collectCompileWarnings(page: Page) {
	const warnings: string[] = [];
	page.on("console", (message) => {
		if (message.text().includes("did not report finished shader programs"))
			warnings.push(message.text());
	});
	return warnings;
}

test("SS-10786 a driver that never reports a finished program still shows the viewport", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(
		page,
		"SwiftShader has no parallel shader compile",
	);
	const warnings = collectCompileWarnings(page);
	await open(page);
	await patchCompletionStatus(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});
		perf.addBoxes(
			4,
			new SDV.MaterialStandardData({
				color: "#44aaff",
				side: SDV.MATERIAL_SIDE.FRONT,
			}),
		);
		perf.viewport.show = true;
		perf.viewport.update();
		const start = performance.now();
		// well below the 5 s limit: the probe ends the wait
		const drawn = await new Promise<boolean>((resolve) => {
			const check = () => {
				if (
					perf.renders.some(
						(pass: any) =>
							pass.target === null && pass.triangles >= 12,
					)
				)
					resolve(true);
				else if (performance.now() - start > 4000) resolve(false);
				else requestAnimationFrame(check);
			};
			check();
		});
		return {drawn, ms: Math.round(performance.now() - start)};
	});
	expect(result.drawn, JSON.stringify(result)).toBe(true);
	expect(warnings, JSON.stringify(result)).toHaveLength(1);
	expect(warnings[0]).toContain("a test program was not ready");
});
