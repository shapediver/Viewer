import {expect, type Page} from "@playwright/test";
import {installPickWork} from "../fixtures/counters/picking";
import {open, test} from "./harness";

/**
 * SS-10641: one scene query per pointer position for hover and select.
 * A click used to run two full scene queries (the press with the DOWN
 * filters, the release with the UP and END ones) and a pointermove at the
 * same pixel before it a third. The interaction engine keeps the hits of one
 * query for the exact ray, the change clock of the scene and the raycaster
 * thresholds, and each manager filters them.
 *
 * Counted per step (`window.__pickWork.read().queries`, from
 * `fixtures/counters/picking.ts`): bounds hierarchy queries. The managers
 * get the same hits as before: the hover and select events name the box
 * under the pointer, and a box that is not interactive for a manager is
 * left out for it.
 */

type Step = {queries: number};
type Result = {
	sequence: Step;
	again: Step;
	otherPixel: Step;
	afterChange: Step;
	events: string[];
};

async function measure(page: Page): Promise<Result> {
	await open(page);
	await page.evaluate(installPickWork);
	return page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const work = (window as any).__pickWork;
		const {
			InteractionEngine,
			HoverManager,
			SelectManager,
			InteractionData,
		} = (window as any).SDVInteractions;
		await perf.create({shadows: false});
		const material = new SDV.MaterialStandardData({
			color: "#66cc88",
			side: SDV.MATERIAL_SIDE.FRONT,
		});
		const nodes: any[] = [];
		for (let i = 0; i < 3; i++) {
			const geometry = perf.boxGeometry(
				[i * 2 - 0.4, -0.4, 0],
				[i * 2 + 0.4, 0.4, 0.8],
			);
			geometry.material = material;
			const node = new SDV.TreeNode(`box${i}`);
			node.addData(geometry);
			// box0: hover and select, box1: hover only, box2: select only
			node.addData(
				new InteractionData({hover: i !== 2, select: i !== 1}),
			);
			SDV.sceneTree.root.addChild(node);
			nodes.push(node);
		}
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.viewport.camera.zoomTo(undefined, {duration: 0});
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
		const events: string[] = [];
		for (const [name, type] of [
			["hoverOn", SDV.EVENTTYPE.INTERACTION.HOVER_ON],
			["selectOn", SDV.EVENTTYPE.INTERACTION.SELECT_ON],
		])
			SDV.addListener(type, (e: any) =>
				events.push(
					`${name}:${(e.nodes ?? [e.node]).map((n: any) => n.name).join(",")}`,
				),
			);

		const pixel = (index: number) =>
			perf.viewport.convert3Dto2D([index * 2, 0, 0.4]).client;
		const pointer = (type: string, p: number[]) =>
			new PointerEvent(type, {
				clientX: p[0],
				clientY: p[1],
				pointerId: 1,
				button: 0,
				buttons: type === "pointerdown" ? 1 : 0,
			});
		const click = (p: number[]) => {
			engine.onPointerMove(pointer("pointermove", p));
			engine.onPointerDown(pointer("pointerdown", p));
			engine.onPointerUp(pointer("pointerup", p));
		};

		const points = [pixel(0), pixel(1)];
		// warm-up: builds the bounds hierarchy and the highlights of the
		// boxes (the first highlight of a box adds its effect objects),
		// then moves the pointer away
		click(points[0]);
		click(points[1]);
		engine.onPointerMove(pointer("pointermove", [1, 1]));
		await perf.nextFrame();
		events.length = 0;

		work.reset();
		click(points[0]);
		const sequence = {queries: work.read().queries};

		// the same pixel again: nothing changed, the hits are kept
		work.reset();
		click(points[0]);
		const again = {queries: work.read().queries};

		// another pixel is another ray
		work.reset();
		click(points[1]);
		const otherPixel = {queries: work.read().queries};

		// a change of the scene (applied by the viewport) is a new query
		nodes[0].updateVersion();
		perf.viewport.update();
		work.reset();
		engine.onPointerMove(pointer("pointermove", points[0]));
		const afterChange = {queries: work.read().queries};

		return {sequence, again, otherPixel, afterChange, events};
	});
}

test("SS-10641 hover, press and release at one pixel run one scene query", async ({
	page,
}) => {
	const result = await measure(page);
	const context = JSON.stringify(result);

	// move, down and up at one pixel: one query (before: three)
	expect(result.sequence.queries, context).toBe(1);
	// still the same ray and scene
	expect(result.again.queries, context).toBe(0);
	expect(result.otherPixel.queries, context).toBe(1);
	expect(result.afterChange.queries, context).toBe(1);

	// the managers see the box they are interested in: box0 for both,
	// box1 (hover only) at the second pixel, where the ray passes box0 too
	// (the events then name both)
	expect(result.events, context).toContain("hoverOn:box0");
	expect(result.events, context).toContain("selectOn:box0");
	expect(
		result.events.some(
			(e) => e.startsWith("hoverOn:") && e.includes("box1"),
		),
		context,
	).toBe(true);
	expect(
		result.events.some(
			(e) => e.startsWith("selectOn:") && e.includes("box1"),
		),
		context,
	).toBe(false);
});
