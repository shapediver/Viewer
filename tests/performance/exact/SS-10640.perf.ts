import {expect, type Page} from "@playwright/test";
import {installGeometryIndexWork} from "../fixtures/counters/picking";
import {open, test} from "./harness";

/**
 * SS-10640: a ray that reaches a mesh tests the triangles near it, and a ray
 * that reaches a point object tests the chunks of points near it, not every
 * triangle or point (`window.__indexWork`, from `fixtures/counters/picking.ts`).
 *
 * One flat mesh and one point sheet run at two sizes (20,000 and 200,000
 * triangles, 50,000 and 500,000 points). Per pick:
 * - before the index is built (the first picks) every triangle or point is
 *   tested, as before,
 * - after it, `trianglesTested` and `pointsTested` are within a factor of 2
 *   between the two sizes,
 * and the hits (node, distance, point, normal) are the same before and after.
 */

type Work = {trianglesTested: number; pointsTested: number};
type Result = {
	built: boolean;
	before: Work;
	after: Work;
	hitsBefore: string;
	hitsAfter: string;
	hitCount: number;
};

async function measure(
	page: Page,
	kind: "mesh" | "points",
	size: number,
): Promise<Result> {
	await open(page);
	await page.evaluate(installGeometryIndexWork);
	return page.evaluate(
		async ({kind, size}) => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			const work = (window as any).__indexWork;
			await perf.create({shadows: false});
			const SIDE = 1000;
			const attribute = (array: any, itemSize: number, stride: number) =>
				new SDV.AttributeData(
					array,
					itemSize,
					stride,
					0,
					array.length / itemSize,
					false,
					array.length,
				);
			let geometry: any;
			if (kind === "mesh") {
				// A flat sheet with a small ripple: `size` triangles.
				const cells = Math.round(Math.sqrt(size / 2));
				const positions = new Float32Array((cells + 1) ** 2 * 3);
				for (let j = 0; j <= cells; j++)
					for (let i = 0; i <= cells; i++) {
						const k = (j * (cells + 1) + i) * 3;
						positions[k] = (i / cells) * SIDE;
						positions[k + 1] = (j / cells) * SIDE;
						positions[k + 2] =
							Math.sin(i * 0.3) * Math.cos(j * 0.3);
					}
				const indices = new Uint32Array(cells * cells * 6);
				let n = 0;
				for (let j = 0; j < cells; j++)
					for (let i = 0; i < cells; i++) {
						const a = j * (cells + 1) + i;
						const b = a + 1;
						const c = a + cells + 1;
						const d = c + 1;
						indices.set([a, b, d, a, d, c], n);
						n += 6;
					}
				geometry = new SDV.GeometryData(
					new SDV.PrimitiveData(
						{POSITION: attribute(positions, 3, 12)},
						attribute(indices, 1, 4),
					),
					SDV.PRIMITIVE_MODE.TRIANGLES,
				);
				geometry.material = new SDV.MaterialStandardData({
					color: "#66cc88",
					side: SDV.MATERIAL_SIDE.DOUBLE,
				});
			} else {
				// A jittered grid of `size` points, 1000 x 1000 units.
				const columns = Math.round(Math.sqrt(size));
				const positions = new Float32Array(columns * columns * 3);
				let seed = 12345;
				const next = () => {
					seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
					return (seed >>> 0) / 4294967296;
				};
				for (let j = 0; j < columns; j++)
					for (let i = 0; i < columns; i++) {
						const k = (j * columns + i) * 3;
						positions[k] = ((i + next()) / columns) * SIDE;
						positions[k + 1] = ((j + next()) / columns) * SIDE;
						positions[k + 2] = next();
					}
				geometry = new SDV.GeometryData(
					new SDV.PrimitiveData({
						POSITION: attribute(positions, 3, 12),
					}),
					SDV.PRIMITIVE_MODE.POINTS,
				);
				geometry.material = new SDV.MaterialPointData({
					color: "#ffffff",
				});
			}
			const node = new SDV.TreeNode("big");
			node.addData(geometry);
			SDV.sceneTree.root.addChild(node);
			SDV.sceneTree.root.updateVersion();
			perf.viewport.update();
			perf.viewport.show = true;
			await perf.viewport.camera.zoomTo(undefined, {duration: 0});
			await perf.nextFrame();

			// Straight down at five places of the sheet.
			const rays = [
				[100.3, 200.7],
				[500.1, 500.9],
				[900.6, 100.2],
				[250.4, 750.5],
				[640.2, 330.8],
			].map(([x, y]) => ({origin: [x, y, 50], direction: [0, 0, -1]}));
			const round = (v: number) => Math.round(v * 1e3) / 1e3 + 0;
			const pickAll = () =>
				rays.map((ray) =>
					perf.viewport
						.raytraceScene(ray.origin, ray.direction)
						.map((hit: any) => ({
							node: hit.node.name,
							distance: round(hit.distance),
							point: hit.point
								? Array.from(hit.point as number[]).map(round)
								: null,
							normal: hit.normal
								? Array.from(hit.normal as number[]).map(round)
								: null,
						})),
				);

			// The first pick builds the hierarchy and meets the geometry.
			pickAll();
			work.reset();
			const hitsBefore = pickAll();
			const b = work.read();
			const built = await work.whenBuilt(1);
			work.reset();
			const hitsAfter = pickAll();
			const a = work.read();
			return {
				built,
				before: {
					trianglesTested: b.trianglesTested / rays.length,
					pointsTested: b.pointsTested / rays.length,
				},
				after: {
					trianglesTested: a.trianglesTested / rays.length,
					pointsTested: a.pointsTested / rays.length,
				},
				hitsBefore: JSON.stringify(hitsBefore),
				hitsAfter: JSON.stringify(hitsAfter),
				hitCount: hitsAfter.reduce(
					(sum: number, hits: any[]) => sum + hits.length,
					0,
				),
			};
		},
		{kind, size},
	);
}

/** Within a factor of 2, plus one, of the other size. */
function within2(a: number, b: number) {
	return a <= Math.max(b * 2, b + 1) && b <= Math.max(a * 2, a + 1);
}

for (const [kind, small, large, key] of [
	["mesh", 20000, 200000, "trianglesTested"],
	["points", 50000, 500000, "pointsTested"],
] as const) {
	test(`SS-10640 a pick on a ${kind} tests what is near the ray, not all of it`, async ({
		page,
		browser,
	}) => {
		const a = await measure(page, kind, small);
		const largePage = await browser.newPage();
		const b = await measure(largePage, kind, large);
		await largePage.close();
		const context = JSON.stringify({a, b});

		expect(a.built, context).toBe(true);
		expect(b.built, context).toBe(true);
		// Before the index, a pick tests (nearly) everything.
		expect(a.before[key], context).toBeGreaterThan(small * 0.9);
		expect(b.before[key], context).toBeGreaterThan(large * 0.9);
		// After it, the cost does not grow with the size.
		expect(within2(a.after[key], b.after[key]), context).toBe(true);
		expect(b.after[key], context).toBeLessThan(large / 20);
		// The same hits as before the index, and there are some.
		expect(a.hitsAfter, context).toBe(a.hitsBefore);
		expect(b.hitsAfter, context).toBe(b.hitsBefore);
		expect(a.hitCount, context).toBeGreaterThan(0);
		expect(b.hitCount, context).toBeGreaterThan(0);
	});
}
