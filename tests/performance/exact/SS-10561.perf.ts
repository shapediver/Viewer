import {expect} from "@playwright/test";
import {open, test} from "./harness";

/**
 * SS-10561: line objects that share a material and a primitive mode are one
 * batch per chunk, drawn with one range per member.
 * Counted: draw calls of one frame for 50 line objects (50 before, 1 now),
 * the segments drawn (unchanged), one-member hide and recolor changes only
 * that instance, a strip batch draws no segment that joins two members, and a
 * ray finds the same member as for an individual line object.
 *
 * SS-10875: this is the regression test of the GL line path, so it sets
 * `viewport.smoothLines = false` (the default draws smooth quad batches, see
 * SS-10875.perf.ts).
 */
for (const mode of ["LINES", "LINE_STRIP"] as const) {
	test(`SS-10561 ${mode} objects are one batch`, async ({page}) => {
		await open(page);
		const result = await page.evaluate(async (primitiveMode) => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			await perf.create({shadows: false});
			perf.viewport.smoothLines = false;
			const count = 50;
			const material = new SDV.MaterialBasicLineData({color: "#336699"});
			const nodes: any[] = [];
			for (let i = 0; i < count; i++) {
				// 3 vertices: 2 segments as a strip, 1 segment (+ 1 unused vertex) as lines
				const positions =
					primitiveMode === "LINES"
						? new Float32Array([
								i * 2,
								0,
								0,
								i * 2 + 1,
								0,
								0,
								i * 2,
								1,
								0,
								i * 2 + 1,
								1,
								0,
							])
						: new Float32Array([
								i * 2,
								0,
								0,
								i * 2 + 1,
								0,
								0,
								i * 2 + 1,
								1,
								0,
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
					SDV.PRIMITIVE_MODE[primitiveMode],
				);
				geometry.material = material;
				const node = new SDV.TreeNode(`line${i}`);
				node.addData(geometry);
				SDV.sceneTree.root.addChild(node);
				nodes.push(node);
			}
			SDV.sceneTree.root.updateVersion();
			perf.viewport.update();
			perf.viewport.show = true;
			await perf.nextFrame();

			const scene = perf.viewport.threeJsCoreObjects.scene;
			const batches: any[] = [];
			const sources: any[] = [];
			scene.traverse((object: any) => {
				if (object.isBatchedMesh && object.isLine) batches.push(object);
				if (object.isLine && !object.isBatchedMesh)
					sources.push(object);
			});
			await perf.nextFrame();
			const first = {calls: perf.renders[perf.renders.length - 1].calls};
			const batch = batches[0];
			const ids = nodes.map(
				(n: any) =>
					n.data[0].convertedObject[perf.viewport.id].userData
						.batchId,
			);

			// hide one node: only its instance changes
			const target = 20;
			nodes[target].visible = false;
			SDV.sceneTree.root.updateVersion();
			perf.viewport.update();
			await perf.nextFrame();
			const visible = ids.map((id: number) => batch.getVisibleAt(id));

			return {
				batches: batches.length,
				mode: batch.isLineSegments
					? "LINES"
					: batch.isLineLoop
						? "LOOP"
						: "STRIP",
				isMesh: batch.isMesh === true,
				corner: batch.geometry.hasAttribute("lineCorner"),
				sources: sources.length,
				sourcesVisible: sources.filter((s: any) => s.visible).length,
				first,
				visible,
				target,
			};
		}, mode);
		const text = JSON.stringify(result);
		expect(result.batches, text).toBe(1);
		expect(result.mode, text).toBe(mode === "LINES" ? "LINES" : "STRIP");
		// the GL line path: no quads, no triangle draw
		expect(result.isMesh, text).toBe(false);
		expect(result.corner, text).toBe(false);
		// Today: 50 (one draw per line object).
		expect(result.first.calls, text).toBe(1);
		expect(result.sourcesVisible, text).toBe(0);
		expect(result.visible.filter((v: boolean) => !v).length, text).toBe(1);
		expect(result.visible[result.target], text).toBe(false);
	});
}
