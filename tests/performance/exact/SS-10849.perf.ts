import {expect, type Page} from "@playwright/test";
import {open, test} from "./harness";

/**
 * SS-10849: with the shadow map off but soft shadows on, the 16-step beauty
 * fade changes nothing visible, yet every step restarted the accumulated mean.
 * The still phase now starts at the last fade step: the first beauty frame
 * starts the mean and BEAUTY_RENDERING_FINISHED fires once it converged.
 */
const DELAY = 50;
const DURATION = 1500;
const STEP = 16;

async function prepare(page: Page) {
	await page.clock.install({time: new Date("2026-01-01T00:00:00Z")});
	await open(page);
	await page.evaluate(
		async ({delay, duration}) => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			await perf.create({
				shadows: false,
				softShadows: true,
				beautyDelay: delay,
				beautyDuration: duration,
			});
			perf.addBoxes(
				2,
				new SDV.MaterialStandardData({
					color: "#8899aa",
					side: SDV.MATERIAL_SIDE.FRONT,
				}),
			);
			perf.viewport.accumulationFrames = 8;
			perf.viewport.update();
			perf.viewport.show = true;

			const finishedAt: number[] = [];
			SDV.addListener(
				SDV.EVENTTYPE.RENDERING.BEAUTY_RENDERING_FINISHED,
				() => finishedAt.push(performance.now()),
			);
			const times: number[] = [];
			const renderer = perf.renderer;
			const render = renderer.render.bind(renderer);
			renderer.render = (scene: any, camera: any) => {
				const result = render(scene, camera);
				if (!renderer.getRenderTarget()) times.push(performance.now());
				return result;
			};
			(window as any).__tools = {
				frames: () => new Set(times).size,
				finishedAt: () => finishedAt.slice(),
				reset: () => {
					times.length = 0;
					finishedAt.length = 0;
				},
			};
		},
		{delay: DELAY, duration: DURATION},
	);
	await page.clock.pauseAt(new Date("2026-01-01T01:00:00Z"));
	for (let i = 0; i < 300; i++) {
		await page.clock.runFor(100);
		const drawn = await page.evaluate(
			() => (window as any).__tools.frames() > 0,
		);
		if (drawn) break;
		await page.waitForTimeout(50);
	}
	await page.clock.runFor(2500);
	await page.evaluate(() => (window as any).__tools.reset());
}

async function hideAndRun(page: Page) {
	return runAfter(page, () => {
		const root = (window as any).SDV.sceneTree.root;
		const node = root.children.find((n: any) => n.name === "box1");
		node.visible = false;
		node.updateVersion();
		(window as any).__perf.viewport.update();
		return performance.now();
	});
}

async function runAfter(page: Page, action: () => number) {
	const start = await page.evaluate(action);
	// one tick per frame
	for (let i = 0; i < Math.ceil(2500 / STEP); i++)
		await page.clock.runFor(STEP);
	return page.evaluate((start) => {
		const tools = (window as any).__tools;
		return {
			frames: tools.frames() as number,
			finishedAfter: (tools.finishedAt() as number[]).map(
				(t) => t - start,
			),
		};
	}, start);
}

test("SS-10849 soft shadows without a shadow map: the beauty fade does not restart the mean", async ({
	page,
}) => {
	await prepare(page);
	const result = await hideAndRun(page);
	// guard: the beauty branch ran and finished exactly once
	expect(result.finishedAfter).toHaveLength(1);
	// the same count as with beautyRenderBlendingDuration 0 (change frames
	// plus 8 accumulation frames); 26 without the fix, where 16 fade steps
	// each restarted the mean
	expect(result.frames).toBe(11);
});

test("SS-10849 soft shadows without a shadow map: beauty finishes well before the fade duration", async ({
	page,
}) => {
	await prepare(page);
	const result = await hideAndRun(page);
	expect(result.finishedAfter).toHaveLength(1);
	// about DELAY + DURATION (1550 ms) without the fix
	expect(result.finishedAfter[0]).toBeLessThanOrEqual(DELAY + 16 * STEP);
});

test("SS-10849 switching shadows on starts a new still phase with the normal fade", async ({
	page,
}) => {
	await prepare(page);
	const result = await runAfter(page, () => {
		(window as any).__perf.viewport.shadows = true;
		return performance.now();
	});
	expect(result.finishedAfter).toHaveLength(1);
	// the full fade ran before beauty finished
	expect(result.finishedAfter[0]).toBeGreaterThanOrEqual(DELAY + DURATION);
	// the 16 fade steps were drawn, then the mean (as before SS-10849)
	expect(result.frames).toBe(26);
});
