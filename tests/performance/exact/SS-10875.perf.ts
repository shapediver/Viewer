import {expect} from "@playwright/test";

import {test} from "./harness";
import {start} from "./SS-10875.lines";

/**
 * SS-10875: static line objects are drawn as smooth screen-space lines.
 * A line batch holds one quad per segment (`position`, `lineOther`,
 * `lineCorner`), flags `isMesh` and `isLine`, and is drawn as triangles with
 * the multi-draw. A lone line object is a batch of one. `viewport.smoothLines
 * = false` brings back the GL line batches and unbatched lone lines
 * (SS-10561.perf.ts is the regression test of that path). The tests are split
 * over this file and SS-10875-b.perf.ts, the helpers are in SS-10875.lines.ts.
 *
 * Counted: one batch, two draws (the depth pre-pass and the colour draw) and
 * no GL line draws, the exact triangle count (2 per segment per draw), the
 * index count (6 per segment), the batch of one (also after the others are
 * removed), the switch in both directions without losing a member, the ray
 * hit (same member, same distance as GL lines), hide, show and recolor of one
 * instance, the material state (blended without being transparent, also after
 * a default line material change), the draw order (depth pre-pass and colour
 * draw after opaque meshes, before transparent ones), the depth bias (a line
 * on a face shows over its full length, a line 2 % of the scene radius behind
 * it does not; perspective and orthographic camera), the core depth pre-pass
 * (a line in front of a transparent pane or of an opaque box of a later
 * render order keeps its colour, a line behind a pane shows through it),
 * lines with castShadow, dashed lines and transparent lines that write depth
 * staying GL lines, the width and resolution of a moving frame at a reduced
 * render scale, and the width on the canvas in device pixels (1 CSS pixel
 * times the device pixel ratio; a screenshot of another size scales the width
 * with the image).
 *
 * No settings version stores `smoothLines` yet: that applying settings sets
 * it back to true is in `tests/api/default_settings.test.ts`, which runs
 * against a deployed viewer.
 */

for (const mode of ["LINES", "LINE_STRIP", "LINE_LOOP"] as const) {
	test(`SS-10875 ${mode} objects are one batch of quads`, async ({page}) => {
		await start(page);
		const result = await page.evaluate(async (primitiveMode) => {
			const perf = (window as any).__perf;
			const h = (window as any).__ss10875;
			const nodes = h.add(50, primitiveMode);
			perf.viewport.show = true;
			return h.summary(nodes, h.segmentsOf(primitiveMode));
		}, mode);
		const text = JSON.stringify(result);
		expect(result.batches, text).toBe(1);
		expect(result.members, text).toBe(50);
		expect(result.smooth, text).toBe(true);
		expect(result.glLines, text).toBe(false);
		expect(result.corner, text).toBe(true);
		expect(result.indexCount, text).toBe(result.expectedIndexCount);
		expect(result.sourcesVisible, text).toBe(0);
		// Two draws for the lines (50 before SS-10561): the depth pre-pass and
		// the colour draw, as triangles.
		expect(result.calls, text).toBe(2);
		expect(result.glLineDraws, text).toBe(0);
		// two triangles per segment, nothing else in the scene
		expect(result.lastTriangles, text).toBe(result.expectedTriangles);
	});
}

test("SS-10875 a lone line object is a batch of one, or a GL line when off", async ({
	page,
}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const h = (window as any).__ss10875;
		const nodes = h.add(1, "LINES");
		perf.viewport.show = true;
		const smooth = await h.summary(nodes, 2);
		const smoothLines = perf.viewport.smoothLines;
		perf.viewport.smoothLines = false;
		perf.viewport.update();
		const off = await h.summary(nodes, 2);
		const {sources} = h.objects();
		const offSources = sources.length;
		perf.viewport.smoothLines = true;
		perf.viewport.update();
		const on = await h.summary(nodes, 2);
		return {smooth, off, on, smoothLines, offSources};
	});
	const text = JSON.stringify(result);
	expect(result.smoothLines, text).toBe(true);
	expect(result.smooth.batches, text).toBe(1);
	expect(result.smooth.members, text).toBe(1);
	expect(result.smooth.smooth, text).toBe(true);
	expect(result.smooth.sourcesVisible, text).toBe(0);
	expect(result.smooth.glLineDraws, text).toBe(0);
	expect(result.smooth.calls, text).toBe(2);
	expect(result.off.calls, text).toBe(1);
	expect(result.off.batches, text).toBe(0);
	expect(result.off.sources, text).toBe(1);
	expect(result.off.sourcesVisible, text).toBe(1);
	expect(result.off.glLineDraws, text).toBeGreaterThan(0);
	// a lone GL line becomes a batch of one again
	expect(result.on.batches, text).toBe(1);
	expect(result.on.members, text).toBe(1);
	expect(result.on.smooth, text).toBe(true);
	expect(result.on.sourcesVisible, text).toBe(0);
	expect(result.on.glLineDraws, text).toBe(0);
	expect(result.on.triangles, text).toBeGreaterThan(0);
});

test("SS-10875 switching smoothLines keeps every member", async ({page}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const h = (window as any).__ss10875;
		const nodes = h.add(50, "LINES");
		perf.viewport.show = true;
		const count = () => {
			let n = 0;
			(window as any).SDV.sceneTree.root.traverse(() => n++);
			return n;
		};
		const before = count();
		const steps: any[] = [await h.summary(nodes, 2)];
		for (const value of [false, true, false]) {
			perf.viewport.smoothLines = value;
			perf.viewport.update();
			steps.push(await h.summary(nodes, 2));
		}
		return {steps, before, tree: count()};
	});
	const text = JSON.stringify(result);
	// true, false, true, false
	const smooth = [true, false, true, false];
	result.steps.forEach((step: any, i: number) => {
		expect(step.batches, text).toBe(1);
		expect(step.members, text).toBe(50);
		expect(step.visible, text).toBe(50);
		expect(step.smooth, text).toBe(smooth[i]);
		expect(step.glLines, text).toBe(!smooth[i]);
		expect(step.corner, text).toBe(smooth[i]);
		expect(step.sourcesVisible, text).toBe(0);
		if (smooth[i]) expect(step.glLineDraws, text).toBe(0);
		else expect(step.glLineDraws, text).toBeGreaterThan(0);
	});
	expect(result.tree, text).toBe(result.before);
});

test("SS-10875 a ray finds the same member and distance as GL lines; hide and recolor change one instance", async ({
	page,
}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const h = (window as any).__ss10875;
		const nodes = h.add(50, "LINES");
		perf.viewport.show = true;
		await perf.nextFrame();
		const captured = h.capture();
		const target = 20;
		const x = target * 2 + 0.5;

		const smoothHit = h.pick(nodes, x);
		const smoothMiss = h.pick(nodes, x + 1);
		perf.viewport.smoothLines = false;
		perf.viewport.update();
		await h.summary(nodes, 2);
		const glHit = h.pick(nodes, x);
		perf.viewport.smoothLines = true;
		perf.viewport.update();
		await h.summary(nodes, 2);

		// recolor one node through its material
		const before = h.colours(nodes);
		nodes[target].data[0].material.color = "#ff0000";
		nodes[target].data[0].updateVersion();
		perf.viewport.update();
		await perf.nextFrame();
		const after = h.colours(nodes);
		const changed = after
			.map((c: string, i: number) => (c !== before[i] ? i : -1))
			.filter((i: number) => i >= 0);

		// hide the node
		nodes[target].visible = false;
		(window as any).SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		await perf.nextFrame();
		const {batches} = h.objects();
		const batch = batches[0];
		const visible = nodes.map((n: any) =>
			batch.getVisibleAt(
				n.data[0].convertedObject[perf.viewport.id].userData.batchId,
			),
		);
		const hiddenHit = h.pick(nodes, x);
		const neighbourHit = h.pick(nodes, x + 2);

		// show it again
		nodes[target].visible = true;
		(window as any).SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		await perf.nextFrame();
		const shown = h.objects().batches[0];
		const shownVisible = nodes.map((n: any) =>
			shown.getVisibleAt(
				n.data[0].convertedObject[perf.viewport.id].userData.batchId,
			),
		);
		const shownHit = h.pick(nodes, x);
		return {
			shownAll: shownVisible.every((v: boolean) => v),
			shownHit,
			captured,
			target,
			smoothHit,
			smoothMiss,
			glHit,
			changed,
			colour: after[target],
			hidden: visible.filter((v: boolean) => !v).length,
			targetVisible: visible[target],
			hiddenHit,
			neighbourHit,
		};
	});
	const text = JSON.stringify(result);
	expect(result.captured, text).toBe(true);
	expect(result.smoothHit, text).not.toBeNull();
	expect(result.smoothHit.index, text).toBe(result.target);
	expect(result.glHit, text).toEqual(result.smoothHit);
	// x + 1 is in the gap between two members
	expect(result.smoothMiss, text).toBeNull();
	expect(result.changed, text).toEqual([result.target]);
	expect(result.colour, text).toBe("ff0000");
	expect(result.hidden, text).toBe(1);
	expect(result.targetVisible, text).toBe(false);
	expect(result.hiddenHit, text).toBeNull();
	expect(result.neighbourHit?.index, text).toBe(result.target + 1);
	expect(result.shownAll, text).toBe(true);
	expect(result.shownHit?.index, text).toBe(result.target);
	expect(result.shownHit?.distance, text).toBe(result.smoothHit.distance);
});

test("SS-10875 a batch whose members drop to one stays a batch", async ({
	page,
}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const h = (window as any).__ss10875;
		const nodes = h.add(5, "LINES");
		perf.viewport.show = true;
		const before = await h.summary(nodes, 2);
		SDV.sceneTree.root.removeChild(nodes.slice(1));
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		const after = await h.summary(nodes.slice(0, 1), 2);
		return {before, after};
	});
	const text = JSON.stringify(result);
	expect(result.before.batches, text).toBe(1);
	expect(result.before.members, text).toBe(5);
	expect(result.after.batches, text).toBe(1);
	expect(result.after.members, text).toBe(1);
	expect(result.after.smooth, text).toBe(true);
	expect(result.after.sources, text).toBe(1);
	expect(result.after.sourcesVisible, text).toBe(0);
	expect(result.after.visible, text).toBe(1);
	expect(result.after.glLineDraws, text).toBe(0);
	expect(result.after.lastTriangles, text).toBe(
		result.after.expectedTriangles,
	);
});

test("SS-10875 the batch material is blended without being transparent, also after a default change", async ({
	page,
}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const h = (window as any).__ss10875;
		// no material of their own: the batch follows the viewport default
		const nodes = h.add(5, "LINES", "#336699", {defaultMaterial: true});
		// two more that cast a shadow: a GL line batch of its own
		h.add(2, "LINES", "#336699", {
			defaultMaterial: true,
			castShadow: true,
			start: 20,
		});
		perf.viewport.show = true;
		const before = await h.summary(nodes, 2);
		const state = h.materialState();
		const glState = () => {
			const gl = h.objects().batches.find((b: any) => b.isMesh !== true);
			return gl
				? {
						transparent: gl.material.transparent,
						depthWrite: gl.material.depthWrite,
						blending: gl.material.blending,
					}
				: null;
		};
		const glBefore = glState();
		perf.viewport.updateDefaultLineMaterial(
			new SDV.MaterialBasicLineData({color: "#ff0000"}),
		);
		perf.viewport.update();
		const afterSummary = await h.summary(nodes, 2);
		return {
			before,
			state,
			afterSummary,
			afterState: h.materialState(),
			glBefore,
			glAfter: glState(),
			colours: h.colours(nodes),
		};
	});
	const text = JSON.stringify(result);
	// three.js constants: CustomBlending 5, SrcAlphaFactor 204,
	// OneMinusSrcAlphaFactor 205, OneFactor 201, DoubleSide 2
	for (const state of [result.state, result.afterState]) {
		expect(state.transparent, text).toBe(false);
		expect(state.depthWrite, text).toBe(false);
		expect(state.depthTest, text).toBe(true);
		expect(state.blending, text).toBe(5);
		expect(state.blendSrc, text).toBe(204);
		expect(state.blendDst, text).toBe(205);
		expect(state.blendSrcAlpha, text).toBe(201);
		expect(state.blendDstAlpha, text).toBe(205);
		expect(state.side, text).toBe(2);
		expect(state.forceSinglePass, text).toBe(true);
		// the half step: drawn after the opaque objects of order 0
		expect(state.renderOrder, text).toBe(0.5);
	}
	// the GL line batch keeps the normal state: THREE.NormalBlending is 1
	for (const gl of [result.glBefore, result.glAfter]) {
		expect(gl, text).not.toBeNull();
		expect(gl.transparent, text).toBe(false);
		expect(gl.depthWrite, text).toBe(true);
		expect(gl.blending, text).toBe(1);
	}
	expect(result.before.batches, text).toBe(2);
	expect(result.afterSummary.smooth, text).toBe(true);
	// the default change reached the batch
	expect(new Set(result.colours), text).toEqual(new Set(["ff0000"]));
});

test("SS-10875 a smooth batch is drawn after opaque meshes and before transparent ones", async ({
	page,
}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const h = (window as any).__ss10875;
		const box = (name: string, z: number, material: any) => {
			const geometry = perf.boxGeometry([-1, -1, z], [1, 1, z + 1]);
			geometry.material = material;
			const node = new SDV.TreeNode(name);
			node.addData(geometry);
			SDV.sceneTree.root.addChild(node);
		};
		// the lines are in front of the glass: a transparent line would be
		// sorted after it
		box("opaque", -3, new SDV.MaterialUnlitData({color: "#ffffff"}));
		box(
			"glass",
			-1,
			new SDV.MaterialStandardData({color: "#88aaff", opacity: 0.5}),
		);
		const nodes = h.add(3, "LINES");
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.viewport.camera.set([0, 0, 12], [0, 0, 0], {duration: 0});
		await perf.nextFrame();
		return {log: await h.drawOrder(), summary: await h.summary(nodes, 2)};
	});
	const text = JSON.stringify(result);
	expect(result.summary.batches, text).toBe(1);
	// the glass is double-sided: back faces, then front faces
	// the depth pre-pass comes right before the colour draw of the batch
	expect(result.log, text).toEqual([
		"opaque",
		"lineDepth",
		"line",
		"transparent",
		"transparent",
	]);
});

/**
 * A black box on a black background seen from 5 scene radii, a red line on its
 * front face or 2 % of the radius behind it. The depth bias is a fraction of
 * the view distance: it lifts the line off the face it lies on and no further.
 * The same scene without the box gives the full line: a line on the face is
 * the same image over its full length (the box is invisible, so the soft edge
 * pixels are the same too), a line behind the face has no red pixel. (The
 * orthographic camera looks along z with x up in the image.)
 */
for (const {camera, name, behind, visible} of [
	{camera: "perspective", name: "on the face", behind: 0, visible: true},
	{
		camera: "perspective",
		name: "2 % of the radius behind the face",
		behind: 0.02,
		visible: false,
	},
	{camera: "orthographic", name: "on the face", behind: 0, visible: true},
	{
		camera: "orthographic",
		name: "2 % of the radius behind the face",
		behind: 0.02,
		visible: false,
	},
]) {
	test(`SS-10875 a line ${name} is ${visible ? "visible" : "hidden"} (${camera} camera)`, async ({
		page,
	}) => {
		await start(page);
		const result = await page.evaluate(
			async ({behindRadius, orthographic}) => {
				const perf = (window as any).__perf;
				const SDV = (window as any).SDV;
				const h = (window as any).__ss10875;
				const viewport = perf.viewport;
				viewport.clearColor = "#000000";
				const radius = Math.sqrt(3);
				const faces = h.box(
					"box",
					[-1, -1, -1],
					[1, 1, 1],
					new SDV.MaterialUnlitData({color: "#000000"}),
				);
				const node = h.lineAt(
					"line",
					-1 + behindRadius * radius,
					"#ff0000",
					0.8,
				);
				SDV.sceneTree.root.updateVersion();
				viewport.update();
				viewport.show = true;
				if (orthographic) {
					viewport.createOrthographicCamera("ortho");
					viewport.assignCamera("ortho");
					await perf.nextFrame();
				}
				const looked = await h.look([0, -5 * radius, 0]);
				const withBox = await h.redProfile(await h.refresh([node]));
				SDV.sceneTree.root.removeChild(faces);
				const without = await h.redProfile(await h.refresh([node]));
				const summary = await h.summary([node], 1);
				return {summary, withBox, without, looked};
			},
			{behindRadius: behind, orthographic: camera === "orthographic"},
		);
		const sum = (columns: number[]) => columns.reduce((a, c) => a + c, 0);
		const text = JSON.stringify({
			summary: result.summary,
			withBox: sum(result.withBox),
			without: sum(result.without),
		});
		expect(result.summary.smooth, text).toBe(true);
		expect(result.looked, text).toBe(true);
		// the line alone is drawn
		expect(sum(result.without), text).toBeGreaterThan(100);
		if (!visible) {
			expect(sum(result.withBox), text).toBe(0);
			return;
		}
		// every column of the line, except the 3 at each end (rows for the
		// orthographic camera)
		const columns = result.without
			.map((count: number, x: number) => (count > 0 ? x : -1))
			.filter((x: number) => x >= 0);
		const inner = columns.slice(3, -3);
		expect(inner.length, text).toBeGreaterThan(50);
		for (const x of inner)
			expect(result.withBox[x], `column ${x}: ${text}`).toBe(
				result.without[x],
			);
	});
}

/**
 * The core depth pre-pass: a pane or a box that is drawn after the lines is
 * depth-tested against the line core. The camera looks along +y at a box
 * whose nearest face is at y = 0. The red channel summed over the columns
 * around the centre is the line itself, with and without the object (green,
 * so it adds nothing to red).
 */
const PRE_PASS = [
	{
		name: "a line in front of a blended pane keeps its colour",
		pane: {depthWrite: false},
		lineY: -1,
		keeps: true,
	},
	{
		name: "a line in front of a pane that writes depth keeps its colour",
		pane: {depthWrite: true},
		lineY: -1,
		keeps: true,
	},
	{
		name: "a line in front of an opaque box of render order 1 keeps its colour",
		pane: {renderOrder: 1, opaque: true},
		lineY: -1,
		keeps: true,
	},
	{
		name: "a line behind a pane that writes depth shows through it",
		pane: {depthWrite: true},
		lineY: 2,
		keeps: false,
	},
] as const;
for (const {name, pane, lineY, keeps} of PRE_PASS) {
	test(`SS-10875 ${name}`, async ({page}) => {
		await start(page);
		const result = await page.evaluate(
			async ({pane, lineY}) => {
				const perf = (window as any).__perf;
				const SDV = (window as any).SDV;
				const h = (window as any).__ss10875;
				const viewport = perf.viewport;
				viewport.clearColor = "#000000";
				// Half a pixel up: the line is centred on a pixel row, so the
				// pane cannot tint any part of its core.
				const pixel = (2 * (6 + lineY) * Math.tan(Math.PI / 6)) / 720;
				const node = h.lineAt(
					"line",
					lineY,
					"#ff0000",
					1,
					{},
					pixel / 2,
				);
				const material = (pane as any).opaque
					? new SDV.MaterialUnlitData({color: "#00ff00"})
					: new SDV.MaterialUnlitData({
							color: "#00ff00",
							opacity: 0.35,
							depthWrite: (pane as any).depthWrite,
						});
				const object = h.box(
					"pane",
					[-1.5, 0, -1.5],
					[1.5, 1, 1.5],
					material,
					(pane as any).renderOrder ?? 0,
				);
				SDV.sceneTree.root.updateVersion();
				viewport.update();
				viewport.show = true;
				const looked = await h.look([0, -6, 0]);
				const withPane = await h.redSum(await h.refresh([node]));
				SDV.sceneTree.root.removeChild(object);
				const without = await h.redSum(await h.refresh([node]));
				return {
					looked,
					withPane,
					without,
					smooth: (await h.summary([node], 1)).smooth,
				};
			},
			{pane, lineY},
		);
		const text = JSON.stringify(result);
		expect(result.smooth, text).toBe(true);
		// the camera is where the scene was set up
		expect(result.looked, text).toBe(true);
		// the line alone: one pixel wide, 255 per column
		expect(result.without, text).toBeGreaterThan(0.8);
		const ratio = result.withPane / result.without;
		if (keeps) expect(ratio, text).toBeGreaterThan(0.97);
		else {
			// seen through the back and the front face of the box, each of
			// opacity 0.35: 65 % of the colour twice
			expect(ratio, text).toBeGreaterThan(0.35);
			expect(ratio, text).toBeLessThan(0.5);
		}
	});
}

test("SS-10875 a line object with castShadow stays a GL line", async ({
	page,
}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const h = (window as any).__ss10875;
		perf.viewport.show = true;
		// alone: an individual GL line, not a batch of one
		const lone = h.add(1, "LINES", "#336699", {castShadow: true});
		const loneSummary = await h.summary(lone, 2);
		// together: a GL line batch
		const more = h.add(2, "LINES", "#336699", {
			castShadow: true,
			start: 1,
		});
		const together = await h.summary([...lone, ...more], 2);
		const batch = h.objects().batches[0];
		const batchSmooth = batch.smooth ?? false;
		const batchCastShadow = batch.castShadow;
		// lines without castShadow next to them are a smooth batch of their own
		const plain = h.add(3, "LINES", "#336699", {start: 10});
		await h.summary(plain, 2);
		const kinds = h.objects().batches.map((b: any) => ({
			smooth: b.isMesh === true,
			castShadow: b.castShadow,
		}));
		return {loneSummary, together, batchSmooth, batchCastShadow, kinds};
	});
	const text = JSON.stringify(result);
	expect(result.loneSummary.batches, text).toBe(0);
	expect(result.loneSummary.sourcesVisible, text).toBe(1);
	expect(result.loneSummary.glLineDraws, text).toBeGreaterThan(0);
	expect(result.together.batches, text).toBe(1);
	expect(result.together.members, text).toBe(3);
	expect(result.together.smooth, text).toBe(false);
	expect(result.together.glLines, text).toBe(true);
	expect(result.together.corner, text).toBe(false);
	expect(result.batchSmooth, text).toBe(false);
	expect(result.batchCastShadow, text).toBe(true);
	// one GL batch with castShadow, one smooth batch that never casts one
	expect(result.kinds, text).toHaveLength(2);
	expect(result.kinds.find((k: any) => k.smooth)?.castShadow, text).toBe(
		false,
	);
	expect(result.kinds.find((k: any) => !k.smooth)?.castShadow, text).toBe(
		true,
	);
});

test("SS-10875 a line with batchable false stays a GL line outside every batch", async ({
	page,
}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const h = (window as any).__ss10875;
		perf.viewport.show = true;
		// alone: no batch, not even a batch of one
		const lone = h.add(1, "LINES", "#336699", {batchable: false});
		const loneSummary = await h.summary(lone, 2);
		// next to plain lines: those are the only batch
		const plain = h.add(2, "LINES", "#336699", {start: 10});
		const together = await h.summary(plain, 2);
		const {batches} = h.objects();
		const loneObject = lone[0].data[0].convertedObject[perf.viewport.id];
		return {
			loneSummary,
			together,
			batchCount: batches.length,
			loneIsBatched: loneObject?.userData?.batchId !== undefined,
		};
	});
	const text = JSON.stringify(result);
	expect(result.loneSummary.batches, text).toBe(0);
	expect(result.loneSummary.sourcesVisible, text).toBe(1);
	expect(result.loneSummary.glLineDraws, text).toBeGreaterThan(0);
	expect(result.together.batches, text).toBe(1);
	expect(result.together.members, text).toBe(2);
	expect(result.together.smooth, text).toBe(true);
	// the plain sources are hidden, the one that is not batchable stays visible
	expect(result.together.sourcesVisible, text).toBe(1);
	expect(result.together.glLineDraws, text).toBeGreaterThan(0);
	expect(result.batchCount, text).toBe(1);
	expect(result.loneIsBatched, text).toBe(false);
});
