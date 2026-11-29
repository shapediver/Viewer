import {expect} from "@playwright/test";
import {open, test} from "./harness";

/**
 * SS-10681: while the statistics are not shown, the render loop does not draw
 * into the Stats.js 2D canvases and the viewport creates no Stats.js panels.
 * With the statistics on, the panels are displayed and updated as before.
 *
 * Counters (`window.__ctx2d`): calls of every `CanvasRenderingContext2D`
 * method, summed over the frames the test draws. Panels: Stats.js `div`s
 * (a `canvas` child) in the parent of the viewer canvas.
 */
test("SS-10681 hidden statistics draw nothing and create no panels", async ({
	page,
}) => {
	await page.addInitScript(() => {
		const counter = {calls: 0};
		(window as any).__ctx2d = counter;
		const proto = CanvasRenderingContext2D.prototype as any;
		for (const key of Object.getOwnPropertyNames(proto)) {
			const descriptor = Object.getOwnPropertyDescriptor(proto, key);
			if (!descriptor || typeof descriptor.value !== "function") continue;
			if (key === "constructor") continue;
			const original = descriptor.value;
			proto[key] = function (...args: unknown[]) {
				counter.calls++;
				return original.apply(this, args);
			};
		}
	});
	await open(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const counter = (window as any).__ctx2d;
		await perf.create({shadows: false});
		perf.addBoxes(3, new SDV.MaterialStandardData({color: "#66cc88"}));
		perf.viewport.update();
		perf.viewport.show = true;
		const parent = document.getElementById("canvas")!.parentElement!;
		const panels = () =>
			Array.from(parent.children).filter(
				(child) =>
					child.tagName === "DIV" && child.querySelector("canvas"),
			) as HTMLElement[];
		const displayed = () =>
			panels().filter((panel) => panel.style.display !== "none").length;
		/** Draw `count` frames from different poses; return 2D calls and frames. */
		const draw = async (count: number) => {
			const callsBefore = counter.calls;
			const framesBefore = perf.renders.length;
			for (let i = 0; i < count; i++) {
				const angle = (i * Math.PI) / 5;
				await perf.viewport.camera.set(
					[8 * Math.cos(angle), 8 * Math.sin(angle), 5],
					[0, 0, 1],
					{duration: 0},
				);
				perf.viewport.render();
				await perf.nextFrame();
			}
			return {
				calls: counter.calls - callsBefore,
				frames: perf.renders.length - framesBefore,
			};
		};

		const hidden = await draw(10);
		const panelsHidden = panels().length;

		perf.viewport.showStatistics = true;
		const shown = await draw(3);
		const panelsShown = panels().length;
		const displayedShown = displayed();

		perf.viewport.showStatistics = false;
		await draw(1);
		const offAgain = await draw(3);
		return {
			hidden,
			panelsHidden,
			shown,
			panelsShown,
			displayedShown,
			displayedOff: displayed(),
			offAgain,
		};
	});
	const note = JSON.stringify(result);
	// Cause 1 of the spec: 15 calls per frame today.
	expect(result.hidden.frames, note).toBeGreaterThanOrEqual(10);
	expect(result.hidden.calls, note).toBe(0);
	expect(result.panelsHidden, note).toBe(0);
	// The statistics still work.
	expect(result.panelsShown, note).toBe(3);
	expect(result.displayedShown, note).toBe(3);
	expect(result.shown.calls, note).toBeGreaterThan(0);
	// And stop again.
	expect(result.displayedOff, note).toBe(0);
	expect(result.offAgain.calls, note).toBe(0);
});
