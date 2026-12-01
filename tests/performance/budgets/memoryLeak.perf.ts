import {expect, test, type Page} from "@playwright/test";
import {AEC_DEFAULT} from "../fixtures/aecScene";
import {
	collectGarbage,
	gpuMemory,
	jsHeap,
	megabytes,
	type JsHeap,
} from "../fixtures/memory";
import {openViewer, type SceneVariant} from "../fixtures/probe";
import {installOutputs} from "../fixtures/sessionOutputs";
import base from "../playwright.config";
import {createScene, isSoftwareRenderer, settle, UPDATE} from "./harness";

/**
 * Leak test (SS-10582). Users change parameters many times in one visit, so
 * what a computation leaves behind adds up.
 *
 * The scene is a smaller session of the kind `outputReplaced` uses
 * (`fixtures/sessionOutputs.ts`): outputs of 2, 1 and 1 floors on a
 * 640 x 360 canvas. What a computation leaks does not depend on the size of the
 * scene. Each computation replaces the same 1-floor output with new geometry
 * of the same size, as the session engine does, and lets the picture settle.
 * Memory is read after computation 10 (caches and programs are warm by then),
 * midway and after the last one:
 * - the GPU allocations and three.js' counts must be equal;
 * - the JavaScript heap after a forced garbage collection may grow by at
 *   most `HEAP_TOLERANCE` in all, and not by more than `HEAP_TREND_BYTES` in
 *   both halves.
 *
 * Not a budget: there is no baseline, the test passes or fails, and
 * `UPDATE_BUDGETS=1` skips it. `LEAK_COMPUTATIONS` sets the number of
 * computations: 100 by default, 40 on a software renderer. 100 took 5 minutes
 * on SwiftShader on a fast desktop, and the CI budgets job (20 minutes, about
 * 5.5 of them used by the other budgets) runs on slower machines.
 *
 * Each computation runs a short soft-shadow fade (`LEAK_FADE_MS`) instead of
 * the viewer's 1.5 s one (SS-10699). With shadows and ambient occlusion the
 * full fade draws 98 frames per computation, and 100 computations did not fit
 * the time limit while other work ran on the machine. The short fade still
 * runs every step of the fade, in 11 frames. Every computation must draw as
 * many frames as computation 10 and then stop drawing.
 */

function computationCount(software: boolean) {
	return Number(process.env.LEAK_COMPUTATIONS ?? (software ? 40 : 100));
}
const CHECKPOINT = 10;
const FLOORS = [2, 1, 1];
/** The output that is replaced: a 1-floor output. */
const OUTPUT = 1;
/** Heap growth allowed between the two readings: the larger of the two. */
const HEAP_TOLERANCE = {bytes: 1024 * 1024, share: 0.01};
/**
 * A slow leak stays under `HEAP_TOLERANCE` (1 MB over 90 computations lets
 * about 11 KB per computation through), but grows in both halves of the run.
 * The test fails when the heap grows by more than this in each half, about
 * 6 KB per computation at the default count.
 */
const HEAP_TREND_BYTES = 256 * 1024;
/**
 * Soft-shadow fade of the viewport during the run, in ms (the viewer's default
 * is 1500). Not 0: a fade of 0 draws only the settled frame and skips the
 * per-frame updates of the fade.
 */
const LEAK_FADE_MS = 100;
/**
 * Fake time per settle pass of a computation: the beauty delay (50 ms), the
 * fade (`LEAK_FADE_MS`) and a margin.
 */
const LEAK_SETTLE_MS = 500;
/** Fake time after a computation in which the viewer must not draw. */
const SETTLED_CHECK_MS = 200;

/**
 * V8 without its optimizing compilers. Over the run they keep compiling more
 * of the viewer's functions, and that code is on the heap too: about 0.5 MB
 * in the first half and 0.25 MB in the second with shadows and ambient
 * occlusion, while every kind of JavaScript object stayed flat (SS-10613,
 * heap snapshots). The interpreter and the baseline compiler stay on.
 */
test.use({
	launchOptions: {
		args: [
			...((base.use?.launchOptions?.args as string[] | undefined) ?? []),
			"--js-flags=--no-opt --no-maglev",
		],
	},
});

const VARIANTS: SceneVariant[] = [
	// Software-safe: runs on SwiftShader too.
	{id: "memoryLeak", shadows: false, ssao: false},
	// Shadow maps and ambient occlusion targets. GPU only.
	{id: "memoryLeakShadowsSsao", shadows: true, ssao: true},
];

async function hoverOnce(page: Page) {
	const box = await page.evaluate(() => (window as any).__probe.canvasRect());
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.clock.runFor(100);
	expect(
		await page.evaluate(() => (window as any).__update.state.hovers),
		"the hover before the first computation hit no output",
	).toBeGreaterThan(0);
	await page.mouse.move(box.x + 2, box.y + 2);
	await page.clock.runFor(100);
}

/** Runs one computation and returns the number of frames it drew. */
async function compute(page: Page, computation: number) {
	await page.evaluate((i) => (window as any).__update.prepare(i), OUTPUT);
	await page.evaluate((i) => (window as any).__update.replace(i), OUTPUT);
	// Until settled: shader compiles, the beauty render and the blend.
	for (let pass = 0; pass < 2; pass++) {
		await page.waitForFunction(() =>
			(window as any).__probe.programsReady(),
		);
		await page.clock.runFor(LEAK_SETTLE_MS);
	}
	const frames: number = await page.evaluate(
		() => (window as any).__probe.frames().length,
	);
	// The probe keeps a record of every pass drawn; drop it, it is not the
	// viewer's memory.
	await page.evaluate(() => (window as any).__probe.reset());
	// A computation that still draws has not settled: the next one would
	// start in the middle of its fade. A program still compiling holds frames
	// back in real time; wait for it, so the check does not depend on the
	// speed of the driver.
	await page.waitForFunction(() => (window as any).__probe.programsReady());
	await page.clock.runFor(SETTLED_CHECK_MS);
	expect(
		await page.evaluate(() => (window as any).__probe.frames().length),
		`computation ${computation} still draws ${SETTLED_CHECK_MS} ms after its settle time: it did not settle within 2 x ${LEAK_SETTLE_MS} ms`,
	).toBe(0);
	// The tree nodes of the replaced output are garbage now. Collect them
	// before the next computation: the viewer's classes keep their private
	// fields in WeakMaps (one per field, TypeScript's ES2015 output), and V8
	// does not shrink those tables after a collection. Garbage left over
	// several computations grows them by megabytes that no reading can tell
	// apart from a leak (SS-10613).
	await collectGarbage(page);
	return frames;
}

async function snapshot(page: Page) {
	const counters = await gpuMemory(page, "memory");
	const scene = await page.evaluate(() => {
		const stats = (window as any).__probe.stats();
		return {
			"memory.scene.meshes": stats.meshes as number,
			"memory.scene.batchedMeshes": stats.batchedMeshes as number,
			"memory.scene.materials": stats.materials as number,
			"memory.scene.treeNodes": stats.treeNodes as number,
		};
	});
	return {counters: {...counters, ...scene}, heap: await jsHeap(page)};
}

function describe(
	label: string,
	counters: Record<string, number>,
	heap: JsHeap,
) {
	return `${label}: ${JSON.stringify({
		gpuMB: megabytes(counters["memory.gpu.totalBytes"]),
		heapMB: megabytes(heap.usedBytes),
		backingStorageMB: megabytes(heap.backingStorageBytes),
	})}`;
}

for (const variant of VARIANTS) {
	test(`leak: AEC facade, ${variant.id}`, async ({page}) => {
		test.skip(UPDATE, "No baseline: UPDATE_BUDGETS has nothing to write.");
		await page.setViewportSize({width: 640, height: 360});
		await page.clock.install({time: new Date("2026-01-01T00:00:00Z")});
		await openViewer(page, "/index.html", {counters: true});
		const software = await isSoftwareRenderer(page);
		const COMPUTATIONS = computationCount(software);
		expect(
			COMPUTATIONS,
			`LEAK_COMPUTATIONS must be above ${CHECKPOINT}`,
		).toBeGreaterThan(CHECKPOINT);
		test.skip(
			variant.shadows && software,
			"This viewer disables shadows on a software renderer.",
		);
		test.setTimeout(1_200_000);

		await page.evaluate(installOutputs, FLOORS);
		await createScene(page, variant, AEC_DEFAULT);
		// As in `outputReplaced`: the standard lights of a session, and hover
		// on the outputs with one hover before the first computation, so the
		// pick indexes exist and every computation has to update them.
		await page.evaluate(() => {
			(window as any).__probe.viewport.createLightScene({standard: true});
			(window as any).__update.setupHover();
		});
		await settle(page);
		await hoverOnce(page);
		// After `settle`: the settings the viewer loads with the scene set the
		// fade back to its default.
		await page.evaluate((ms) => {
			(window as any).__probe.viewport.beautyRenderBlendingDuration = ms;
		}, LEAK_FADE_MS);

		const midpoint = Math.round((CHECKPOINT + COMPUTATIONS) / 2);
		let warm: Awaited<ReturnType<typeof snapshot>> | undefined;
		let mid: Awaited<ReturnType<typeof snapshot>> | undefined;
		let warmFrames = 0;
		for (let computation = 1; computation <= COMPUTATIONS; computation++) {
			const frames = await compute(page, computation);
			if (computation === CHECKPOINT) {
				warmFrames = frames;
				warm = await snapshot(page);
				const line = `${variant.id}: ${frames} frames per computation`;
				console.log(line);
				test.info().annotations.push({
					type: "frames",
					description: line,
				});
				// With shadows and ambient occlusion the fade draws more than
				// the settled frame; without them nothing fades.
				if (variant.shadows || variant.ssao)
					expect(
						frames,
						"the fade drew no frames after the settled one",
					).toBeGreaterThan(1);
			}
			if (computation > CHECKPOINT)
				expect(
					frames,
					`computation ${computation} drew another number of frames than computation ${CHECKPOINT}`,
				).toBe(warmFrames);
			if (computation === midpoint) mid = await snapshot(page);
		}
		const last = await snapshot(page);
		if (!warm || !mid) throw new Error("No reading after the checkpoint.");

		for (const line of [
			describe(
				`${variant.id} after ${CHECKPOINT}`,
				warm.counters,
				warm.heap,
			),
			describe(`${variant.id} after ${midpoint}`, mid.counters, mid.heap),
			describe(
				`${variant.id} after ${COMPUTATIONS}`,
				last.counters,
				last.heap,
			),
		]) {
			console.log(line);
			test.info().annotations.push({type: "memory", description: line});
		}

		expect(
			mid.counters,
			`GPU allocations or scene counts after computation ${midpoint} differ from those after computation ${CHECKPOINT}`,
		).toEqual(warm.counters);
		expect(
			last.counters,
			`GPU allocations or scene counts after computation ${COMPUTATIONS} differ from those after computation ${CHECKPOINT}`,
		).toEqual(warm.counters);
		const halves = [
			mid.heap.totalBytes - warm.heap.totalBytes,
			last.heap.totalBytes - mid.heap.totalBytes,
		];
		expect(
			Math.min(...halves),
			`The heap grew in both halves of the run (${halves.map(megabytes).join(" MB, ")} MB), each more than ${megabytes(HEAP_TREND_BYTES)} MB`,
		).toBeLessThanOrEqual(HEAP_TREND_BYTES);
		const growth = last.heap.totalBytes - warm.heap.totalBytes;
		const allowed = Math.max(
			HEAP_TOLERANCE.bytes,
			warm.heap.totalBytes * HEAP_TOLERANCE.share,
		);
		expect(
			growth,
			`The heap grew by ${megabytes(growth)} MB from computation ${CHECKPOINT} to ${COMPUTATIONS}, more than ${megabytes(allowed)} MB`,
		).toBeLessThanOrEqual(allowed);
	});
}
