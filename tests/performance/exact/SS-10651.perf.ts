import {expect, type Page} from "@playwright/test";
import {
	HDR,
	installEnvironmentMapProbe,
	serveEnvironmentAssets,
} from "../fixtures/environmentMap";
import {open, test} from "./harness";

/**
 * SS-10651: the ground plane, the ground plane shadow, the contact shadow and
 * the grid are created when they are first switched on. A viewport that
 * never switches one on has none of them in its scene.
 *
 * Values on `development` before the change (6 drawables under
 * `environmentGeometry` with all four off).
 */

type Helper = "groundPlane" | "groundPlaneShadow" | "contactShadow" | "grid";

const HELPERS: Helper[] = [
	"groundPlane",
	"groundPlaneShadow",
	"contactShadow",
	"grid",
];

/** `__perf.helpers()`: what the environment geometry holds right now. */
function installHelpers() {
	const perf = (window as any).__perf;
	perf.helpers = () => {
		const scene = perf.viewport.threeJsCoreObjects.scene;
		let root: any = null;
		scene.traverse((object: any) => {
			if (object.SDid === "environmentGeometry") root = object;
		});
		const drawables: any[] = [];
		const named: Record<string, any> = {};
		root?.traverse((object: any) => {
			if (object.isMesh || object.isLine || object.isPoints)
				drawables.push(object);
			if (typeof object.SDid === "string" && object !== root)
				named[object.SDid] = object;
		});
		return {
			root: Boolean(root),
			drawables: drawables.length,
			objects: Object.keys(named).sort(),
			/** Whether a drawable of the helper is drawn: itself and its parents are visible. */
			visible: (name: string) => {
				let drawn = false;
				named[name]?.traverse((object: any) => {
					if (!(object.isMesh || object.isLine)) return;
					let visible = true;
					for (let o = object; o && o !== scene; o = o.parent)
						visible = visible && o.visible;
					drawn = drawn || visible;
				});
				return drawn;
			},
			colorOf: (name: string) => {
				let hex = "";
				named[name]?.traverse((object: any) => {
					if (
						(object.isMesh || object.isLine) &&
						object.material?.color
					)
						hex = object.material.color.getHexString();
				});
				return hex;
			},
		};
	};
}

async function setup(page: Page) {
	await serveEnvironmentAssets(page);
	await open(page);
	await page.evaluate(() => (window as any).__perf.create());
	await page.evaluate(installEnvironmentMapProbe);
	await page.evaluate(installHelpers);
}

test.describe("SS-10651 helpers only when switched on", () => {
	test("a viewport with all four helpers off has none of them", async ({
		page,
	}) => {
		await setup(page);
		const result = await page.evaluate(async () => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			perf.addBoxes(3, new SDV.MaterialStandardData({color: "#66cc88"}));
			perf.viewport.update();
			perf.viewport.show = true;
			await perf.nextFrame();
			const helpers = perf.helpers();
			return {drawables: helpers.drawables, objects: helpers.objects};
		});
		const note = JSON.stringify(result);
		expect(result.drawables, note).toBe(0);
		expect(result.objects, note).toEqual([]);
	});

	test("no helper program is linked after the map is assigned", async ({
		page,
	}) => {
		await setup(page);
		const result = await page.evaluate(
			async ({url}) => {
				const perf = (window as any).__perf;
				// An empty scene: every program that links is the map's or a
				// helper's. The map's prefilter programs are counted apart.
				perf.env.reset();
				await perf.env.load(url, -1);
				perf.viewport.update();
				await perf.nextFrame();
				const counters = perf.env.read();
				return {
					linked: counters.programsLinked,
					prefilter: counters.pmremProgramsLinked,
					helperPrograms:
						counters.programsLinked - counters.pmremProgramsLinked,
					drawables: perf.helpers().drawables,
				};
			},
			{url: HDR.a.url},
		);
		const note = JSON.stringify(result);
		expect(result.prefilter, note).toBeGreaterThan(0);
		expect(result.helperPrograms, note).toBe(0);
		expect(result.drawables, note).toBe(0);
	});

	for (const helper of HELPERS) {
		test(`switching on the ${helper} creates it once and keeps it`, async ({
			page,
		}) => {
			await setup(page);
			const result = await page.evaluate(
				async ({helper}) => {
					const perf = (window as any).__perf;
					const SDV = (window as any).SDV;
					const viewport = perf.viewport;
					const flag = `${helper}Visibility`;
					perf.addBoxes(
						3,
						new SDV.MaterialStandardData({color: "#66cc88"}),
					);
					viewport.update();
					viewport.show = true;
					await perf.nextFrame();
					const before = perf.helpers();

					viewport[flag] = true;
					viewport.update();
					await perf.nextFrame();
					await perf.nextFrame();
					const on = perf.helpers();
					const onVisible = on.visible(helper);

					viewport[flag] = false;
					viewport.update();
					await perf.nextFrame();
					const off = perf.helpers();
					const offVisible = off.visible(helper);

					viewport[flag] = true;
					viewport.update();
					await perf.nextFrame();
					const again = perf.helpers();
					const againVisible = again.visible(helper);
					return {
						before: before.objects,
						beforeDrawables: before.drawables,
						onObjects: on.objects,
						onDrawables: on.drawables,
						onVisible,
						offVisible,
						offDrawables: off.drawables,
						againDrawables: again.drawables,
						againVisible,
						visibility: viewport[flag],
					};
				},
				{helper},
			);
			const note = JSON.stringify(result);
			expect(result.before, note).toEqual([]);
			expect(result.onObjects, note).toContain(helper);
			expect(result.onDrawables, note).toBeGreaterThan(0);
			expect(result.onVisible, note).toBe(true);
			// switched off: kept, not drawn
			expect(result.offVisible, note).toBe(false);
			expect(result.offDrawables, note).toBe(result.onDrawables);
			// switched on again: the same objects
			expect(result.againDrawables, note).toBe(result.onDrawables);
			expect(result.againVisible, note).toBe(true);
			expect(result.visibility, note).toBe(true);
		});
	}

	test("a viewport whose helpers were never set follows the engine's values", async ({
		page,
	}) => {
		await setup(page);
		const result = await page.evaluate(async () => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			const viewport = await SDV.createViewport({
				canvas: document.getElementById("canvas"),
				id: "default-grid",
				visibility: SDV.VISIBILITY_MODE.MANUAL,
				branding: {backgroundColor: "#101010"},
			});
			perf.viewport = viewport;
			perf.addBoxes(3, new SDV.MaterialStandardData({color: "#66cc88"}));
			viewport.update();
			viewport.show = true;
			await perf.nextFrame();
			await perf.nextFrame();
			const helpers = perf.helpers();
			return {
				gridVisibility: viewport.gridVisibility,
				objects: helpers.objects,
				contactShadowVisibility: viewport.contactShadowVisibility,
				drawn: helpers.visible("grid"),
				contactShadowDrawn: helpers.visible("contactShadow"),
			};
		});
		const note = JSON.stringify(result);
		// What the setting says is what is drawn
		expect(result.drawn, note).toBe(result.gridVisibility);
		// No setter ran: the engine's contact shadow is created with the
		// first scene bounds
		expect(result.contactShadowVisibility, note).toBe(true);
		expect(result.objects, note).toContain("contactShadow");
		expect(result.contactShadowDrawn, note).toBe(true);
	});

	test("a ground plane switched on while the scene is empty is sized when content returns", async ({
		page,
	}) => {
		await setup(page);
		const result = await page.evaluate(async () => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			const viewport = perf.viewport;
			const root = SDV.sceneTree.root;
			perf.addBoxes(3, new SDV.MaterialStandardData({color: "#66cc88"}));
			viewport.update();
			viewport.show = true;
			await perf.nextFrame();
			// the scene becomes empty
			for (const child of [...root.children]) root.removeChild(child);
			root.updateVersion();
			viewport.update();
			await perf.nextFrame();
			viewport.groundPlaneVisibility = true;
			viewport.update();
			await perf.nextFrame();
			const width = () => {
				let value = -1;
				perf.viewport.threeJsCoreObjects.scene.traverse((o: any) => {
					if (o.isMesh && o.geometry?.type === "PlaneGeometry")
						if (o.parent?.SDid === "groundPlane")
							value = o.geometry.parameters.width;
				});
				return value;
			};
			const empty = width();
			perf.addBoxes(3, new SDV.MaterialStandardData({color: "#66cc88"}));
			viewport.update();
			await perf.nextFrame();
			return {empty, content: width()};
		});
		const note = JSON.stringify(result);
		// Created with the default 1 x 1 plane, sized for the scene later
		expect(result.empty, note).toBe(1);
		expect(result.content, note).toBeGreaterThan(1);
	});

	test("a colour set while the helper is off is applied when it is created", async ({
		page,
	}) => {
		await setup(page);
		const result = await page.evaluate(async () => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			const viewport = perf.viewport;
			perf.addBoxes(3, new SDV.MaterialStandardData({color: "#66cc88"}));
			viewport.update();
			viewport.show = true;
			await perf.nextFrame();
			viewport.groundPlaneColor = "#ff0000ff";
			viewport.groundPlaneShadowColor = "#00ff00ff";
			viewport.gridColor = "#0000ffff";
			const stored = {
				groundPlane: viewport.groundPlaneColor,
				groundPlaneShadow: viewport.groundPlaneShadowColor,
				grid: viewport.gridColor,
			};
			const created = perf.helpers().drawables;
			viewport.groundPlaneVisibility = true;
			viewport.groundPlaneShadowVisibility = true;
			viewport.gridVisibility = true;
			viewport.update();
			await perf.nextFrame();
			const helpers = perf.helpers();
			return {
				stored,
				created,
				groundPlane: helpers.colorOf("groundPlane"),
				groundPlaneShadow: helpers.colorOf("groundPlaneShadow"),
				grid: helpers.colorOf("grid"),
			};
		});
		const note = JSON.stringify(result);
		// Setting a colour does not create the helper
		expect(result.created, note).toBe(0);
		expect(result.stored.groundPlane, note).toBe("#ff0000ff");
		expect(result.groundPlane, note).toBe("ff0000");
		expect(result.groundPlaneShadow, note).toBe("00ff00");
		expect(result.grid, note).toBe("0000ff");
	});
});
