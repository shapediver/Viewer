import {expect, type Page} from "@playwright/test";
import {AEC_DEFAULT} from "../fixtures/aecScene";
import {openViewer} from "../fixtures/probe";
import {test} from "./harness";

/**
 * SS-10835: three.js rebuilds its render list in scene order on every
 * `renderer.render` and sorts it from scratch (about n log n comparator
 * calls per list). The renderer seeds each list with the order of its last
 * sort, so an unchanged view costs n - 1 comparator calls per list. A small
 * camera move costs about 5 n on the AEC facade (measured about 12,400 for
 * 2,563 items), well below a sort from scratch (about 20,900). The draw
 * order stays the same.
 *
 * The counter wraps the comparator three.js passes to `Array.prototype.sort`
 * for arrays of render items (a custom comparator from `setOpaqueSort` would
 * turn the seeding off). Counts only, software-safe: shadows are off.
 */

/**
 * Waits until the viewer drew no pass for half a second (at most `maxMs`).
 * The probe records every `renderer.render`.
 */
async function waitIdle(page: Page, maxMs = 20000): Promise<void> {
	await page.evaluate(async (limit) => {
		const passes = (window as any).__probe.passes;
		const start = performance.now();
		let last = performance.now();
		let count = passes.length;
		while (performance.now() - start < limit) {
			await new Promise((r) => requestAnimationFrame(r));
			if (passes.length !== count) {
				count = passes.length;
				last = performance.now();
			} else if (performance.now() - last > 500) return;
		}
	}, maxMs);
}

/** Opens the AEC fixture and installs `window.__sorts`. */
async function openCounting(page: Page, ssao = false): Promise<void> {
	await openViewer(page, "/index.html", {counters: true});
	await page.evaluate(
		([v, options]) => (window as any).__probe.create(v, options),
		[
			{id: ssao ? "ssao" : "noShadows", shadows: false, ssao},
			{...AEC_DEFAULT},
		] as const,
	);
	// the viewer settled: no frame is drawn any more
	await waitIdle(page);
	await page.evaluate(async () => {
		for (let i = 0; i < 5; i++)
			await new Promise((resolve) => requestAnimationFrame(resolve));
		const probe = (window as any).__probe;
		const renderer = probe.renderer;
		const scene = probe.scene;
		const camera = probe.viewport.threeJsCoreObjects.camera;
		let calls = 0;
		// three.js 0.184 painterSortStable
		const opaque = (a: any, b: any) => {
			if (a.groupOrder !== b.groupOrder)
				return a.groupOrder - b.groupOrder;
			if (a.renderOrder !== b.renderOrder)
				return a.renderOrder - b.renderOrder;
			if (a.material.id !== b.material.id)
				return a.material.id - b.material.id;
			if (a.materialVariant !== b.materialVariant)
				return a.materialVariant - b.materialVariant;
			if (a.z !== b.z) return a.z - b.z;
			return a.id - b.id;
		};
		// three.js 0.184 reversePainterSortStable
		const transparent = (a: any, b: any) => {
			if (a.groupOrder !== b.groupOrder)
				return a.groupOrder - b.groupOrder;
			if (a.renderOrder !== b.renderOrder)
				return a.renderOrder - b.renderOrder;
			if (a.z !== b.z) return b.z - a.z;
			return a.id - b.id;
		};
		// counts the comparator calls of three.js's own list sorts: the
		// arrays it sorts hold render items, the test's copies are not counted
		const nativeSort = Array.prototype.sort;
		let counting = true;
		Array.prototype.sort = function (this: any[], compare?: any) {
			const first = this[0];
			if (
				counting &&
				compare &&
				first &&
				typeof first === "object" &&
				"groupOrder" in first &&
				"object" in first &&
				compare !== opaque &&
				compare !== transparent
			)
				return nativeSort.call(this, (a: any, b: any) => {
					calls++;
					return compare(a, b);
				});
			return nativeSort.call(this, compare);
		};
		const list = () => renderer.renderLists.get(scene, 0);
		(window as any).__sorts = {
			opaque,
			transparent,
			list,
			/** Comparator calls of one `renderer.render` and the list lengths. */
			render() {
				calls = 0;
				renderer.render(scene, camera);
				const l = list();
				return {
					calls,
					opaque: l.opaque.length,
					transmissive: l.transmissive.length,
					transparent: l.transparent.length,
				};
			},
			/** Turns the camera by `degrees` around the vertical axis. */
			turn(degrees: number) {
				const angle = (degrees * Math.PI) / 180;
				const axis = camera.up.clone();
				camera.position.applyAxisAngle(axis, angle);
				camera.rotateOnWorldAxis(axis, angle);
				camera.updateMatrixWorld(true);
			},
			/**
			 * Wraps the sort of the main list once more, on top of the seeded
			 * one. Before the seeded sort runs it copies the traversal order
			 * of each list and sorts the copies plainly (stable, with the
			 * three.js comparators); the records say whether the seeded
			 * output has the same sequence of (object, material, group).
			 */
			captureOrder() {
				const l = list();
				const seeded = l.sort;
				const tuple = (i: any) =>
					`${i.object.id}:${i.material.id}:${i.group ? i.group.start : -1}`;
				const records: {
					opaque: boolean;
					transmissive: boolean;
					transparent: boolean;
					items: number;
					/** Lengths of the three lists. */
					lengths: number[];
					/** Comparator calls of this sort. */
					calls: number;
					/** The materials of the opaque items. */
					opaqueMaterials: string;
				}[] = [];
				l.sort = function (this: any, o: any, t: any) {
					const input = {
						opaque: this.opaque.slice(),
						transmissive: this.transmissive.slice(),
						transparent: this.transparent.slice(),
					};
					const callsBefore = calls;
					seeded.call(this, o, t);
					const used = calls - callsBefore;
					const same = (
						name: "opaque" | "transmissive" | "transparent",
					) => {
						const plain = input[name].sort(
							name === "opaque" ? o || opaque : t || transparent,
						);
						return (
							plain.map(tuple).join() ===
							this[name].map(tuple).join()
						);
					};
					records.push({
						lengths: [
							this.opaque.length,
							this.transmissive.length,
							this.transparent.length,
						],
						calls: used,
						opaqueMaterials: Array.from(
							new Set(this.opaque.map((i: any) => i.material.id)),
						).join(),
						opaque: same("opaque"),
						transmissive: same("transmissive"),
						transparent: same("transparent"),
						items:
							this.opaque.length +
							this.transmissive.length +
							this.transparent.length,
					});
				};
				return {
					records,
					stop() {
						l.sort = seeded;
					},
				};
			},
			restore() {
				counting = false;
				Array.prototype.sort = nativeSort;
			},
		};
	});
}

/** Comparator calls that sorting lists of these lengths needs at least. */
const linear = (r: {
	opaque: number;
	transmissive: number;
	transparent: number;
}) =>
	[r.opaque, r.transmissive, r.transparent]
		.filter((length) => length > 1)
		.reduce((sum, length) => sum + length - 1, 0);

test("SS-10835 a still camera does not sort again", async ({page}) => {
	await openCounting(page);
	const result = await page.evaluate(() => {
		const sorts = (window as any).__sorts;
		// the scene order is not the depth order of the start camera
		sorts.turn(40);
		const first = sorts.render();
		const second = sorts.render();
		const third = sorts.render();
		sorts.restore();
		return {first, second, third};
	});
	const text = JSON.stringify(result);
	expect(result.second.transparent, text).toBeGreaterThan(1000);
	// a list that is already in order: one comparison per neighbour
	expect(result.second.calls, text).toBe(linear(result.second));
	expect(result.third.calls, text).toBe(linear(result.third));
});

test("SS-10835 a small camera move sorts less than from scratch", async ({
	page,
}) => {
	await openCounting(page);
	const result = await page.evaluate(() => {
		const sorts = (window as any).__sorts;
		sorts.turn(40);
		sorts.render();
		sorts.render();
		sorts.turn(1);
		const moved = sorts.render();
		sorts.turn(1);
		const movedAgain = sorts.render();
		sorts.restore();
		return {moved, movedAgain};
	});
	const text = JSON.stringify(result);
	// Measured on the AEC facade (2,561 transparent items, 2 opaque): a sort
	// from scratch takes about 20,900 calls (0.72 n log2 n), a still camera
	// n - 1, and a move of 1 degree about 12,400 (about 5 n: panes of equal
	// depth in the repeated bays swap places). Without the seed a move
	// costs the same as a sort from scratch, above the bound.
	for (const r of [result.moved, result.movedAgain]) {
		const total = r.opaque + r.transmissive + r.transparent;
		expect(total, text).toBeGreaterThan(1000);
		expect(r.calls, text).toBeLessThan(0.6 * total * Math.log2(total));
	}
});

test("SS-10835 the draw order is the same as an unseeded sort", async ({
	page,
}) => {
	await openCounting(page);
	const result = await page.evaluate(() => {
		const sorts = (window as any).__sorts;
		const capture = sorts.captureOrder();
		// the first render sorts from scratch, then small moves
		sorts.turn(40);
		sorts.render();
		for (let i = 0; i < 5; i++) {
			sorts.turn(2);
			sorts.render();
			sorts.render();
		}
		capture.stop();
		sorts.restore();
		return capture.records;
	});
	const text = JSON.stringify(result);
	expect(result.length, text).toBe(11);
	expect(result[0].items, text).toBeGreaterThan(1000);
	for (const record of result) {
		expect(record.opaque, text).toBe(true);
		expect(record.transmissive, text).toBe(true);
		expect(record.transparent, text).toBe(true);
	}
});

test("SS-10835 the draw order is the same with SSAO swapping materials", async ({
	page,
}) => {
	await openCounting(page, true);
	await page.evaluate(() => {
		const sorts = (window as any).__sorts;
		(window as any).__capture = sorts.captureOrder();
	});
	// the viewer draws: the SSAO normal pass swaps the materials of the
	// meshes between the main passes
	for (let i = 0; i < 4; i++) {
		await page.evaluate(() => (window as any).__probe.orbit(2));
		await waitIdle(page);
	}
	const result = await page.evaluate(() => {
		const capture = (window as any).__capture;
		capture.stop();
		(window as any).__sorts.restore();
		return capture.records;
	});
	const text = JSON.stringify(result);
	// at least a normal pass and a main pass per move
	expect(result.length, text).toBeGreaterThanOrEqual(8);
	// The normal pass really ran with other materials: the opaque items are
	// drawn with more than one set of materials. The normal pass hides the
	// transparent standard and physical glass, so the glass back/front ties
	// never go through a swapping pass here; the Jest tests cover them.
	expect(
		new Set(result.map((r: any) => r.opaqueMaterials)).size,
		text,
	).toBeGreaterThan(1);
	for (const record of result) {
		expect(record.opaque, text).toBe(true);
		expect(record.transmissive, text).toBe(true);
		expect(record.transparent, text).toBe(true);
	}
});

test("SS-10835 a still frame of the viewer sorts every list in order", async ({
	page,
}) => {
	await openCounting(page, true);
	await page.evaluate(() => {
		const sorts = (window as any).__sorts;
		(window as any).__capture = sorts.captureOrder();
		(window as any).__probe.reset();
	});
	// one frame with a still camera, with the SSAO normal pass
	await page.evaluate(() => (window as any).__probe.viewport.render());
	await waitIdle(page);
	const result = await page.evaluate(() => {
		const capture = (window as any).__capture;
		capture.stop();
		(window as any).__sorts.restore();
		return {
			sorts: capture.records,
			frames: (window as any).__probe.frames().length,
		};
	});
	const text = JSON.stringify(result);
	// Measured: `viewport.render()` draws 4 animation frames here (the
	// viewer accumulates), each with 2 sorts of the main list: the main pass
	// (2 opaque, 2,561 transparent items) and the SSAO normal pass (2 opaque
	// items with the normal materials). That is 2,561 + 1 comparator calls
	// per frame.
	expect(result.frames, text).toBeGreaterThanOrEqual(1);
	expect(result.sorts.length, text).toBe(2 * result.frames);
	for (const record of result.sorts) {
		const linearCalls = record.lengths
			.filter((length: number) => length > 1)
			.reduce((sum: number, length: number) => sum + length - 1, 0);
		expect(record.calls, text).toBe(linearCalls);
	}
});

test("SS-10835 a still camera is linear again after a context restore", async ({
	page,
}) => {
	test.setTimeout(240000);
	await openCounting(page);
	await page.evaluate(async () => {
		const probe = (window as any).__probe;
		const canvas = probe.renderer.domElement as HTMLCanvasElement;
		const gl = probe.renderer.getContext();
		const extension = gl.getExtension("WEBGL_lose_context");
		if (!extension) throw new Error("WEBGL_lose_context missing");
		const event = (type: string) =>
			new Promise<void>((resolve) =>
				canvas.addEventListener(type, () => resolve(), {once: true}),
			);
		const lost = event("webglcontextlost");
		extension.loseContext();
		await lost;
		await new Promise((resolve) => setTimeout(resolve, 500));
		const restored = event("webglcontextrestored");
		extension.restoreContext();
		await restored;
	});
	// the viewer draws the scene again (every program compiles again)
	await waitIdle(page, 120000);
	const result = await page.evaluate(() => {
		const sorts = (window as any).__sorts;
		sorts.turn(40);
		const first = sorts.render();
		const second = sorts.render();
		const third = sorts.render();
		sorts.restore();
		return {first, second, third};
	});
	const text = JSON.stringify(result);
	expect(result.second.transparent, text).toBeGreaterThan(1000);
	expect(result.second.calls, text).toBe(linear(result.second));
	expect(result.third.calls, text).toBe(linear(result.third));
});
