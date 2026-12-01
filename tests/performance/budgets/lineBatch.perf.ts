import {expect, test, type Page} from "@playwright/test";
import {AEC_DEFAULT} from "../fixtures/aecScene";
import {openViewer} from "../fixtures/probe";
import {
	compare,
	Counters,
	createScene,
	isSoftwareRenderer,
	measure,
	settle,
	UPDATE,
	writeBaseline,
} from "./harness";

/**
 * Line objects (SS-10561). 300 line objects with one material are added to
 * the facade scene. They are drawn as one batch: the draw calls of a frame
 * grow by one per chunk, not by one per line object. Software-safe: shadows
 * are off and nothing here is a pixel or a time.
 */
async function addLines(page: Page) {
	await page.evaluate(() => {
		const SDV = (window as any).SDV;
		const material = new SDV.MaterialBasicLineData({color: "#336699"});
		for (let i = 0; i < 300; i++) {
			const positions = new Float32Array([
				i * 0.1,
				0,
				0,
				i * 0.1 + 0.05,
				0,
				0.5,
				i * 0.1,
				0.1,
				0,
				i * 0.1 + 0.05,
				0.1,
				0.5,
			]);
			const geometry = new SDV.GeometryData(
				new SDV.PrimitiveData({
					POSITION: new SDV.AttributeData(
						positions,
						3,
						12,
						0,
						4,
						false,
						positions.length,
					),
				}),
				SDV.PRIMITIVE_MODE.LINES,
			);
			geometry.material = material;
			const node = new SDV.TreeNode(`lineBatch${i}`);
			node.addData(geometry);
			SDV.sceneTree.root.addChild(node);
		}
		SDV.sceneTree.root.updateVersion();
		(window as any).__probe.viewport.update();
	});
}

async function collectLineBatch(page: Page): Promise<Counters> {
	await createScene(
		page,
		{id: "lineBatch", shadows: false, ssao: false},
		AEC_DEFAULT,
	);
	await settle(page);
	const base = await page.evaluate(
		() => (window as any).__probe.stats().batchedMeshes,
	);
	const counters = await measure(page, "lines", () => addLines(page));
	const stats = await page.evaluate(() => (window as any).__probe.stats());
	expect(
		stats.batchedMeshes,
		"the line objects are not batched",
	).toBeGreaterThan(base);
	return counters;
}

test("budget: AEC facade, lineBatch", async ({page}) => {
	await page.clock.install({time: new Date("2026-01-01T00:00:00Z")});
	await openViewer(page, "/index.html", {counters: true});
	if (await isSoftwareRenderer(page)) test.setTimeout(900_000);

	const counters = await collectLineBatch(page);
	if (UPDATE) {
		writeBaseline("lineBatch", counters);
		return;
	}
	expect(compare("lineBatch", counters).join("\n")).toBe("");
});
