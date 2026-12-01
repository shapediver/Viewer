import {expect, type Page} from "@playwright/test";
import {createScene, settle, SETTLE_MS} from "../budgets/harness";
import {AEC_DEFAULT, type AecSceneOptions} from "../fixtures/aecScene";
import {openViewer, type SceneVariant} from "../fixtures/probe";
import {test} from "./harness";

/**
 * SS-10620: with ambient occlusion on, every frame draws a normal pass.
 * Before that draw the pass walked the whole three.js scene twice (one walk
 * to hide transparent physical meshes, lines, points and objects without
 * ambient occlusion, one for the material swap). It now builds the list of
 * what it hides and swaps once per scene change and reuses it:
 *
 * - on a static scene the normal pass makes no `traverse` call and builds no
 *   list (`walkVisits` 0, `listBuilds` +0), whatever the scene size;
 * - a signalled change builds the list once;
 * - an edit made directly on three.js objects (no signal) is caught in the
 *   same frame, and the normal target is the same as with a walk per frame
 *   (`reuseList` false).
 *
 * All counts, no pixels but a hash of the normal target: software-renderer
 * safe.
 */

/** One frame of the orbit: shorter than the beauty delay, so the accumulation does not start. */
const FRAME_MS = 40;
// the software renderer needs about a minute for some of them
test.describe.configure({timeout: 300_000});

const SSAO: SceneVariant = {id: "SS-10620", shadows: false, ssao: true};
const BLENDED: AecSceneOptions = {...AEC_DEFAULT, glassBlend: true};

async function aec(page: Page, options: AecSceneOptions = BLENDED) {
	await page.clock.install({time: new Date("2026-01-01T00:00:00Z")});
	await openViewer(page, "/index.html");
	await createScene(page, SSAO, options);
	await settle(page);
	await page.evaluate(() => (window as any).__probe.trackNormalPass());
}

type Counters = {
	traverseVisits: number;
	walkVisits: number;
	listBuilds: number;
	staleDetected: number;
	listLength: number;
	renders: number;
};

function counters(page: Page): Promise<Counters> {
	return page.evaluate(() => (window as any).__probe.normalPassCounters());
}

/** Draws one frame (an orbit step: the normal pass runs only when the camera or the scene changed) and returns the counter growth. */
async function frame(page: Page, action?: () => unknown) {
	const before = await counters(page);
	if (action) await page.evaluate(action);
	await page.evaluate(() => (window as any).__probe.orbit(1));
	await page.clock.runFor(FRAME_MS);
	const after = await counters(page);
	return {
		traverseVisits: after.traverseVisits - before.traverseVisits,
		walkVisits: after.walkVisits,
		listBuilds: after.listBuilds - before.listBuilds,
		staleDetected: after.staleDetected - before.staleDetected,
		listLength: after.listLength,
		renders: after.renders - before.renders,
	};
}

function normalHash(page: Page): Promise<number> {
	return page.evaluate(() => (window as any).__probe.normalTargetHash());
}

/**
 * The hash of the normal target when the pass walks in every frame: the
 * list is switched off and `viewport.update()` draws the normal pass again,
 * at the camera of the last frame.
 */
async function referenceHash(page: Page) {
	await page.evaluate(() => {
		const probe = (window as any).__probe;
		probe.ssaoEffect().normalPass.renderPass.reuseList = false;
		probe.viewport.update();
	});
	await page.clock.runFor(FRAME_MS);
	const hash = await normalHash(page);
	await page.evaluate(() => {
		(window as any).__probe.ssaoEffect().normalPass.renderPass.reuseList =
			true;
	});
	return hash;
}

async function orbit(page: Page, steps: number) {
	let traverseVisits = 0;
	let walkVisits = 0;
	let listBuilds = 0;
	let staleDetected = 0;
	let renders = 0;
	for (let i = 0; i < steps; i++) {
		const before = await counters(page);
		await page.evaluate(() => (window as any).__probe.orbit(1));
		await page.clock.runFor(FRAME_MS);
		const after = await counters(page);
		traverseVisits += after.traverseVisits - before.traverseVisits;
		walkVisits += after.walkVisits;
		listBuilds += after.listBuilds - before.listBuilds;
		staleDetected += after.staleDetected - before.staleDetected;
		renders += after.renders - before.renders;
	}
	return {traverseVisits, walkVisits, listBuilds, staleDetected, renders};
}

test("SS-10620 1: a static orbit reuses the list, on any scene size", async ({
	page,
	context,
}) => {
	const lengths: number[] = [];
	for (const floors of [2, 6]) {
		const current = floors === 2 ? page : await context.newPage();
		await aec(current, {...BLENDED, floors});
		// the first frames after load may build the list
		await frame(current);
		await frame(current);
		const result = await orbit(current, 10);
		// the normal pass ran in the orbit frames
		expect(result.renders, `floors ${floors}`).toBeGreaterThanOrEqual(10);
		expect(result, `floors ${floors}`).toMatchObject({
			traverseVisits: 0,
			walkVisits: 0,
			listBuilds: 0,
			staleDetected: 0,
		});
		lengths.push((await counters(current)).listLength);
	}
	expect(lengths[0], "the list holds something").toBeGreaterThan(0);
	expect(
		lengths[1],
		"the list length does not depend on the node count",
	).toBe(lengths[0]);
});

test("SS-10620 2: a signalled change builds the list once, a camera move does not", async ({
	page,
}) => {
	await aec(page);
	await frame(page);
	await frame(page);

	const update = await frame(page, () =>
		(window as any).__probe.viewport.update(),
	);
	expect(update.listBuilds, "viewport.update()").toBe(1);
	expect(update.staleDetected).toBe(0);
	expect((await frame(page)).listBuilds, "the frame after").toBe(0);

	const hide = await frame(page, () => {
		const probe = (window as any).__probe;
		const node = probe.aec.glassNodes[0];
		node.visible = false;
		node.updateVersion();
		probe.viewport.update();
	});
	expect(hide.listBuilds, "a hidden node").toBe(1);
	expect(hide.staleDetected).toBe(0);
	await frame(page, () => {
		const probe = (window as any).__probe;
		const node = probe.aec.glassNodes[0];
		node.visible = true;
		node.updateVersion();
		probe.viewport.update();
	});

	const camera = await orbit(page, 3);
	expect(camera.listBuilds, "a camera move").toBe(0);
	expect(await frame(page)).toMatchObject({listBuilds: 0, staleDetected: 0});
});

test("SS-10620 3: a dynamic scene builds the list in every frame", async ({
	page,
}) => {
	await aec(page);
	await frame(page);
	await frame(page);
	await page.evaluate(() => {
		const viewport = (window as any).__probe.viewport;
		(window as any).__ss10620Flag = viewport.addFlag(
			(window as any).SDV.FLAG_TYPE.CONTINUOUS_RENDERING,
		);
	});
	await frame(page);
	for (let i = 0; i < 3; i++) {
		const result = await frame(page);
		const renders = result.renders;
		expect(renders, "frames drawn").toBeGreaterThan(0);
		expect(result.listBuilds, `frame ${i}: one build per frame`).toBe(
			renders,
		);
		expect(result.traverseVisits).toBe(0);
	}
	await page.evaluate(() =>
		(window as any).__probe.viewport.removeFlag(
			(window as any).__ss10620Flag,
		),
	);
	await frame(page);
	expect((await frame(page)).listBuilds, "static again").toBe(0);
});

/**
 * Adds a node with three.js content: a group with an opaque mesh, a mesh
 * with a physical material and a mesh with a standard material, built from
 * a mesh of the scene. They are individual meshes (not batched). Returns
 * after the scene update and two frames.
 */
async function addContent(page: Page) {
	await page.evaluate(() => {
		const probe = (window as any).__probe;
		const SDV = (window as any).SDV;
		let template: any;
		let physical: any;
		probe.scene.traverse((o: any) => {
			if (!o.isMesh || Array.isArray(o.material)) return;
			// a material of the material loader (it has a cache key)
			if (
				!template &&
				!o.isBatchedMesh &&
				!o.isInstancedMesh &&
				o.material.isMeshStandardMaterial &&
				typeof o.material.userData.cacheKey === "string"
			)
				template = o;
			if (!physical && o.material.isMeshPhysicalMaterial) physical = o;
		});
		const Mesh = template.constructor;
		const Group = Object.getPrototypeOf(
			Object.getPrototypeOf(probe.scene),
		).constructor;
		const group = new Group();
		const make = (material: any, x: number) => {
			const mesh = new Mesh(template.geometry, material);
			mesh.position.set(x, 0, 0);
			group.add(mesh);
			return mesh;
		};
		const physicalMaterial = (physical ?? template).material.clone();
		physicalMaterial.transparent = false;
		const a = make(physicalMaterial, 0);
		const b = make(template.material.clone(), 2);
		const node = new SDV.TreeNode("ss10620");
		node.addData(new SDV.ThreejsData(group));
		SDV.sceneTree.root.addChild(node);
		SDV.sceneTree.root.updateVersion();
		(window as any).__ss10620 = {group, a, b, Mesh, template};
	});
	await page.clock.runFor(SETTLE_MS);
	// the scene update made the viewport build its effects again
	await page.evaluate(() => (window as any).__probe.trackNormalPass());
	await frame(page);
	await frame(page);
}

/** An edit made directly on three.js objects, no `update()`, and the edit that takes it back. */
const DIRECT: Record<
	string,
	{edit: () => void; undo: () => void; stale: number; undoBuilds: number}
> = {
	// the physical material of a drawn mesh becomes transparent
	transparent: {
		stale: 0,
		undoBuilds: 1,
		edit: () => {
			(window as any).__ss10620.a.material.transparent = true;
		},
		undo: () => {
			(window as any).__ss10620.a.material.transparent = false;
		},
	},
	// the material of a drawn mesh is replaced by a transparent one
	replaced: {
		stale: 0,
		undoBuilds: 1,
		edit: () => {
			const state = (window as any).__ss10620;
			state.original = state.b.material;
			state.b.material = state.original.clone();
			state.b.material.transparent = true;
			// a standard material counts only with a cache key
			state.b.material.userData.cacheKey = "ss10620";
		},
		undo: () => {
			const state = (window as any).__ss10620;
			state.b.material = state.original;
		},
	},
	// a mesh is added under a drawn branch
	added: {
		stale: 1,
		// a removed object is no longer drawn: the list stays valid
		undoBuilds: 0,
		edit: () => {
			const state = (window as any).__ss10620;
			state.extra = new state.Mesh(
				state.template.geometry,
				state.template.material.clone(),
			);
			state.group.add(state.extra);
		},
		undo: () => {
			const state = (window as any).__ss10620;
			state.group.remove(state.extra);
		},
	},
	// ambient occlusion is switched off on a drawn group
	aoOff: {
		stale: 0,
		undoBuilds: 1,
		edit: () => {
			(window as any).__ss10620.group.userData.ambientOcclusion = false;
		},
		undo: () => {
			delete (window as any).__ss10620.group.userData.ambientOcclusion;
		},
	},
	// a mesh is hidden directly
	hidden: {
		stale: 0,
		undoBuilds: 1,
		edit: () => {
			(window as any).__ss10620.b.visible = false;
		},
		undo: () => {
			(window as any).__ss10620.b.visible = true;
		},
	},
};

test("SS-10620 4: an edit without a signal is caught in the same frame", async ({
	page,
}) => {
	await aec(page, {...BLENDED, floors: 2});
	await addContent(page);

	for (const [name, {edit, undo, stale, undoBuilds}] of Object.entries(
		DIRECT,
	)) {
		const result = await frame(page, edit);
		expect(result.listBuilds, `${name}: one build`).toBe(1);
		expect(result.staleDetected, `${name}: found after the draw`).toBe(
			stale,
		);
		// the same frame as a walk per frame gives
		expect(await referenceHash(page), `${name}: the normal target`).toBe(
			await normalHash(page),
		);
		expect(await frame(page), `${name}: the frame after`).toMatchObject({
			listBuilds: 0,
			staleDetected: 0,
		});
		// and back: the edit is found again
		const back = await frame(page, undo);
		expect(back.listBuilds, `${name}: undone`).toBe(undoBuilds);
		expect(await frame(page)).toMatchObject({listBuilds: 0});
	}
});

test("SS-10620 5: a failing draw leaves every material and visibility as it was", async ({
	page,
}) => {
	await aec(page, {...BLENDED, floors: 2});
	await addContent(page);
	const snapshot = () =>
		page.evaluate(() => {
			const probe = (window as any).__probe;
			const state: string[] = [];
			probe.scene.traverse((o: any) =>
				state.push(
					`${o.uuid}:${o.visible}:${
						Array.isArray(o.material)
							? o.material.map((m: any) => m.uuid).join(",")
							: o.material?.uuid
					}`,
				),
			);
			return state.join(",");
		});
	const before = await snapshot();
	await page.evaluate(() => {
		const probe = (window as any).__probe;
		const {a} = (window as any).__ss10620;
		a.onBeforeRender = () => {
			throw new Error("SS-10620 test");
		};
		try {
			probe.ssaoEffect().normalPass.render(probe.renderer);
		} catch {
			// the draw fails
		}
		delete a.onBeforeRender;
	});
	expect(await snapshot()).toBe(before);
	// and the list is usable again
	expect(await frame(page)).toMatchObject({staleDetected: 0});
});

test("SS-10620 6: the gem mask uses the list, and the same normal target as a walk per frame", async ({
	page,
}) => {
	await aec(page, {...BLENDED, floors: 2});
	await page.evaluate(() => {
		const probe = (window as any).__probe;
		const SDV = (window as any).SDV;
		// one pane becomes a gem
		const node = probe.aec.glassNodes[0];
		for (const d of node.data)
			if (d.material !== undefined)
				d.material = new SDV.MaterialGemData({refractionIndex: 2.42});
		node.updateVersion();
		// ambient occlusion that leaves gems out
		const postProcessing = probe.viewport.postProcessing;
		const tokens = postProcessing.getEffectTokens();
		const token = Object.keys(tokens).find(
			(key) => tokens[key] === SDV.POST_PROCESSING_EFFECT_TYPE.SSAO,
		);
		postProcessing.updateEffect(token, {
			type: SDV.POST_PROCESSING_EFFECT_TYPE.SSAO,
			properties: {excludeGems: true},
		});
		probe.viewport.update();
	});
	await page.clock.runFor(SETTLE_MS);
	await page.evaluate(() => (window as any).__probe.trackNormalPass());
	await frame(page);
	await frame(page);
	const gems = await page.evaluate(() => {
		const pass = (window as any).__probe.ssaoEffect().normalPass;
		return {
			exclude: pass.excludeGems,
			gems: pass.renderPass._list?.gems.length ?? 0,
		};
	});
	expect(gems.exclude, "excludeGems is on").toBe(true);
	expect(gems.gems, "the list holds the gem").toBeGreaterThan(0);

	const result = await orbit(page, 5);
	expect(result.renders).toBeGreaterThanOrEqual(5);
	expect(result).toMatchObject({
		traverseVisits: 0,
		walkVisits: 0,
		listBuilds: 0,
		staleDetected: 0,
	});
	expect(await referenceHash(page), "the normal target").toBe(
		await normalHash(page),
	);
});
