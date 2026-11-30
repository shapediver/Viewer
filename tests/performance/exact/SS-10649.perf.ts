import {expect, type Page} from "@playwright/test";
import {createScene, settle, SETTLE_MS} from "../budgets/harness";
import {AEC_DEFAULT, type AecSceneOptions} from "../fixtures/aecScene";
import {openViewer, type SceneVariant} from "../fixtures/probe";
import {test} from "./harness";

/**
 * SS-10649: `viewport.update()` with no node of the tree changed ran no scene
 * update, so `VIEWPORT_UPDATED` carried no `sceneChanges`, and every listener
 * that keeps an index of the tree (animations, cameras, picking, interaction
 * groups) read the whole tree. The indexes now remember the root version they
 * were made for and read nothing when it has not changed. The event payload
 * stays as it was (`sceneChanges` absent).
 *
 * Counted as reads of `node.data` (an algorithm that visits every node reads
 * it once per node), so the count would grow with the scene before the change
 * and is 0 for any size after it.
 */

const VARIANT: SceneVariant = {id: "SS-10649", shadows: false, ssao: false};
const SIZES = [4, 12];

async function open(page: Page, options: AecSceneOptions) {
	await page.clock.install({time: new Date("2026-01-01T00:00:00Z")});
	await openViewer(page, "/index.html");
	await createScene(page, VARIANT, {...options, glassBlend: true});
	await settle(page);
	await page.evaluate(() => (window as any).__probe.trackTreeDataReads());
}

/** Moves the pointer over the canvas, so that the pick and interaction indexes are built. */
async function buildPickIndexes(page: Page) {
	await page.evaluate(() => (window as any).__probe.setupInteraction());
	await page.clock.runFor(SETTLE_MS);
	const box = await page.evaluate(() => (window as any).__probe.canvasRect());
	for (let row = 1; row <= 4; row++)
		for (let column = 1; column <= 4; column++) {
			await page.mouse.move(
				box.x + (box.width * column) / 5,
				box.y + (box.height * row) / 5,
			);
			await page.clock.runFor(32);
		}
	await page.clock.runFor(SETTLE_MS);
}

/** The `node.data` reads of one `viewport.update()` and the events it sent. */
async function bareUpdate(page: Page) {
	return page.evaluate(() => {
		const probe = (window as any).__probe;
		const events: any[] = [];
		const listener = (event: any) => events.push(event);
		(window as any).SDV.addListener(
			(window as any).SDV.EVENTTYPE.VIEWPORT.VIEWPORT_UPDATED,
			listener,
		);
		probe.reset();
		probe.viewport.update();
		const reads = probe.picks().treeDataReads;
		return {
			reads,
			updates: events.length,
			sceneChanges: events.map((e) => e.sceneChanges),
		};
	});
}

for (const built of [false, true]) {
	test(`SS-10649 ${built ? 2 : 1}: a bare update reads no tree data${built ? " with the pick and interaction indexes built" : ""}`, async ({
		page,
		context,
	}) => {
		const results: {reads: number; nodes: number}[] = [];
		for (const floors of SIZES) {
			const current =
				floors === SIZES[0] ? page : await context.newPage();
			await open(current, {...AEC_DEFAULT, floors});
			if (built) await buildPickIndexes(current);
			// One update to settle what a first one reads (cameras, animations).
			await bareUpdate(current);
			const result = await bareUpdate(current);
			// The payload is as before: no report.
			expect(result.updates).toBe(1);
			expect(result.sceneChanges).toEqual([undefined]);
			results.push({
				reads: result.reads,
				nodes: await current.evaluate(
					() => (window as any).__probe.stats().treeNodes,
				),
			});
		}
		expect(results[1].nodes).toBeGreaterThan(results[0].nodes);
		expect(results[0].reads).toBe(0);
		expect(results[1].reads).toBe(0);
	});
}

test("SS-10649 3: a real change still reaches the indexes", async ({page}) => {
	await open(page, {...AEC_DEFAULT, floors: SIZES[0]});
	await buildPickIndexes(page);
	const result = await page.evaluate(() => {
		const probe = (window as any).__probe;
		const target =
			probe.aec.glassNodes[Math.floor(probe.aec.glassNodes.length / 2)];
		probe.reset();
		target.visible = false;
		target.updateVersion();
		probe.viewport.update();
		return probe.picks().treeDataReads;
	});
	// The change is read (the nodes of the scene update), but not the tree.
	expect(result).toBeGreaterThan(0);
	const nodes = await page.evaluate(
		() => (window as any).__probe.stats().treeNodes,
	);
	expect(result).toBeLessThan(nodes);
});
