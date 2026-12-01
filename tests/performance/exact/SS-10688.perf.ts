import {expect, type Page} from "@playwright/test";
import {open, test} from "./harness";

/**
 * SS-10688: after a change, a still scene draws one frame when only
 * post-processing effects whose picture does not change between frames are on
 * (soft shadows off). Effects that do change keep drawing.
 *
 * `__tools.frames()` counts canvas frames since the last `reset()`.
 */
async function prepare(
	page: Page,
	effect: {type: string; properties?: any} | undefined,
	manual = false,
) {
	await page.clock.install({time: new Date("2026-01-01T00:00:00Z")});
	await open(page);
	await page.evaluate(
		async ({effect, manual}) => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			await perf.create({
				shadows: true,
				softShadows: false,
				beautyDelay: 50,
				beautyDuration: 1500,
			});
			perf.addBoxes(
				2,
				new SDV.MaterialStandardData({
					color: "#8899aa",
					side: SDV.MATERIAL_SIDE.FRONT,
				}),
			);
			if (effect)
				perf.viewport.postProcessing.addEffect({
					type: SDV.POST_PROCESSING_EFFECT_TYPE[effect.type],
					properties: effect.properties,
				});
			if (manual)
				perf.viewport.postProcessing.manualPostProcessing = true;
			perf.viewport.update();
			perf.viewport.show = true;

			let finished = 0;
			SDV.addListener(
				SDV.EVENTTYPE.RENDERING.BEAUTY_RENDERING_FINISHED,
				() => finished++,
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
				finished: () => finished,
				reset: () => {
					times.length = 0;
					finished = 0;
				},
			};
		},
		{effect, manual},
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

async function hideAndCount(page: Page) {
	await page.evaluate(() => {
		const root = (window as any).SDV.sceneTree.root;
		const node = root.children.find((n: any) => n.name === "box1");
		node.visible = false;
		node.updateVersion();
		(window as any).__perf.viewport.update();
	});
	await page.clock.runFor(30 * 16);
	const first = await page.evaluate(() => (window as any).__tools.frames());
	await page.clock.runFor(2500);
	const finished = await page.evaluate(() =>
		(window as any).__tools.finished(),
	);
	return {first, finished};
}

const STATIC = [
	"BLOOM",
	"CHROMATIC_ABERRATION",
	"DEPTH_OF_FIELD",
	"DOT_SCREEN",
	"GRID",
	"HUE_SATURATION",
	"OUTLINE",
	"PIXELATION",
	"SCANLINE",
	"SEPIA",
	"TILT_SHIFT",
	"VIGNETTE",
];

for (const type of STATIC) {
	test(`SS-10688 ${type}: a hide draws 1 of the next 30 frames`, async ({
		page,
	}) => {
		await prepare(page, {type});
		const result = await hideAndCount(page);
		expect(result).toEqual({first: 1, finished: 1});
	});
}

for (const type of STATIC) {
	test(`SS-10688 ${type}: the picture after 1 frame equals the one after 1.5 s`, async ({
		page,
	}) => {
		await prepare(page, {type});
		await page.evaluate(() => {
			const root = (window as any).SDV.sceneTree.root;
			const node = root.children.find((n: any) => n.name === "box1");
			node.visible = false;
			node.updateVersion();
			(window as any).__perf.viewport.update();
		});
		await page.clock.runFor(100);
		const early = await page.locator("canvas").first().screenshot();
		await page.clock.runFor(1500);
		const late = await page.locator("canvas").first().screenshot();
		expect(early.equals(late)).toBe(true);
	});
}

const CHANGING = ["SSAO", "HBAO", "NOISE"];

for (const type of CHANGING) {
	test(`SS-10688 ${type}: a hide still draws every one of the next 30 frames`, async ({
		page,
	}) => {
		await prepare(page, {type});
		const result = await hideAndCount(page);
		// SS-10687: the fade runs on, drawn in 16 steps: the change frame and
		// the 5 steps of the first 480 ms
		expect(result.first).toBeGreaterThanOrEqual(5);
		expect(result.first).toBeLessThanOrEqual(8);
		expect(result.finished).toBe(1);
	});
}

test("SS-10688 an outline with a pulse keeps drawing", async ({page}) => {
	await prepare(page, {type: "OUTLINE", properties: {pulseSpeed: 1}});
	const result = await hideAndCount(page);
	expect(result.first).toBe(30);
});
