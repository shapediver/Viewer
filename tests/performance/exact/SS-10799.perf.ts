import {expect, type Page} from "@playwright/test";
import {open, test} from "./harness";

/**
 * SS-10799: picking and hovering a static batch tested every member. three.js
 * `BatchedMesh.raycast` rebuilds a matrix, a box and a sphere for each member
 * and calls `Mesh.raycast` for each, so one pick through a batch of thousands
 * of boxes cost thousands of mesh tests. Now a box tree per batch finds the
 * members whose box the ray hits, and only those are tested.
 *
 * The scene: N boxes on a grid, one distinct geometry each and one material,
 * which the static batching turns into one `SDBatchedMesh`. Per pick and per
 * hover through the middle of a box, on 1,000 and on 4,000 boxes, counted:
 * - `Mesh.raycast` calls (the raycast of `Mesh.prototype`, found as the
 *   prototype in front of the one of `Object3D` on the chain of the batch).
 * It is a small constant, the same for both sizes. The pick tree is not
 * rebuilt by them: hovers hide and show members and write their matrix, which
 * must not move it. Nothing here is timed.
 */

type Work = {
	batches: number;
	members: number;
	picks: string[];
	pick: number;
	hovers: string[];
	hover: number;
	pickBuilds: number;
	hoverBuilds: number;
	hoverListChanges: number;
};

const PICKED = [0, 7, 123, 999];
const PICKS = 5;

async function measure(page: Page, count: number): Promise<Work> {
	await open(page);
	return page.evaluate(
		async ({count, picked, picks}) => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			const {InteractionEngine, HoverManager, InteractionData} = (
				window as any
			).SDVInteractions;
			await perf.create({shadows: false});
			const material = new SDV.MaterialStandardData({color: "#66cc88"});
			const columns = Math.ceil(Math.sqrt(count));
			const nodes: any[] = [];
			for (let i = 0; i < count; i++) {
				const x = (i % columns) * 2;
				const y = Math.floor(i / columns) * 2;
				const geometry = perf.boxGeometry(
					[x - 0.6, y - 0.6, 0],
					[x + 0.6, y + 0.6, 0.8],
				);
				geometry.material = material;
				const node = new SDV.TreeNode(`b${i}`);
				node.addData(geometry);
				node.addData(new InteractionData({hover: true}));
				SDV.sceneTree.root.addChild(node);
				nodes.push(node);
			}
			SDV.sceneTree.root.updateVersion();
			perf.viewport.update();
			perf.viewport.show = true;
			await perf.nextFrame();
			// Straight from above, a little tilted.
			const extent = columns * 2;
			await perf.viewport.camera.set(
				[extent / 2, extent / 2 - extent * 0.05, extent * 1.3],
				[extent / 2, extent / 2, 0],
				{duration: 0},
			);
			await perf.nextFrame();

			const viewportId = perf.viewport.id;
			const found = new Set<any>();
			let sameBatch = 0;
			for (const node of nodes)
				for (const data of node.data) {
					const batch =
						data.convertedObject?.[viewportId]?.userData
							?.batchedMesh;
					if (batch) {
						found.add(batch);
						sameBatch++;
					}
				}
			if (found.size !== 1) throw new Error(`batches: ${found.size}`);
			const batch: any = [...found][0];
			const members = batch._instanceInfo.filter(
				(i: any) => i.active,
			).length;
			if (sameBatch !== count) throw new Error(`in batch: ${sameBatch}`);

			// Mesh.prototype is the one in front of Object3D's on the chain.
			const owners: any[] = [];
			for (
				let proto = Object.getPrototypeOf(batch);
				proto;
				proto = Object.getPrototypeOf(proto)
			)
				if (Object.prototype.hasOwnProperty.call(proto, "raycast"))
					owners.push(proto);
			const meshProto = owners[owners.length - 2];
			const original = meshProto.raycast;
			let calls = 0;
			meshProto.raycast = function (this: any, ...args: any[]) {
				calls++;
				return original.apply(this, args);
			};

			const engine = new InteractionEngine(perf.viewport);
			const hover = new HoverManager();
			hover.effectMaterial = new SDV.MaterialStandardData({
				color: "#dddddd",
			});
			engine.addInteractionManager(hover);
			const hovered: string[] = [];
			SDV.addListener(SDV.EVENTTYPE.INTERACTION.HOVER_ON, (e: any) =>
				hovered.push(...(e.nodes ?? []).map((n: any) => n.name)),
			);
			// The middle of the top of a box, where it is on the screen.
			const screen = (index: number) => {
				const x = (index % columns) * 2;
				const y = Math.floor(index / columns) * 2;
				return perf.viewport.convert3Dto2D([x, y, 0.8]).client;
			};
			const move = (x: number, y: number) =>
				engine.onPointerMove(
					new PointerEvent("pointermove", {
						clientX: x,
						clientY: y,
						pointerId: 1,
						buttons: 0,
					}),
				);
			const pickAt = (p: number[]) => {
				const ray = perf.viewport.pointerEventToRay({
					clientX: p[0],
					clientY: p[1],
				});
				return perf.viewport.raytraceScene(ray.origin, ray.direction);
			};

			// warm-up: builds the node hierarchy and the box tree
			const warm = screen(0);
			pickAt(warm);
			move(warm[0], warm[1]);
			move(1, 1);
			await perf.nextFrame();
			// The first pick after a change is three.js's, the next one builds
			// the tree.
			pickAt(warm);
			pickAt(warm);
			const builds0 = batch.pickTreeBuilds;
			if (builds0 < 1) throw new Error("no pick tree after the warm-up");

			const points = picked.map((index: number) => screen(index));
			const pickNames: string[] = [];
			calls = 0;
			for (let k = 0; k < picks; k++)
				for (const p of points) {
					const hits = pickAt(p);
					if (k === 0) pickNames.push(hits[0]?.node.name ?? "-");
				}
			const pick = calls / (picks * points.length);
			const pickBuilds = batch.pickTreeBuilds - builds0;
			const builds1 = batch.pickTreeBuilds;

			// Each hover starts from the empty corner, and only the move onto
			// the box is counted.
			hovered.length = 0;
			const list0 = batch.listVersion;
			let hoverCalls = 0;
			for (const p of points) {
				move(1, 1);
				calls = 0;
				move(p[0], p[1]);
				hoverCalls += calls;
			}
			meshProto.raycast = original;
			return {
				batches: found.size,
				members,
				picks: pickNames,
				pick,
				hovers: hovered.filter((n, i) => n !== hovered[i - 1]),
				hover: hoverCalls / points.length,
				pickBuilds,
				hoverBuilds: batch.pickTreeBuilds - builds1,
				hoverListChanges: batch.listVersion - list0,
			};
		},
		{count, picked: PICKED, picks: PICKS},
	);
}

test("SS-10799 a pick or hover through a batch tests a constant number of members", async ({
	page,
	browser,
}) => {
	const small = await measure(page, 1000);
	const largePage = await browser.newPage();
	const large = await measure(largePage, 4000);
	await largePage.close();
	const context = JSON.stringify({small, large});

	// The fixture is what it should be: one batch with all the boxes, and
	// the pick and the hover find the box under the pointer.
	expect(small.batches, context).toBe(1);
	expect(large.batches, context).toBe(1);
	expect(small.members, context).toBe(1000);
	expect(large.members, context).toBe(4000);
	const names = PICKED.map((i) => `b${i}`);
	expect(small.picks, context).toEqual(names);
	expect(large.picks, context).toEqual(names);
	expect(small.hovers, context).toEqual(names);
	expect(large.hovers, context).toEqual(names);

	// A small constant, the same at 1,000 and at 4,000 members.
	// At least one, so a counter that was not installed cannot pass.
	expect(small.pick, context).toBeGreaterThanOrEqual(1);
	expect(large.pick, context).toBeGreaterThanOrEqual(1);
	expect(small.hover, context).toBeGreaterThanOrEqual(1);
	expect(large.hover, context).toBeGreaterThanOrEqual(1);
	expect(small.pick, context).toBeLessThanOrEqual(2);
	expect(large.pick, context).toBeLessThanOrEqual(2);
	expect(small.hover, context).toBeLessThanOrEqual(2);
	expect(large.hover, context).toBeLessThanOrEqual(2);
	expect(small.pickBuilds, context).toBe(0);
	expect(large.pickBuilds, context).toBe(0);
	// The hovers really hid and showed members (each hover hides on the way
	// in and shows on the way out, and the last one is still on), so no
	// rebuild is not just nothing happening.
	expect(small.hoverListChanges, context).toBeGreaterThanOrEqual(
		2 * PICKED.length - 1,
	);
	expect(large.hoverListChanges, context).toBeGreaterThanOrEqual(
		2 * PICKED.length - 1,
	);
	expect(small.hoverBuilds, context).toBe(0);
	expect(large.hoverBuilds, context).toBe(0);
	expect(small.pick, context).toBe(large.pick);
	expect(small.hover, context).toBe(large.hover);
});
