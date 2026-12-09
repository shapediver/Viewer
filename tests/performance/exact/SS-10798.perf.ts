import {expect, type Page} from "@playwright/test";
import {open, test} from "./harness";

/**
 * SS-10798: highlighting (hover, selection) one member of a static batch made
 * every render walk all children of the member's parent. The member's source
 * mesh was visible again, so the render-list cut of SS-10606 let three.js
 * `projectObject` enter the parent and visit every sibling.
 *
 * Now a member that is individual only because of its effect material is
 * drawn by an overlay mesh under the batch root, and its source mesh stays
 * hidden and out of the walk. N boxes are children of one node (the scene
 * root), one batch. Per render of the main scene, counted like the probe does
 * (`fixtures/probe.ts`: every object three.js enters, none below
 * `visible === false`, counted inside `scene.onBeforeRender`, where the cut
 * objects read `visible === false`), and with the draw calls of that render:
 * - resting,
 * - with one box hovered,
 * - after the hover left again.
 * For 1,000 and for 4,000 boxes the hovered count is the same. It is the
 * resting count plus the overlay, which is the only object that is added,
 * and the overlay is one more draw call. Nothing here is timed.
 */

type Frame = {
	visits: number;
	calls: number;
	/** `visible` of each overlay in the batch root, read inside the render. */
	overlays: boolean[];
};

type Work = {
	three: string;
	batches: number;
	members: number;
	hovered: string[];
	resting: Frame;
	hover: Frame;
	after: Frame;
	instanceVisibleOnHover: boolean;
	instanceVisibleAfter: boolean;
	overlaysOnHover: number;
	overlayDraws: boolean;
	sourceHidden: boolean;
	sourceInBatch: boolean;
	extra?: {
		hoveredNames: string[];
		switched: Frame;
		switchedOverlays: number;
		switchedSource: boolean[];
		hiddenNode: Frame;
		shownNode: Frame;
		removed: Frame;
		removedOverlays: number;
		selectedOverlays: number;
		selectedSource: boolean[];
		selected: Frame;
		deselected: Frame;
		deselectedOverlays: number;
		restingAfter: Frame;
		switchedOtherVisible: boolean;
		switchedIndexVisible: boolean;
		hiddenInstance: boolean;
		shownOneWay: boolean;
		deselectedInstanceVisible: boolean;
		sameBox: {overlays: number; synced: boolean; changed: boolean};
		writes: {frameSync: boolean; shotSync: boolean; restoredSync: boolean};
	};
};

async function measure(
	page: Page,
	count: number,
	extra: boolean,
): Promise<Work> {
	await open(page);
	return page.evaluate(
		async ({count, extra}) => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			const {
				InteractionEngine,
				HoverManager,
				SelectManager,
				InteractionData,
			} = (window as any).SDVInteractions;
			await perf.create({shadows: false});
			const material = new SDV.MaterialStandardData({color: "#66cc88"});
			const columns = Math.ceil(Math.sqrt(count));
			const nodes: any[] = [];
			// All boxes below one node, as in a model: that node is cut.
			const top = new SDV.TreeNode("top");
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
				node.addData(new InteractionData({hover: true, select: true}));
				top.addChild(node);
				nodes.push(node);
			}
			SDV.sceneTree.root.addChild(top);
			SDV.sceneTree.root.updateVersion();
			perf.viewport.update();
			perf.viewport.show = true;
			await perf.nextFrame();
			const extent = columns * 2;
			await perf.viewport.camera.set(
				[extent / 2, extent / 2 - extent * 0.05, extent * 1.3],
				[extent / 2, extent / 2, 0],
				{duration: 0},
			);
			await perf.nextFrame();

			const viewportId = perf.viewport.id;
			const found = new Set<any>();
			for (const node of nodes)
				for (const data of node.data) {
					const batch =
						data.convertedObject?.[viewportId]?.userData
							?.batchedMesh;
					if (batch) found.add(batch);
				}
			const batch: any = [...found][0];
			const batchRoot = batch.parent;
			const members = batch._instanceInfo.filter(
				(i: any) => i.active,
			).length;

			// The walk and the draw calls of the main scene per render.
			const topOf = (object: any) => {
				while (object.parent) object = object.parent;
				return object;
			};
			const mainScene = topOf(batch);
			const overlays = () =>
				batchRoot.children.filter((c: any) => c._source);
			const frames: Frame[] = [];
			const renderer = perf.renderer;
			const original = renderer.render.bind(renderer);
			renderer.render = (scene: any, camera: any) => {
				if (scene !== mainScene) return original(scene, camera);
				const before = scene.onBeforeRender;
				const frame: Frame = {visits: 0, calls: 0, overlays: []};
				const info = renderer.info;
				const callsBefore = info.render.calls;
				scene.onBeforeRender = function (...args: any[]) {
					let visits = 0;
					const stack = [scene];
					while (stack.length > 0) {
						const object = stack.pop();
						visits++;
						if (object.visible === false) continue;
						const children = object.children;
						for (let i = 0; i < children.length; i++)
							stack.push(children[i]);
					}
					frame.visits = visits;
					frame.overlays = overlays().map((c: any) => c.visible);
					return before.apply(this, args);
				};
				try {
					return original(scene, camera);
				} finally {
					scene.onBeforeRender = before;
					frame.calls = info.autoReset
						? info.render.calls
						: info.render.calls - callsBefore;
					frames.push(frame);
				}
			};
			const raf = () =>
				new Promise<void>((resolve) =>
					requestAnimationFrame(() => resolve()),
				);
			// A real render with the current state: wait out the programs of
			// the change, then draw once and read that draw.
			const redraw = async (): Promise<Frame> => {
				await perf.nextFrame();
				// Nothing may redraw now: do not wait the full limit.
				await perf.nextFrame(30);
				frames.length = 0;
				perf.viewport.render();
				await raf();
				await raf();
				if (frames.length === 0) throw new Error("no main render");
				return frames[frames.length - 1];
			};

			const engine = new InteractionEngine(perf.viewport);
			const hover = new HoverManager();
			hover.effectMaterial = new SDV.MaterialStandardData({
				color: "#dddddd",
			});
			engine.addInteractionManager(hover);
			const select = new SelectManager();
			select.deselectOnEmpty = true;
			select.effectMaterial = new SDV.MaterialStandardData({
				color: "#ff8800",
			});
			engine.addInteractionManager(select);
			const hovered: string[] = [];
			SDV.addListener(SDV.EVENTTYPE.INTERACTION.HOVER_ON, (e: any) =>
				hovered.push(...(e.nodes ?? []).map((n: any) => n.name)),
			);
			const event = (type: string, x: number, y: number) =>
				new PointerEvent(type, {
					clientX: x,
					clientY: y,
					pointerId: 1,
					buttons: type === "pointerdown" ? 1 : 0,
				});
			const move = (x: number, y: number) =>
				engine.onPointerMove(event("pointermove", x, y));
			const screen = (index: number) => {
				const x = (index % columns) * 2;
				const y = Math.floor(index / columns) * 2;
				return perf.viewport.convert3Dto2D([x, y, 0.8]).client;
			};
			const meshOf = (index: number) =>
				nodes[index].data[0].convertedObject[viewportId];
			const sourcesAre = (i: number) =>
				overlays().map((c: any) => c._source === meshOf(i));

			const index = 123;
			const point = screen(index);
			const mesh = meshOf(index);
			const batchId = mesh.userData.batchId;

			move(1, 1);
			const resting = await redraw();
			move(point[0], point[1]);
			const hover1 = await redraw();
			const instanceVisibleOnHover = batch.getVisibleAt(batchId);
			const overlaysOnHover = overlays();
			const overlayDraws =
				overlaysOnHover.length === 1 &&
				overlaysOnHover[0]._source === mesh &&
				overlaysOnHover[0].visible === true;
			const sourceHidden = mesh.visible === false;
			const sourceInBatch = Boolean(mesh.userData.batchedMesh);
			move(1, 1);
			const after = await redraw();
			const work: Work = {
				three: (window as any).__THREE__,
				batches: found.size,
				members,
				hovered: [...hovered],
				resting,
				hover: hover1,
				after,
				instanceVisibleOnHover,
				instanceVisibleAfter: batch.getVisibleAt(batchId),
				overlaysOnHover: overlaysOnHover.length,
				overlayDraws,
				sourceHidden,
				sourceInBatch,
			};
			if (!extra) return work;

			// (a) from one box straight onto the next: one overlay, of the
			// second box.
			hovered.length = 0;
			const other = 5;
			const otherId = meshOf(other).userData.batchId;
			move(...(screen(other) as [number, number]));
			await redraw();
			move(point[0], point[1]);
			const switched = await redraw();
			const switchedOverlays = overlays().length;
			const switchedSource = sourcesAre(index);
			const switchedOtherVisible = batch.getVisibleAt(otherId);
			const switchedIndexVisible = batch.getVisibleAt(batchId);
			const hoveredNames = hovered.filter((n, i) => n !== hovered[i - 1]);

			// (b) the hovered node is hidden and shown again.
			const node = nodes[index];
			node.visible = false;
			node.updateVersion();
			perf.viewport.update();
			const hiddenNode = await redraw();
			const hiddenInstance = batch.getVisibleAt(batchId);
			node.visible = true;
			node.updateVersion();
			perf.viewport.update();
			const shownNode = await redraw();
			// Drawn one way: by the batch or by an overlay, not both or neither.
			const shownOneWay =
				batch.getVisibleAt(batchId) !==
				overlays().some((c: any) => c._source === mesh && c.visible);

			// (c) the hovered node leaves the tree.
			top.removeChild(node);
			SDV.sceneTree.root.updateVersion();
			perf.viewport.update();
			const removed = await redraw();
			const removedOverlays = overlays().length;
			move(1, 1);
			const restingAfter = await redraw();

			// (d) one box is selected, the pointer leaves it.
			const selectIndex = 200;
			const target = screen(selectIndex);
			const selectId = meshOf(selectIndex).userData.batchId;
			move(target[0], target[1]);
			await redraw();
			engine.onPointerDown(event("pointerdown", target[0], target[1]));
			engine.onPointerUp(event("pointerup", target[0], target[1]));
			move(1, 1);
			const selected = await redraw();
			const selectedOverlays = overlays().length;
			const selectedSource = sourcesAre(selectIndex);
			// A click on the empty corner clears the selection.
			engine.onPointerDown(event("pointerdown", 1, 1));
			engine.onPointerUp(event("pointerup", 1, 1));
			const deselected = await redraw();
			const deselectedInstanceVisible = batch.getVisibleAt(selectId);
			const deselectedOverlays = overlays().length;

			// (e) a box is hovered, then selected while the pointer stays on it
			// (another effect material): the overlay shows the source's material.
			const same = 300;
			const sameMesh = meshOf(same);
			const samePoint = screen(same);
			move(samePoint[0], samePoint[1]);
			await redraw();
			const hoverMaterial = sameMesh.material;
			engine.onPointerDown(
				event("pointerdown", samePoint[0], samePoint[1]),
			);
			engine.onPointerUp(event("pointerup", samePoint[0], samePoint[1]));
			await redraw();
			const sameOverlays = overlays();
			const sameBox = {
				overlays: sameOverlays.length,
				synced:
					sameOverlays.length === 1 &&
					sameOverlays[0]._source === sameMesh &&
					sameOverlays[0].material === sameMesh.material,
				changed: sameMesh.material !== hoverMaterial,
			};

			// (f) the source's material is written directly (as a pulse does),
			// without a scene update: the overlay follows on the next frame, and
			// in a screenshot without a frame in between.
			const keep = sameMesh.material;
			const viaFrame = keep.clone();
			sameMesh.material = viaFrame;
			await redraw();
			const frameSync = overlays()[0]?.material === viaFrame;
			const viaShot = keep.clone();
			sameMesh.material = viaShot;
			const shot = perf.viewport.getScreenshot();
			const shotSync = overlays()[0]?.material === viaShot;
			await shot;
			sameMesh.material = keep;
			await redraw();
			const restoredSync = overlays()[0]?.material === keep;
			work.extra = {
				hoveredNames,
				switched,
				switchedOverlays,
				switchedSource,
				hiddenNode,
				shownNode,
				removed,
				removedOverlays,
				restingAfter,
				selected,
				selectedOverlays,
				selectedSource,
				deselected,
				deselectedOverlays,
				switchedOtherVisible,
				switchedIndexVisible,
				hiddenInstance,
				shownOneWay,
				deselectedInstanceVisible,
				sameBox,
				writes: {frameSync, shotSync, restoredSync},
			};
			return work;
		},
		{count, extra},
	);
}

const visibleCount = (frame: Frame) => frame.overlays.filter(Boolean).length;

test("SS-10798 hovering a batch member does not walk the children of its parent", async ({
	page,
	browser,
}) => {
	// Every redraw waits out the frames of the change: two sizes, many cases.
	test.setTimeout(400_000);
	const small = await measure(page, 1000, true);
	const largePage = await browser.newPage();
	const large = await measure(largePage, 4000, false);
	await largePage.close();
	const context = JSON.stringify({small, large});

	// The `visits` counter above mirrors the walk of this three.js version.
	expect(small.three, context).toBe("184");

	// The fixture: one batch with all the boxes, and the hover hit the box.
	expect(small.batches, context).toBe(1);
	expect(large.batches, context).toBe(1);
	expect(small.members, context).toBe(1000);
	expect(large.members, context).toBe(4000);
	expect(small.hovered, context).toEqual(["b123"]);
	expect(large.hovered, context).toEqual(["b123"]);
	// The box is drawn by an overlay in the batch root, not by the batch.
	for (const work of [small, large]) {
		expect(work.instanceVisibleOnHover, context).toBe(false);
		expect(work.overlaysOnHover, context).toBe(1);
		expect(work.overlayDraws, context).toBe(true);
		// The source mesh is hidden (counts 0 for the walk) and outside the
		// batch, so a pick raycasts it through the tree.
		expect(work.sourceHidden, context).toBe(true);
		expect(work.sourceInBatch, context).toBe(false);
		// The overlay reads visible inside the render and is one more draw.
		expect(work.resting.overlays, context).toEqual([]);
		expect(work.hover.overlays, context).toEqual([true]);
		expect(work.hover.calls, context).toBe(work.resting.calls + 1);
		expect(work.after.calls, context).toBe(work.resting.calls);
	}

	// The walk does not grow with the number of boxes: the hovered count is
	// the same at 1,000 and at 4,000 (before the fix it grew by 1 per box).
	expect(small.hover.visits, context).toBe(large.hover.visits);
	expect(small.resting.visits, context).toBe(large.resting.visits);
	// The overlay is the one object that is added.
	expect(small.hover.visits - small.resting.visits, context).toBe(1);
	expect(large.hover.visits - large.resting.visits, context).toBe(1);

	// After the hover left, the walk is the resting one and the overlay is gone.
	expect(small.after.visits, context).toBe(small.resting.visits);
	expect(large.after.visits, context).toBe(large.resting.visits);
	for (const work of [small, large]) {
		expect(work.instanceVisibleAfter, context).toBe(true);
		expect(work.after.overlays, context).toEqual([]);
	}

	const extra = small.extra!;
	const resting = small.resting;
	// (a) hover A, then straight onto B: one overlay, of B.
	expect(extra.hoveredNames, context).toEqual(["b5", "b123"]);
	expect(extra.switchedOverlays, context).toBe(1);
	expect(extra.switchedSource, context).toEqual([true]);
	// The first box is drawn by the batch again, the second one is not.
	expect(extra.switchedOtherVisible, context).toBe(true);
	expect(extra.switchedIndexVisible, context).toBe(false);
	expect(extra.switched.visits, context).toBe(resting.visits + 1);
	expect(extra.switched.calls, context).toBe(resting.calls + 1);
	// Hidden by its ancestor the overlay stays but does not draw; it is not
	// removed. Shown again, it draws.
	expect(extra.hiddenNode.overlays, context).toEqual([false]);
	expect(extra.shownNode.overlays, context).toEqual([true]);
	// (b) the hovered node is hidden: its overlay does not draw. Shown
	// again, the overlay draws iff it exists.
	expect(visibleCount(extra.hiddenNode), context).toBe(0);
	expect(extra.hiddenNode.calls, context).toBe(resting.calls);
	expect(extra.shownNode.calls - resting.calls, context).toBe(
		visibleCount(extra.shownNode),
	);
	// (c) the node leaves the tree: no overlay is left.
	expect(extra.hiddenInstance, context).toBe(false);
	expect(extra.shownOneWay, context).toBe(true);
	expect(extra.removedOverlays, context).toBe(0);
	expect(extra.removed.overlays, context).toEqual([]);
	expect(extra.removed.calls, context).toBe(resting.calls);
	expect(extra.removed.visits, context).toBe(resting.visits);
	expect(extra.restingAfter.visits, context).toBe(resting.visits);
	// (d) a selected box is drawn by an overlay, as a hovered one.
	expect(extra.selectedOverlays, context).toBe(1);
	expect(extra.selectedSource, context).toEqual([true]);
	expect(extra.selected.overlays, context).toEqual([true]);
	expect(extra.selected.visits, context).toBe(extra.restingAfter.visits + 1);
	expect(extra.selected.calls, context).toBe(extra.restingAfter.calls + 1);
	expect(extra.deselectedOverlays, context).toBe(0);
	expect(extra.deselectedInstanceVisible, context).toBe(true);
	expect(extra.deselected.visits, context).toBe(extra.restingAfter.visits);
	expect(extra.deselected.calls, context).toBe(extra.restingAfter.calls);
	// (e) hover, then select the same box: one overlay, drawing the material
	// the source has now (the overlay copies it each frame).
	expect(extra.sameBox.overlays, context).toBe(1);
	expect(extra.sameBox.synced, context).toBe(true);
	// The select effect differs from the hover effect, so the copy is real.
	expect(extra.sameBox.changed, context).toBe(true);
	// (f) a direct material write shows on the next frame and in a screenshot.
	expect(extra.writes, context).toEqual({
		frameSync: true,
		shotSync: true,
		restoredSync: true,
	});
});
