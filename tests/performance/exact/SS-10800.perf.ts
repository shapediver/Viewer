import {expect} from "@playwright/test";
import {installPickWork} from "../fixtures/counters/picking";
import {open, test} from "./harness";

/**
 * SS-10800: while a pointer button is held and dragged (camera orbit or pan),
 * the interaction engine does not pick for hover on each move. It picks once
 * when the drag ends. A move without a button still picks once per move, and
 * a click is unchanged.
 *
 * A pick is a query of the bounds hierarchy (`queries` of
 * `window.__pickWork`, from `fixtures/counters/picking.ts`): one per ray the
 * interaction engine asks the scene for. The input is real mouse input over
 * the canvas.
 */

test("SS-10800 a drag runs no hover pick and its release runs one", async ({
	page,
}) => {
	await open(page);
	await page.evaluate(installPickWork);
	await page.evaluate(async () => {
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
		const nodes: any[] = [];
		for (let i = 0; i < 4; i++) {
			const geometry = perf.boxGeometry(
				[i * 1.5, 0, 0],
				[i * 1.5 + 1, 1, 1],
			);
			geometry.material = material;
			const node = new SDV.TreeNode(`box${i}`);
			node.addData(geometry);
			node.addData(new InteractionData({hover: true, select: true}));
			SDV.sceneTree.root.addChild(node);
			nodes.push(node);
		}
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.viewport.camera.zoomTo(undefined, {duration: 0});
		await perf.nextFrame();
		// A large floor below the boxes, added after the camera framed them. It
		// stays under the pointer while the camera orbits, so the release of an
		// orbit drag always has a node to hover.
		const floorGeometry = perf.boxGeometry(
			[-500, -500, -1],
			[500, 500, -0.5],
		);
		floorGeometry.material = material;
		const floor = new SDV.TreeNode("floor");
		floor.addData(floorGeometry);
		floor.addData(new InteractionData({hover: true, select: true}));
		SDV.sceneTree.root.addChild(floor);
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		await perf.nextFrame();

		const engine = new InteractionEngine(perf.viewport);
		const hover = new HoverManager();
		hover.effectMaterial = new SDV.MaterialStandardData({
			color: "#dddddd",
		});
		engine.addInteractionManager(hover);
		const select = new SelectManager();
		select.effectMaterial = new SDV.MaterialStandardData({
			color: "#ff8800",
		});
		engine.addInteractionManager(select);
		const selected = new Set<any>();
		SDV.addListener(SDV.EVENTTYPE.INTERACTION.SELECT_ON, (e: any) =>
			selected.add(e.node),
		);
		SDV.addListener(SDV.EVENTTYPE.INTERACTION.SELECT_OFF, (e: any) =>
			selected.delete(e.node),
		);
		const hoverOn: string[] = [];
		SDV.addListener(SDV.EVENTTYPE.INTERACTION.HOVER_ON, (e: any) =>
			hoverOn.push(e.nodes[e.nodes.length - 1].name),
		);
		(window as any).__ss10800 = {
			hoverOn,
			selected: () => nodes.map((n) => selected.has(n)),
			// the name of the front node at a client point, "" for none
			nodeAt: (clientX: number, clientY: number) => {
				const ray = perf.viewport.pointerEventToRay(
					new PointerEvent("pointermove", {clientX, clientY}),
				);
				const hits = perf.viewport.raytraceScene(
					ray.origin,
					ray.direction,
				);
				return hits.length ? hits[0].node.name : "";
			},
			// the canvas point of the middle of the top of box i
			screen: (i: number) => {
				const object = nodes[i].boundingBoxViewport?.[perf.viewport.id];
				const mid = object
					? object.boundingSphere.center
					: [i * 1.5 + 0.5, 0.5, 1];
				const client = perf.viewport.convert3Dto2D(mid).client;
				return [client[0], client[1]];
			},
		};
	});
	const work = {
		reset: () => page.evaluate(() => (window as any).__pickWork.reset()),
		queries: () =>
			page.evaluate(() => (window as any).__pickWork.read().queries),
	};
	const [x, y] = await page.evaluate(() =>
		(window as any).__ss10800.screen(1),
	);
	const [x2, y2] = await page.evaluate(() =>
		(window as any).__ss10800.screen(3),
	);
	// Let the load settle before counting.
	await page.mouse.move(x, y);
	await page.evaluate(() => (window as any).__perf.nextFrame());

	// 0. A click without a move still selects the box under the pointer.
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.up();
	await page.evaluate(() => (window as any).__perf.nextFrame());
	const selected = await page.evaluate(() =>
		(window as any).__ss10800.selected(),
	);

	// 1. A move without a button picks once per move. Each step is 2 px, so
	// the ray changes and the per-ray query cache cannot merge two steps.
	await work.reset();
	for (let i = 1; i <= 30; i++) await page.mouse.move(x + i * 2, y);
	const hoverMoves = await work.queries();

	// A drag: the button goes down over box 1, the pointer moves in 30 steps
	// (about 8 px each, so the rays differ and the per-ray query cache cannot
	// merge two steps) over box 2 to the top of box 3 and is released there.
	const drag = async () => {
		// The first step must pass the 4 px drag threshold, or the first move
		// would still pick and the count would be off by one.
		const step = Math.hypot(x2 - x, y2 - y) / 30;
		expect(
			step,
			`a drag step of ${step} px is below 5 px: the framing changed`,
		).toBeGreaterThanOrEqual(5);
		await page.mouse.move(x, y);
		await page.mouse.down();
		await work.reset();
		await page.evaluate(() => (window as any).__ss10800.hoverOn.splice(0));
		for (let i = 1; i <= 30; i++)
			await page.mouse.move(
				x + ((x2 - x) * i) / 30,
				y + ((y2 - y) * i) / 30,
			);
		const moves = await work.queries();
		const hoverDuring = await page.evaluate(() =>
			(window as any).__ss10800.hoverOn.splice(0),
		);
		// the controls apply the last move in the next frame
		await page.evaluate(() => (window as any).__perf.nextFrame());
		const expectedNode = await page.evaluate(
			([cx, cy]) => (window as any).__ss10800.nodeAt(cx, cy),
			[x2, y2],
		);
		await work.reset();
		await page.mouse.up();
		await page.evaluate(() => (window as any).__perf.nextFrame());
		const release = await work.queries();
		const hoverAfter = await page.evaluate(() =>
			(window as any).__ss10800.hoverOn.splice(0),
		);
		return {moves, hoverDuring, expectedNode, release, hoverAfter};
	};

	// 2. Fixed camera: the camera cannot be moved, so the drag does not skip
	// the hover pick. Every move of the drag picks once (30 moves, 30 rays;
	// the press and the first move are not counted: the counter is reset after
	// the press, and the first move already goes to a new ray). The release
	// finds the same ray as the last move in the query cache, so it asks the
	// scene for nothing and fires no extra hover.
	await page.evaluate(() => {
		(window as any).__perf.viewport.camera.enabled = false;
	});
	const fixed = await drag();
	await page.evaluate(() => {
		(window as any).__perf.viewport.camera.enabled = true;
	});

	// 3. Movable camera: no pick during the drag, one at the release, for the
	// node under the release point (the camera orbited, so the floor or a
	// box, as the raycast in the page says).
	// Damping 0: the camera stops with the last move, so the node ray-cast
	// before the release sees the camera the release pick uses.
	await page.evaluate(() => {
		(window as any).__perf.viewport.camera.damping = 0;
	});
	const orbit = await drag();

	const context = JSON.stringify({
		hoverMoves,
		fixed,
		orbit,
		selected,
	});
	expect(hoverMoves, context).toBe(30);
	expect(selected, context).toEqual([false, true, false, false]);

	expect(fixed.moves, context).toBe(30);
	expect(fixed.hoverDuring, context).toContain("box2");
	expect(fixed.release, context).toBe(0);
	expect(fixed.hoverAfter, context).toEqual([]);

	expect(orbit.hoverDuring, context).toEqual([]);
	expect(orbit.moves, context).toBe(0);
	expect(orbit.expectedNode, context).not.toBe("");
	// exactly one hover, at the release, for the node under the release point
	expect(orbit.hoverAfter, context).toEqual([orbit.expectedNode]);
	// The UP query and the hover pick of the release share one ray, so the
	// release asks the scene once in total, not twice.
	expect(orbit.release, context).toBe(1);
});
