import type {Page} from "@playwright/test";

/**
 * Wait until the page draws frames again without long gaps.
 *
 * Right after some models load, the software renderer (SwiftShader) blocks
 * the page for up to about 45 seconds while it compiles shaders. A page
 * screenshot taken in that time hangs and runs into the screenshot timeout.
 * This waits until frames came less than `gap` ms apart for `steady` ms, or
 * until `limit` ms have passed, so the screenshot keeps its full timeout.
 */
export const waitForSmoothFrames = (
	page: Page,
	steady = 1000,
	gap = 500,
	limit = 45_000,
) =>
	page.evaluate(
		({steady, gap, limit}) =>
			new Promise<void>((resolve) => {
				const start = performance.now();
				let last = start;
				let smoothSince = start;
				const step = (now: number) => {
					if (now - last >= gap) smoothSince = now;
					last = now;
					if (now - smoothSince >= steady || now - start > limit)
						resolve();
					else requestAnimationFrame(step);
				};
				requestAnimationFrame(step);
			}),
		{steady, gap, limit},
	);
