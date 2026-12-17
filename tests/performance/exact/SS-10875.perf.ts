import {expect, type Page} from "@playwright/test";
import {
	isSoftwareRenderer,
	open,
	skipOnSoftwareRenderer,
	test,
} from "./harness";

/**
 * SS-10875: static line objects are drawn as smooth screen-space lines.
 * A line batch holds one quad per segment (`position`, `lineOther`,
 * `lineCorner`), flags `isMesh` and `isLine`, and is drawn as triangles with
 * the multi-draw. A lone line object is a batch of one. `viewport.smoothLines
 * = false` brings back the GL line batches and unbatched lone lines
 * (SS-10561.perf.ts is the regression test of that path).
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

function install() {
	const perf = (window as any).__perf;
	const SDV = (window as any).SDV;

	/** Segments of one member: LINES and LINE_STRIP 2, LINE_LOOP 4. */
	const segmentsOf = (mode: string) => (mode === "LINE_LOOP" ? 4 : 2);

	const positionsOf = (mode: string, x: number) => {
		if (mode === "LINES")
			return [x, 0, 0, x + 1, 0, 0, x, 1, 0, x + 1, 1, 0];
		if (mode === "LINE_STRIP") return [x, 0, 0, x + 1, 0, 0, x + 1, 1, 0];
		return [x, 0, 0, x + 1, 0, 0, x + 1, 1, 0, x, 1, 0];
	};

	/**
	 * Line objects side by side, each with a material of its own (same look),
	 * or none (`defaultMaterial`: they follow the viewport default).
	 */
	const add = (
		count: number,
		mode: string,
		color = "#336699",
		options: {
			batchable?: boolean;
			castShadow?: boolean;
			defaultMaterial?: boolean;
			start?: number;
		} = {},
	) => {
		const nodes: any[] = [];
		const first = options.start ?? 0;
		for (let i = first; i < first + count; i++) {
			const positions = new Float32Array(positionsOf(mode, i * 2));
			const geometry = new SDV.GeometryData(
				new SDV.PrimitiveData({
					POSITION: new SDV.AttributeData(
						positions,
						3,
						12,
						0,
						4,
						false,
						positions.length,
					),
				}),
				SDV.PRIMITIVE_MODE[mode],
			);
			if (!options.defaultMaterial)
				geometry.material = new SDV.MaterialBasicLineData({color});
			if (options.castShadow) geometry.castShadow = true;
			if (options.batchable === false) geometry.batchable = false;
			const node = new SDV.TreeNode(`line${i}`);
			node.addData(geometry);
			SDV.sceneTree.root.addChild(node);
			nodes.push(node);
		}
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		return nodes;
	};

	const objects = () => {
		const batches: any[] = [];
		const sources: any[] = [];
		perf.viewport.threeJsCoreObjects.scene.traverse((object: any) => {
			if (object.isBatchedMesh && object.isLine) batches.push(object);
			else if (object.isLine) sources.push(object);
		});
		return {batches, sources};
	};

	const stats = {lines: 0, triangles: 0, calls: 0};
	const renderer = perf.renderer;
	const render = renderer.render;
	renderer.render = (scene: any, camera: any) => {
		const result = render.call(renderer, scene, camera);
		stats.lines += renderer.info.render.lines;
		stats.triangles += renderer.info.render.triangles;
		return result;
	};

	/** The state of the lines after the next frame. */
	const summary = async (nodes: any[], segments: number) => {
		await perf.nextFrame();
		stats.lines = 0;
		stats.triangles = 0;
		perf.renders.length = 0;
		perf.viewport.render();
		await perf.nextFrame();
		const {batches, sources} = objects();
		// the smooth batch when there is one next to a GL batch
		const batch = batches.find((b: any) => b.isMesh === true) ?? batches[0];
		const ids = nodes.map(
			(n: any) =>
				n.data[0].convertedObject[perf.viewport.id]?.userData?.batchId,
		);
		const canvas = perf.renders.filter((r: any) => r.target === null);
		return {
			batches: batches.length,
			members: batch
				? ids.filter((id: any) => id !== undefined).length
				: 0,
			smooth: batch
				? batch.isMesh === true && batch.isLine === true
				: null,
			glLines: batch
				? batch.isLineSegments === true ||
					batch.isLineLoop === true ||
					(batch.isLine === true && batch.isMesh !== true)
				: null,
			corner: batch ? batch.geometry.hasAttribute("lineCorner") : null,
			indexCount: batch ? batch.geometry.index?.count : null,
			expectedIndexCount: 6 * segments * nodes.length,
			visible: batch
				? ids.filter((id: number) => batch.getVisibleAt(id)).length
				: 0,
			sources: sources.length,
			sourcesVisible: sources.filter((s: any) => s.visible).length,
			calls: canvas.length ? canvas[canvas.length - 1].calls : null,
			lastTriangles: canvas.length
				? canvas[canvas.length - 1].triangles
				: null,
			// two triangles per segment, drawn twice: depth pre-pass and colour
			expectedTriangles: 4 * segments * nodes.length,
			glLineDraws: stats.lines,
			triangles: stats.triangles,
		};
	};

	/** A real raycaster, taken from `raytraceScene` through a probe mesh. */
	let raycaster: any = null;
	const capture = () => {
		const geometry = perf.boxGeometry([500, 500, 0], [501, 501, 1]);
		const node = new SDV.TreeNode("probe");
		node.addData(geometry);
		SDV.sceneTree.root.addChild(node);
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		const mesh = geometry.convertedObject[perf.viewport.id];
		const raycast = mesh.raycast;
		mesh.raycast = function (this: any, caster: any, hits: any[]) {
			raycaster = caster;
			return raycast.call(this, caster, hits);
		};
		perf.viewport.raytraceScene([500.5, 500.5, 10], [0, 0, -1]);
		mesh.raycast = raycast;
		return raycaster !== null;
	};

	/** The first line hit by a ray down at x, y = 0: member index and distance. */
	const pick = (nodes: any[], x: number) => {
		raycaster.near = 0;
		raycaster.far = Infinity;
		raycaster.params.Line = {threshold: 0.1};
		raycaster.set({x, y: 0, z: 10}, {x: 0, y: 0, z: -1});
		const hits = raycaster
			.intersectObject(perf.viewport.threeJsCoreObjects.scene, true)
			// `intersectObject` also tests the hidden source line objects
			.filter((hit: any) => hit.object.isBatchedMesh);
		const hit = hits[0];
		if (!hit) return null;
		const index = nodes.findIndex(
			(n: any) =>
				n.data[0].convertedObject[perf.viewport.id]?.userData
					?.batchId === hit.batchId,
		);
		return {
			index,
			batchId: hit.batchId ?? null,
			distance: Math.round(hit.distance * 1e6) / 1e6,
		};
	};

	const colours = (nodes: any[]) => {
		const {batches} = objects();
		const batch = batches[0];
		const colour = new (batch.material.color.constructor as any)();
		return nodes.map((n: any) => {
			const id =
				n.data[0].convertedObject[perf.viewport.id].userData.batchId;
			batch.getColorAt(id, colour);
			return colour.getHexString();
		});
	};

	/** The blend and depth state of the batch material. */
	const materialState = () => {
		const batch = objects().batches.find((b: any) => b.isMesh === true);
		const m = batch.material;
		return {
			transparent: m.transparent,
			depthWrite: m.depthWrite,
			depthTest: m.depthTest,
			blending: m.blending,
			blendSrc: m.blendSrc,
			blendDst: m.blendDst,
			blendSrcAlpha: m.blendSrcAlpha,
			blendDstAlpha: m.blendDstAlpha,
			side: m.side,
			forceSinglePass: m.forceSinglePass,
			renderOrder: batch.renderOrder,
		};
	};

	/** What one frame draws, in order: opaque and transparent meshes and smooth line batches. */
	const drawOrder = async () => {
		await perf.nextFrame();
		const log: string[] = [];
		const original = renderer.renderBufferDirect;
		renderer.renderBufferDirect = function (this: any, ...args: any[]) {
			const material = args[3];
			const object = args[4];
			log.push(
				object.isBatchedMesh && object.isLine
					? material.colorWrite === false
						? "lineDepth"
						: "line"
					: material.transparent
						? "transparent"
						: "opaque",
			);
			return original.apply(this, args);
		};
		try {
			perf.viewport.render();
			await perf.nextFrame();
		} finally {
			renderer.renderBufferDirect = original;
		}
		return log;
	};

	/** The pixels of a screenshot url. */
	const decode = async (url: string) => {
		const image = new Image();
		image.src = url;
		await image.decode();
		const canvas = document.createElement("canvas");
		canvas.width = image.width;
		canvas.height = image.height;
		const context = canvas.getContext("2d")!;
		context.drawImage(image, 0, 0);
		return {
			width: image.width,
			height: image.height,
			data: context.getImageData(0, 0, image.width, image.height).data,
		};
	};

	/** Black horizontal line on white, camera in front, no post-processing. */
	const blackLine = async () => {
		const viewport = perf.viewport;
		viewport.clearColor = "#ffffff";
		const positions = new Float32Array([-1, 0, 0, 1, 0, 0]);
		const geometry = new SDV.GeometryData(
			new SDV.PrimitiveData({
				POSITION: new SDV.AttributeData(
					positions,
					3,
					12,
					0,
					4,
					false,
					positions.length,
				),
			}),
			SDV.PRIMITIVE_MODE.LINES,
		);
		geometry.material = new SDV.MaterialBasicLineData({color: "#000000"});
		const node = new SDV.TreeNode("width");
		node.addData(geometry);
		SDV.sceneTree.root.addChild(node);
		SDV.sceneTree.root.updateVersion();
		viewport.update();
		viewport.show = true;
		await viewport.camera.set([0, 0, 6], [0, 0, 0], {duration: 0});
		await perf.nextFrame();
		return node;
	};

	/** Darkness summed over the columns around the centre: the line width in pixels. */
	const columnSums = async (url: string) => {
		const {data, width, height} = await decode(url);
		const sums: number[] = [];
		const from = Math.floor(width / 2) - 8;
		for (let x = from; x < from + 16; x++) {
			let sum = 0;
			for (let y = 0; y < height; y++)
				sum += 1 - data[(y * width + x) * 4] / 255;
			sums.push(sum);
		}
		return {
			imageHeight: height,
			min: Math.min(...sums),
			max: Math.max(...sums),
			mean: sums.reduce((a, c) => a + c, 0) / sums.length,
		};
	};

	/** Pixels of a screenshot that are clearly red. */
	const redPixels = async (url: string) => {
		const {data, width, height} = await decode(url);
		let count = 0;
		for (let i = 0; i < width * height; i++)
			if (data[i * 4] - data[i * 4 + 1] > 40) count++;
		return count;
	};

	/**
	 * Put the camera at a position looking at the origin. The first frames of
	 * a new scene fit the camera to it, so set it until it stays.
	 */
	const look = async (position: number[]) => {
		for (let i = 0; i < 6; i++) {
			await perf.nextFrame();
			await perf.viewport.camera.set(position, [0, 0, 0], {
				duration: 0,
			});
			await perf.nextFrame();
			const now = perf.viewport.camera.position;
			if (position.every((v, k) => Math.abs(now[k] - v) < 1e-3))
				return true;
		}
		return false;
	};

	/** A box node. */
	const box = (
		name: string,
		min: number[],
		max: number[],
		material: any,
		renderOrder = 0,
	) => {
		const geometry = perf.boxGeometry(min, max);
		geometry.material = material;
		geometry.renderOrder = renderOrder;
		const node = new SDV.TreeNode(name);
		node.addData(geometry);
		SDV.sceneTree.root.addChild(node);
		return node;
	};

	/**
	 * A horizontal line along x of the given half length at height z and
	 * depth y. The viewer is z-up: a camera at [0, -d, 0] looks along +y, so
	 * a larger y is farther away, and the view is not tilted (a camera
	 * straight above the scene is moved to the polar limit).
	 */
	const lineAt = (
		name: string,
		y: number,
		color: string,
		half = 1,
		properties: Record<string, unknown> = {},
		z = 0,
		vertical = false,
	) => {
		const positions = new Float32Array(
			vertical ? [z, y, -half, z, y, half] : [-half, y, z, half, y, z],
		);
		const geometry = new SDV.GeometryData(
			new SDV.PrimitiveData({
				POSITION: new SDV.AttributeData(
					positions,
					3,
					12,
					0,
					4,
					false,
					positions.length,
				),
			}),
			SDV.PRIMITIVE_MODE.LINES,
		);
		geometry.material = new SDV.MaterialBasicLineData({
			color,
			...properties,
		});
		const node = new SDV.TreeNode(name);
		node.addData(geometry);
		SDV.sceneTree.root.addChild(node);
		return node;
	};

	/** Draw the scene tree as it is now, and the screenshot of that frame. */
	const refresh = async (nodes: any[]) => {
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		perf.viewport.show = true;
		await summary(nodes, 1);
		// drawn and read in the same call
		return perf.viewport.getScreenshot("image/png");
	};

	/**
	 * The number of clearly red pixels along the line: per column, or per row
	 * when the line is vertical in the image (the orthographic camera).
	 */
	const redProfile = async (url: string) => {
		const {data, width, height} = await decode(url);
		const columns = new Array<number>(width).fill(0);
		const rows = new Array<number>(height).fill(0);
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++) {
				const i = (y * width + x) * 4;
				if (data[i] > 40 && data[i + 1] < 20) {
					columns[x]++;
					rows[y]++;
				}
			}
		const used = (a: number[]) => a.filter((c) => c > 0).length;
		return used(columns) >= used(rows) ? columns : rows;
	};

	/** The red channel summed per column, averaged over the columns around the centre. */
	const redSum = async (url: string) => {
		const {data, width, height} = await decode(url);
		let total = 0;
		const from = Math.floor(width / 2) - 8;
		for (let x = from; x < from + 16; x++)
			for (let y = 0; y < height; y++)
				total += data[(y * width + x) * 4] / 255;
		return total / 16;
	};

	/** The uniforms and the target of every colour draw of a smooth batch. */
	const recordDraws = () => {
		const draws: any[] = [];
		const original = renderer.renderBufferDirect;
		renderer.renderBufferDirect = function (this: any, ...args: any[]) {
			const material = args[3];
			const object = args[4];
			if (
				object.isBatchedMesh &&
				object.isLine &&
				object.smooth &&
				material.colorWrite !== false
			) {
				const target = renderer.getRenderTarget();
				const uniforms = object.screenLineUniforms;
				draws.push({
					target: target ? [target.width, target.height] : null,
					resolution: uniforms.sdLineResolution.value.toArray(),
					width: uniforms.sdLineWidth.value,
					cssHeight: renderer.getSize(
						new (uniforms.sdLineResolution.value
							.constructor as any)(),
					).y,
					buffer: [
						renderer.getContext().drawingBufferWidth,
						renderer.getContext().drawingBufferHeight,
					],
				});
			}
			return original.apply(this, args);
		};
		return {
			draws,
			stop: () => {
				renderer.renderBufferDirect = original;
			},
		};
	};

	(window as any).__ss10875 = {
		add,
		box,
		lineAt,
		look,
		refresh,
		redProfile,
		redSum,
		decode,
		recordDraws,
		objects,
		summary,
		capture,
		pick,
		colours,
		segmentsOf,
		materialState,
		drawOrder,
		blackLine,
		columnSums,
		redPixels,
	};
}

async function start(page: Page) {
	await open(page);
	await page.evaluate(async () => {
		await (window as any).__perf.create({shadows: false});
	});
	await page.evaluate(install);
}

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

/**
 * One black horizontal line on white, no post-processing: the darkness summed
 * over a canvas column is the line width in device pixels. The viewport is
 * 800 x 500, so the drawing buffer (1600 x 1000 at ratio 2) stays under the
 * cap of 1920 x 1080 and the pixel ratio is not reduced.
 */
for (const ratio of [1, 2]) {
	test.describe(`device pixel ratio ${ratio}`, () => {
		test.use({
			viewport: {width: 800, height: 500},
			deviceScaleFactor: ratio,
		});
		test(`SS-10875 the line is 1 CSS pixel wide (${ratio} device pixels)`, async ({
			page,
		}) => {
			await start(page);
			const result = await page.evaluate(async () => {
				const perf = (window as any).__perf;
				const h = (window as any).__ss10875;
				const viewport = perf.viewport;
				const node = await h.blackLine();
				const summary = await h.summary([node], 1);
				// drawn and read in the same call
				const url = viewport.getScreenshot("image/png");
				return {
					summary,
					dpr: window.devicePixelRatio,
					cssHeight: perf.renderer.domElement.clientHeight,
					...(await h.columnSums(url)),
				};
			});
			const text = JSON.stringify(result);
			expect(result.summary.smooth, text).toBe(true);
			expect(result.dpr, text).toBe(ratio);
			// the whole viewport at the device pixel ratio, not capped
			expect(result.cssHeight, text).toBe(500);
			expect(result.imageHeight, text).toBe(500 * ratio);
			// device pixels per CSS pixel of the screenshot
			const scale = result.imageHeight / result.cssHeight;
			expect(scale, text).toBe(ratio);
			expect(result.mean, text).toBeGreaterThan(scale * 0.8);
			expect(result.mean, text).toBeLessThan(scale * 1.2);
			// the same width in every column
			expect(result.max - result.min, text).toBeLessThan(0.2);
		});
	});
}

/**
 * A screenshot at another size resizes the canvas, its CSS size and its
 * drawing buffer together. The line keeps its thickness relative to the
 * image: 1 CSS pixel of the viewport times image height over viewport height,
 * so a screenshot of twice the size has a line of 2 pixels and one of half
 * the size a line of coverage 0.5.
 */
test.describe("screenshot size", () => {
	test.use({viewport: {width: 800, height: 600}, deviceScaleFactor: 1});
	for (const factor of [0.5, 1, 2]) {
		test(`SS-10875 the line is ${factor} pixels wide at ${factor} times the canvas size`, async ({
			page,
		}) => {
			await start(page);
			const result = await page.evaluate(async (scale) => {
				const perf = (window as any).__perf;
				const h = (window as any).__ss10875;
				const node = await h.blackLine();
				const summary = await h.summary([node], 1);
				const url = await perf.viewport.getScreenshotAdvanced(
					"image/png",
					1,
					{width: 800 * scale, height: 600 * scale},
				);
				// after the screenshot the canvas and the line are as before
				const after = await h.summary([node], 1);
				const again = perf.viewport.getScreenshot("image/png");
				return {
					summary,
					after,
					...(await h.columnSums(url)),
					restored: await h.columnSums(again),
				};
			}, factor);
			const text = JSON.stringify(result);
			expect(result.summary.smooth, text).toBe(true);
			expect(result.imageHeight, text).toBe(600 * factor);
			expect(result.mean, text).toBeGreaterThan(factor * 0.85);
			expect(result.mean, text).toBeLessThan(factor * 1.15);
			expect(result.max - result.min, text).toBeLessThan(0.2);
			// the reference height does not stay behind
			expect(result.restored.imageHeight, text).toBe(600);
			expect(result.restored.mean, text).toBeGreaterThan(0.85);
			expect(result.restored.mean, text).toBeLessThan(1.15);
		});
	}
});

/**
 * A moving frame at a reduced render scale is drawn into a smaller target
 * (post-processing is on): the resolution uniform is that target, and the
 * width is 1 CSS pixel in target pixels, so below 1. At rest it is the full
 * size again.
 */
test("SS-10875 the width and resolution follow the reduced target of a moving frame", async ({
	page,
}) => {
	await start(page);
	await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const h = (window as any).__ss10875;
		const viewport = perf.viewport;
		viewport.renderScaleWhileMoving = 0.5;
		// any effect turns on the post-processing, which has the targets
		viewport.postProcessing.addEffect({
			type: SDV.POST_PROCESSING_EFFECT_TYPE.VIGNETTE,
			properties: {darkness: 0},
		});
		// the still phase must not start in the middle of the drag
		viewport.beautyRenderDelay = 5000;
		const node = await h.blackLine();
		await h.summary([node], 1);
		// a frame at rest, drawn at full size
		const recording = h.recordDraws();
		(window as any).__recording = recording;
		perf.viewport.render();
		await perf.nextFrame();
		(window as any).__rest = recording.draws.slice();
		recording.draws.length = 0;
	});
	const canvas = await page.locator("#canvas").boundingBox();
	const x = canvas!.x + canvas!.width / 2;
	const y = canvas!.y + canvas!.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	for (let i = 1; i <= 15; i++) {
		await page.mouse.move(x + i * 10, y + i * 4);
		await page.waitForTimeout(60);
	}
	const moving = await page.evaluate(() => {
		const recording = (window as any).__recording;
		const draws = recording.draws.slice();
		recording.draws.length = 0;
		return draws;
	});
	await page.mouse.up();
	const rest = await page.evaluate(() => {
		(window as any).__recording.stop();
		return (window as any).__rest;
	});
	const text = JSON.stringify({moving: moving.slice(-3), rest});
	const reduced = moving.filter(
		(d: any) => d.target && d.target[1] < d.buffer[1],
	);
	expect(reduced.length, text).toBeGreaterThan(0);
	for (const d of reduced) {
		expect(d.resolution, text).toEqual(d.target);
		expect(d.width, text).toBeCloseTo(d.target[1] / d.cssHeight, 6);
		expect(d.width, text).toBeLessThan(0.75);
	}
	expect(rest.length, text).toBeGreaterThan(0);
	for (const d of rest) {
		const height = d.target ? d.target[1] : d.buffer[1];
		expect(d.resolution[1], text).toBe(height);
		expect(d.width, text).toBeCloseTo(height / d.cssHeight, 6);
		expect(d.width, text).toBeGreaterThan(0.9);
	}
});

/**
 * Lines that cannot be drawn as quads stay GL lines (not batched alone, no
 * smooth batch): a dashed line (`LineDashedMaterial` has no batching chunks)
 * and a transparent line that writes depth (it would need sorting).
 */
/**
 * A dashed line is a `LineDashedMaterial`. The data API has no such material,
 * so the page builds one line object from the constructors of a converted
 * line (the bundle does not export three.js) and adds it to the scene tree
 * as a `ThreejsData`, which goes through the same batching as every other
 * line. The material is a `LineBasicMaterial` with the type and the dash
 * properties of `LineDashedMaterial` (three.js picks the shader by `type`).
 * Two of them next to two plain lines: the plain ones are the only batch.
 */
test("SS-10875 a dashed line stays a GL line", async ({page}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const h = (window as any).__ss10875;
		perf.viewport.show = true;
		const plain = [
			h.lineAt("a", 0, "#336699"),
			h.lineAt("b", 1, "#336699"),
		];
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		const smooth = await h.summary(plain, 1);
		const donor = plain[0].data[0].convertedObject[perf.viewport.id];
		const dashed = [2, 3].map((y) => {
			const material = new donor.material.constructor({color: 0x336699});
			material.type = "LineDashedMaterial";
			material.isLineDashedMaterial = true;
			material.dashSize = 0.2;
			material.gapSize = 0.1;
			material.scale = 1;
			const geometry = new donor.geometry.constructor();
			geometry.setAttribute(
				"position",
				new (donor.geometry.getAttribute("position").constructor)(
					new Float32Array([-1, y, 0, 1, y, 0]),
					3,
				),
			);
			const line = new donor.constructor(geometry, material);
			const node = new SDV.TreeNode(`dashed${y}`);
			node.addData(new SDV.ThreejsData(line));
			SDV.sceneTree.root.addChild(node);
			return line;
		});
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		const after = await h.summary(plain, 1);
		const {batches, sources} = h.objects();
		return {
			smooth,
			after,
			batches: batches.length,
			batchMembers: after.members,
			dashedInScene: dashed.every((line: any) => {
				let parent = line.parent;
				while (
					parent &&
					parent !== perf.viewport.threeJsCoreObjects.scene
				)
					parent = parent.parent;
				return !!parent;
			}),
			dashedVisible: dashed.filter((line: any) => line.visible).length,
			dashedType: dashed.map((line: any) => line.material.type),
			sources: sources.length,
		};
	});
	const text = JSON.stringify(result);
	expect(result.smooth.batches, text).toBe(1);
	expect(result.dashedInScene, text).toBe(true);
	expect(result.dashedType, text).toEqual([
		"LineDashedMaterial",
		"LineDashedMaterial",
	]);
	// the plain lines are the only batch; the dashed ones are drawn as GL lines
	expect(result.batches, text).toBe(1);
	expect(result.batchMembers, text).toBe(2);
	expect(result.dashedVisible, text).toBe(2);
	expect(result.after.glLineDraws, text).toBeGreaterThan(0);
});

test("SS-10875 a transparent line that writes depth stays a GL line", async ({
	page,
}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const h = (window as any).__ss10875;
		perf.viewport.show = true;
		const nodes = [
			h.lineAt("a", 0, "#336699", 1, {opacity: 0.5, depthWrite: true}),
			h.lineAt("b", 1, "#336699", 1, {opacity: 0.5, depthWrite: true}),
		];
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		const summary = await h.summary(nodes, 1);
		// a plain line next to them is a smooth batch of its own
		const plain = h.lineAt("plain", 2, "#336699");
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		const withPlain = await h.summary([plain], 1);
		const {batches, sources} = h.objects();
		return {
			summary,
			withPlain,
			batchKinds: batches.map((b: any) => b.isMesh === true),
			sources: sources.length,
			sourcesVisible: sources.filter((s: any) => s.visible).length,
		};
	});
	const text = JSON.stringify(result);
	// no batch, two individual GL lines
	expect(result.summary.batches, text).toBe(0);
	expect(result.summary.sourcesVisible, text).toBe(2);
	expect(result.summary.glLineDraws, text).toBeGreaterThan(0);
	// each blended line is drawn in two side passes
	expect(result.summary.calls, text).toBe(4);
	// the plain line is the only smooth batch; the two stay GL lines
	expect(result.batchKinds, text).toEqual([true]);
	expect(result.sourcesVisible, text).toBe(2);
});

/**
 * The core depth pre-pass also works in a moving frame at a reduced render
 * scale, where the line is thinner than one target pixel: a line in front of a
 * pane that writes depth keeps its colour: its pixels are red, not covered by
 * the green of the pane (the soft edge mixes the two, so some are neither).
 */
test("SS-10875 a line in front of a depth-writing pane keeps its colour in a moving frame", async ({
	page,
}) => {
	await start(page);
	await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const h = (window as any).__ss10875;
		const viewport = perf.viewport;
		viewport.clearColor = "#000000";
		viewport.renderScaleWhileMoving = 0.5;
		viewport.postProcessing.addEffect({
			type: SDV.POST_PROCESSING_EFFECT_TYPE.VIGNETTE,
			properties: {darkness: 0},
		});
		viewport.beautyRenderDelay = 5000;
		const node = h.lineAt("line", -1, "#ff0000");
		(window as any).__recording = h.recordDraws();
		h.box(
			"pane",
			[-1.5, 0, -1.5],
			[1.5, 1, 1.5],
			new SDV.MaterialUnlitData({
				color: "#00ff00",
				opacity: 0.35,
				depthWrite: true,
			}),
		);
		SDV.sceneTree.root.updateVersion();
		viewport.update();
		viewport.show = true;
		(window as any).__looked = await h.look([0, -6, 0]);
		await h.summary([node], 1);
		const stats = {frames: 0, kept: 0, tinted: 0, down: false};
		(window as any).__stats = stats;
		const canvas = perf.renderer.domElement;
		const copy = document.createElement("canvas");
		const context = copy.getContext("2d", {willReadFrequently: true})!;
		viewport.postRenderingCallback = () => {
			if (!stats.down) return;
			copy.width = canvas.width;
			copy.height = canvas.height;
			context.drawImage(canvas, 0, 0);
			const data = context.getImageData(
				0,
				0,
				copy.width,
				copy.height,
			).data;
			stats.frames++;
			for (let i = 0; i < data.length; i += 4) {
				// the line seen over the pane is red or orange; with the pane
				// drawn over it, the pane's green dominates
				if (data[i] <= 90) continue;
				if (data[i] > 1.5 * data[i + 1]) stats.kept++;
				else stats.tinted++;
			}
		};
	});
	const canvas = await page.locator("#canvas").boundingBox();
	const x = canvas!.x + canvas!.width / 2;
	const y = canvas!.y + canvas!.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.evaluate(() => ((window as any).__stats.down = true));
	for (let i = 1; i <= 10; i++) {
		await page.mouse.move(x + i * 3, y + i);
		await page.waitForTimeout(60);
	}
	const stats = await page.evaluate(() => {
		(window as any).__stats.down = false;
		const recording = (window as any).__recording;
		recording.stop();
		return {
			...(window as any).__stats,
			looked: (window as any).__looked,
			draws: recording.draws.slice(-3),
			reduced: recording.draws.filter(
				(d: any) =>
					d.width < 0.75 && d.target && d.target[1] < d.buffer[1],
			).length,
		};
	});
	await page.mouse.up();
	const text = JSON.stringify(stats);
	// the frames above were drawn into a smaller target with a thin line
	expect(stats.reduced, text).toBeGreaterThan(0);
	expect(stats.looked, text).toBe(true);
	expect(stats.frames, text).toBeGreaterThan(0);
	expect(stats.kept, text).toBeGreaterThan(100 * stats.frames);
	// without the pre-pass about 2 pixels per frame are red, with it about 230
});

/**
 * A line with `alphaMode` BLEND does not write depth, so it stays behind what
 * is drawn later, as before: no pre-pass. The pane tints its pixels. A plain
 * line keeps its colour.
 */
for (const {name, properties, keeps} of [
	{name: "a plain line", properties: {}, keeps: true},
	{
		name: "a BLEND line",
		properties: {opacity: 0.5, depthWrite: false},
		keeps: false,
	},
]) {
	test(`SS-10875 ${name} in front of a depth-writing pane ${keeps ? "keeps its colour" : "has no depth pre-pass"}`, async ({
		page,
	}) => {
		await start(page);
		const result = await page.evaluate(async (lineProperties) => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			const h = (window as any).__ss10875;
			const viewport = perf.viewport;
			viewport.clearColor = "#000000";
			const pixel = (2 * 5 * Math.tan(Math.PI / 6)) / 720;
			const node = h.lineAt(
				"line",
				-1,
				"#ff0000",
				1,
				lineProperties,
				pixel / 2,
			);
			const pane = h.box(
				"pane",
				[-1.5, 0, -1.5],
				[1.5, 1, 1.5],
				new SDV.MaterialUnlitData({
					color: "#00ff00",
					opacity: 0.35,
					depthWrite: true,
				}),
			);
			SDV.sceneTree.root.updateVersion();
			viewport.update();
			viewport.show = true;
			const looked = await h.look([0, -6, 0]);
			const withPane = await h.redSum(await h.refresh([node]));
			SDV.sceneTree.root.removeChild(pane);
			const without = await h.redSum(await h.refresh([node]));
			const batch = h.objects().batches[0];
			return {looked, withPane, without, prePass: batch.depthPrePass};
		}, properties);
		const text = JSON.stringify(result);
		expect(result.looked, text).toBe(true);
		expect(result.without, text).toBeGreaterThan(0.3);
		const ratio = result.withPane / result.without;
		expect(result.prePass, text).toBe(keeps);
		if (keeps) expect(ratio, text).toBeGreaterThan(0.97);
		else expect(ratio, text).toBeLessThan(0.95);
	});
}

/**
 * A clipping plane clips the depth pre-pass too (`syncScreenLineDepthMaterial`).
 * The plane x >= 0 is on the batch material. In front of a depth-writing pane
 * the left half of the line is clipped: there the image is the image of the
 * pane without the line. If the pre-pass did not clip, it would write depth
 * on the left half and the pane would be missing there.
 */
test("SS-10875 a clipping plane clips the depth pre-pass", async ({page}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const h = (window as any).__ss10875;
		const viewport = perf.viewport;
		viewport.clearColor = "#000000";
		const node = h.lineAt("line", -1, "#ff0000");
		const pane = h.box(
			"pane",
			[-1.5, 0, -1.5],
			[1.5, 1, 1.5],
			new SDV.MaterialUnlitData({
				color: "#00ff00",
				opacity: 0.35,
				depthWrite: true,
			}),
		);
		SDV.sceneTree.root.updateVersion();
		viewport.update();
		viewport.show = true;
		const looked = await h.look([0, -6, 0]);
		await h.summary([node], 1);
		perf.renderer.localClippingEnabled = true;
		const batch = h.objects().batches[0];
		batch.material.clippingPlanes = [
			{normal: {x: 1, y: 0, z: 0}, constant: 0},
		];
		const clipped = await h.decode(await h.refresh([node]));
		// the pane alone
		node.visible = false;
		SDV.sceneTree.root.updateVersion();
		viewport.update();
		const alone = await h.decode(await h.refresh([]));
		void pane;
		let leftDiff = 0;
		let rightDiff = 0;
		for (let y = 0; y < clipped.height; y++)
			for (let x = 0; x < clipped.width; x++) {
				const i = (y * clipped.width + x) * 4;
				const diff =
					Math.abs(clipped.data[i] - alone.data[i]) +
					Math.abs(clipped.data[i + 1] - alone.data[i + 1]) +
					Math.abs(clipped.data[i + 2] - alone.data[i + 2]);
				if (diff > 24)
					if (x < clipped.width / 2 - 4) leftDiff++;
					else if (x > clipped.width / 2 + 4) rightDiff++;
			}
		return {looked, leftDiff, rightDiff};
	});
	const text = JSON.stringify(result);
	expect(result.looked, text).toBe(true);
	// the kept half is the red line, the clipped half is the bare pane
	expect(result.rightDiff, text).toBeGreaterThan(50);
	expect(result.leftDiff, text).toBe(0);
});

/**
 * The soft edge of a line stays out of the depth buffer: a line behind a
 * crossing line in the same batch loses only the core of the front line (about
 * one pixel), not its whole 3 pixel quad.
 */
test("SS-10875 a crossing line cuts the line behind it by its core only", async ({
	page,
}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const h = (window as any).__ss10875;
		const viewport = perf.viewport;
		viewport.clearColor = "#000000";
		const pixel = (2 * 5.05 * Math.tan(Math.PI / 6)) / 720;
		// the back line is red, the front line (nearer the camera) is blue
		const back = h.lineAt("back", -1, "#ff0000", 1.2, {}, pixel / 2);
		const front = h.lineAt(
			"front",
			-1.05,
			"#0000ff",
			1,
			{},
			pixel / 2,
			true,
		);
		SDV.sceneTree.root.updateVersion();
		viewport.update();
		viewport.show = true;
		const looked = await h.look([0, -6, 0]);
		const url = await h.refresh([back, front]);
		const {data, width, height} = await h.decode(url);
		// the row of the back line, the column of the front line
		let row = 0;
		let best = -1;
		for (let y = 0; y < height; y++) {
			let sum = 0;
			for (let x = 0; x < width; x++) sum += data[(y * width + x) * 4];
			if (sum > best) {
				best = sum;
				row = y;
			}
		}
		let crossing = 0;
		best = -1;
		for (let x = 0; x < width; x++) {
			const blue = data[(row * width + x) * 4 + 2];
			if (blue > best) {
				best = blue;
				crossing = x;
			}
		}
		// columns near the crossing where the row is not red
		let gap = 0;
		for (let x = crossing - 8; x <= crossing + 8; x++)
			if (data[(row * width + x) * 4] < 60) gap++;
		// red away from the crossing, to see that the row is the line
		const away = data[(row * width + crossing - 30) * 4];
		return {looked, row, crossing, gap, away, blue: best};
	});
	const text = JSON.stringify(result);
	expect(result.looked, text).toBe(true);
	expect(result.away, text).toBeGreaterThan(150);
	expect(result.blue, text).toBeGreaterThan(150);
	// the front line's own pixels and nothing else
	expect(result.gap, text).toBeLessThanOrEqual(2);
});

/**
 * The depth pre-pass program is compiled with the scene, lights and shadows
 * included in its key: no program is linked inside a frame.
 */
for (const shadows of [true, false]) {
	test(`SS-10875 the depth pre-pass program is compiled before the first frame (shadows ${shadows ? "on" : "off"})`, async ({
		page,
	}) => {
		if (shadows)
			await skipOnSoftwareRenderer(
				page,
				"the shadow map is off on SwiftShader",
			);
		await open(page);
		const result = await page.evaluate(async (withShadows) => {
			const perf = (window as any).__perf;
			await perf.create({shadows: withShadows, beautyDelay: 50});
			(
				perf.viewport.lightScene ?? perf.viewport.createLightScene()
			).addDirectionalLight({
				castShadow: withShadows,
				direction: [-1, -1, -2],
			});
			let depthDraws = 0;
			const direct = perf.renderer.renderBufferDirect;
			perf.renderer.renderBufferDirect = function (...args: any[]) {
				if (args[4].isBatchedMesh && args[3].colorWrite === false)
					depthDraws++;
				return direct.apply(this, args);
			};
			const gl = perf.gl;
			let links = 0;
			let inRender = 0;
			let rendering = false;
			const linkProgram = gl.linkProgram.bind(gl);
			gl.linkProgram = (program: WebGLProgram) => {
				links++;
				if (rendering) inRender++;
				return linkProgram(program);
			};
			const render = perf.renderer.render;
			perf.renderer.render = (...args: any[]) => {
				rendering = true;
				try {
					return render.apply(perf.renderer, args);
				} finally {
					rendering = false;
				}
			};
			const SDV = (window as any).SDV;
			const make = (i: number) => {
				const positions = new Float32Array([i, 0, 0, i + 1, 0, 0]);
				const geometry = new SDV.GeometryData(
					new SDV.PrimitiveData({
						POSITION: new SDV.AttributeData(
							positions,
							3,
							12,
							0,
							4,
							false,
							positions.length,
						),
					}),
					SDV.PRIMITIVE_MODE.LINES,
				);
				geometry.material = new SDV.MaterialBasicLineData({
					color: "#336699",
				});
				const node = new SDV.TreeNode(`l${i}`);
				node.addData(geometry);
				SDV.sceneTree.root.addChild(node);
			};
			for (let i = 0; i < 5; i++) make(i * 2);
			SDV.sceneTree.root.updateVersion();
			perf.viewport.update();
			perf.viewport.show = true;
			for (let i = 0; i < 4; i++) await perf.nextFrame();
			let smooth = 0;
			perf.viewport.threeJsCoreObjects.scene.traverse((o: any) => {
				if (o.isBatchedMesh && o.isMesh && o.isLine && o.depthPrePass)
					smooth++;
			});
			return {links, inRender, smooth, depthDraws};
		}, shadows);
		const text = JSON.stringify(result);
		expect(result.links, text).toBeGreaterThan(0);
		expect(result.inRender, text).toBe(0);
		// the lines are one smooth batch, and its depth pre-pass was drawn
		expect(result.smooth, text).toBe(1);
		expect(result.depthDraws, text).toBeGreaterThan(0);
	});
}

/**
 * A highlighted line (hover) is drawn as a GL line while it is highlighted,
 * and picking finds the same member as for the batch.
 */
test("SS-10875 a hovered line falls back to a GL line", async ({page}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const h = (window as any).__ss10875;
		const {InteractionEngine, HoverManager, InteractionData} = (
			window as any
		).SDVInteractions;
		const viewport = perf.viewport;
		const nodes = [0, 1, 2].map((i) => {
			const node = h.lineAt(`line${i}`, i, "#336699");
			node.addData(new InteractionData({hover: true}));
			return node;
		});
		SDV.sceneTree.root.updateVersion();
		viewport.update();
		viewport.show = true;
		await h.summary(nodes, 1);
		const engine = new InteractionEngine(viewport);
		const hover = new HoverManager();
		hover.effectMaterial = new SDV.MaterialBasicLineData({
			color: "#ffaa00",
		});
		engine.addInteractionManager(hover);
		const hovered: string[] = [];
		SDV.addListener(SDV.EVENTTYPE.INTERACTION.HOVER_ON, (e: any) =>
			hovered.push(...(e.nodes ?? []).map((n: any) => n.name)),
		);
		const move = (x: number, y: number) =>
			engine.onPointerMove(
				new PointerEvent("pointermove", {
					clientX: x,
					clientY: y,
					pointerId: 1,
					buttons: 0,
				}),
			);
		const before = await h.summary(nodes, 1);
		const batchId = (n: any) =>
			n.data[0].convertedObject[viewport.id].userData.batchId;
		const ids = nodes.map(batchId);
		const batchOf = () => h.objects().batches[0];
		const point = viewport.convert3Dto2D([0.5, 1, 0]).client;
		move(point[0], point[1]);
		await perf.nextFrame();
		await perf.nextFrame();
		const during = await h.summary([nodes[0], nodes[2]], 1);
		const {sources} = h.objects();
		const visibleDuring = ids.map((id: number) =>
			batchOf().getVisibleAt(id),
		);
		const result = {
			before: {batches: before.batches, glLineDraws: before.glLineDraws},
			hovered: [...hovered],
			during,
			visibleDuring,
			sourcesVisible: sources.filter((s: any) => s.visible).length,
		};
		move(1, 1);
		await perf.nextFrame();
		await perf.nextFrame();
		const after = await h.summary(nodes, 1);
		return {
			...result,
			after: {
				visible: after.visible,
				sourcesVisible: after.sourcesVisible,
				glLineDraws: after.glLineDraws,
			},
		};
	});
	const text = JSON.stringify(result);
	expect(result.before.batches, text).toBe(1);
	expect(result.before.glLineDraws, text).toBe(0);
	// picking found the member under the pointer
	expect(result.hovered, text).toContain("line1");
	// while it is highlighted, that line is a GL line of its own
	expect(result.sourcesVisible, text).toBeGreaterThan(0);
	expect(result.during.glLineDraws, text).toBeGreaterThan(0);
	// and it is hidden in the batch, the others stay
	expect(result.visibleDuring, text).toEqual([true, false, true]);
	// after the pointer left, all three are in the batch again
	expect(result.after.visible, text).toBe(3);
	expect(result.after.sourcesVisible, text).toBe(0);
	expect(result.after.glLineDraws, text).toBe(0);
});

/**
 * Custom blending drops three.js's `OPAQUE` define, so the shader forces the
 * alpha of an opaque source to 1 itself: an opaque line with `opacity` 0.5 is
 * fully red at its core, a transparent one is blended (about 0.5).
 */
for (const {name, properties, opaque} of [
	{
		name: "an opaque line with opacity 0.5",
		properties: {opacity: 0.5, transparent: false},
		opaque: true,
	},
	{
		name: "a transparent line with opacity 0.5",
		properties: {opacity: 0.5, transparent: true, depthWrite: false},
		opaque: false,
	},
]) {
	test(`SS-10875 ${name} is ${opaque ? "fully opaque" : "blended"} at its core`, async ({
		page,
	}) => {
		await start(page);
		const result = await page.evaluate(async (lineProperties) => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			const h = (window as any).__ss10875;
			const viewport = perf.viewport;
			viewport.clearColor = "#000000";
			const pixel = (2 * 6 * Math.tan(Math.PI / 6)) / 720;
			const node = h.lineAt(
				"line",
				0,
				"#ff0000",
				1,
				lineProperties,
				pixel / 2,
			);
			SDV.sceneTree.root.updateVersion();
			viewport.update();
			viewport.show = true;
			const looked = await h.look([0, -6, 0]);
			const sum = await h.redSum(await h.refresh([node]));
			return {looked, sum, smooth: h.objects().batches[0]?.isMesh};
		}, properties);
		const text = JSON.stringify(result);
		expect(result.looked, text).toBe(true);
		expect(result.smooth, text).toBe(true);
		if (opaque) expect(result.sum, text).toBeGreaterThan(0.95);
		else {
			expect(result.sum, text).toBeGreaterThan(0.4);
			expect(result.sum, text).toBeLessThan(0.6);
		}
	});
}

/**
 * Members of one batch with their own matrices (a translation, and two
 * rotations by 90 degrees with a translation): the quads go through the
 * batch matrix of each member for both endpoints. The red pixels of the
 * smooth lines lie within one pixel of the red pixels of the GL lines, both
 * ways.
 */
test("SS-10875 members with transformations are drawn where GL lines are", async ({
	page,
}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const h = (window as any).__ss10875;
		const viewport = perf.viewport;
		viewport.clearColor = "#000000";
		const nodes = [-1.5, -0.5, 0.5].map((y, i) =>
			h.lineAt(`line${i}`, y, "#ff0000", 0.6),
		);
		// column-major: a translation; a rotation about y by 90 degrees (a
		// line along x runs along z) with a translation; the same the other way
		const matrices = [
			[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 0, 0.4, 1],
			[0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, -0.8, 0.3, 0.2, 1],
			[0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0.9, 0.2, -0.3, 1],
		];
		nodes.forEach((node: any, i: number) =>
			node.addTransformation({
				id: "move",
				matrix: new Float32Array(matrices[i]),
			}),
		);
		SDV.sceneTree.root.updateVersion();
		viewport.update();
		viewport.show = true;
		const looked = await h.look([0, -6, 0]);
		const smooth = await h.decode(await h.refresh([]));
		const batches = h.objects().batches.length;
		viewport.smoothLines = false;
		const gl = await h.decode(await h.refresh([]));
		const mask = (image: any) => {
			const m = new Uint8Array(image.width * image.height);
			for (let i = 0; i < m.length; i++)
				if (image.data[i * 4] > 40 && image.data[i * 4 + 1] < 20)
					m[i] = 1;
			return m;
		};
		const near = (
			m: Uint8Array,
			x: number,
			y: number,
			w: number,
			hh: number,
		) => {
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					const xx = x + dx;
					const yy = y + dy;
					if (
						xx >= 0 &&
						yy >= 0 &&
						xx < w &&
						yy < hh &&
						m[yy * w + xx]
					)
						return true;
				}
			return false;
		};
		const a = mask(smooth);
		const b = mask(gl);
		let smoothCount = 0;
		let glCount = 0;
		let smoothAway = 0;
		let glAway = 0;
		for (let y = 0; y < smooth.height; y++)
			for (let x = 0; x < smooth.width; x++) {
				const i = y * smooth.width + x;
				if (a[i]) {
					smoothCount++;
					if (!near(b, x, y, smooth.width, smooth.height))
						smoothAway++;
				}
				if (b[i]) {
					glCount++;
					if (!near(a, x, y, smooth.width, smooth.height)) glAway++;
				}
			}
		return {looked, batches, smoothCount, glCount, smoothAway, glAway};
	});
	const text = JSON.stringify(result);
	expect(result.looked, text).toBe(true);
	expect(result.batches, text).toBe(1);
	expect(result.glCount, text).toBeGreaterThan(300);
	expect(result.smoothCount, text).toBeGreaterThan(300);
	// every red pixel of one has a red pixel of the other within one pixel
	expect(result.smoothAway, text).toBeLessThanOrEqual(
		result.smoothCount * 0.02,
	);
	expect(result.glAway, text).toBeLessThanOrEqual(result.glCount * 0.02);
});

/**
 * The camera is almost on a long line (it crosses the near plane), with the
 * endpoint behind the camera first or last: the line
 * runs from the vanishing point to where it meets the near plane, in the
 * lower left of the image, as the GL line does, and nothing is drawn above or
 * to the right of the vanishing point.
 */
for (const [name, ys] of [
	["start behind the camera", [-1, 20]],
	["end behind the camera", [20, -1]],
] as const)
	test(`SS-10875 a line that crosses the near plane is drawn from the vanishing point to the edge (${name})`, async ({
		page,
	}) => {
		await start(page);
		const result = await page.evaluate(async (ys) => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			const h = (window as any).__ss10875;
			const viewport = perf.viewport;
			viewport.clearColor = "#000000";
			// along y through the origin, uneven around the camera (y = 0)
			const positions = new Float32Array([0, ys[0], 0, 0, ys[1], 0]);
			const geometry = new SDV.GeometryData(
				new SDV.PrimitiveData({
					POSITION: new SDV.AttributeData(
						positions,
						3,
						12,
						0,
						4,
						false,
						positions.length,
					),
				}),
				SDV.PRIMITIVE_MODE.LINES,
			);
			geometry.material = new SDV.MaterialBasicLineData({
				color: "#ff0000",
			});
			const node = new SDV.TreeNode("long");
			node.addData(geometry);
			SDV.sceneTree.root.addChild(node);
			SDV.sceneTree.root.updateVersion();
			viewport.update();
			viewport.show = true;
			let looked = false;
			for (let i = 0; i < 6 && !looked; i++) {
				await perf.nextFrame();
				await viewport.camera.set(
					[0.004, 0, 0.003],
					[0.004, 1, 0.003],
					{
						duration: 0,
					},
				);
				await perf.nextFrame();
				const p = viewport.camera.position;
				looked =
					Math.abs(p[0] - 0.004) < 1e-4 &&
					Math.abs(p[1]) < 1e-4 &&
					Math.abs(p[2] - 0.003) < 1e-4;
			}
			const extent = async (url: string) => {
				const {data, width, height} = await h.decode(url);
				let minX = width;
				let maxX = -1;
				let minY = height;
				let maxY = -1;
				let count = 0;
				for (let y = 0; y < height; y++)
					for (let x = 0; x < width; x++) {
						const i = (y * width + x) * 4;
						if (data[i] > 40 && data[i + 1] < 20) {
							count++;
							minX = Math.min(minX, x);
							maxX = Math.max(maxX, x);
							minY = Math.min(minY, y);
							maxY = Math.max(maxY, y);
						}
					}
				return {minX, maxX, minY, maxY, count, width, height};
			};
			const smooth = await extent(await h.refresh([]));
			const batches = h.objects().batches.length;
			viewport.smoothLines = false;
			const gl = await extent(await h.refresh([]));
			return {looked, batches, smooth, gl};
		}, ys);
		const text = JSON.stringify(result);
		expect(result.looked, text).toBe(true);
		expect(result.batches, text).toBe(1);
		const {smooth, gl} = result;
		expect(smooth.count, text).toBeGreaterThan(100);
		// the same extent as the GL line, within a few pixels. SwiftShader
		// draws no GL line that crosses the near plane, so there only the
		// checks below apply (a wrong clip makes the line a stub at the centre).
		if (!(await isSoftwareRenderer(page))) {
			expect(gl.count, text).toBeGreaterThan(100);
			for (const key of ["minX", "maxX", "minY", "maxY"] as const)
				expect(
					Math.abs(smooth[key] - gl[key]),
					`${key} ${text}`,
				).toBeLessThanOrEqual(4);
		}
		// from the vanishing point (image centre) to the lower-left
		const cx = smooth.width / 2;
		const cy = smooth.height / 2;
		expect(smooth.maxX, text).toBeLessThanOrEqual(cx + 4);
		expect(smooth.minY, text).toBeGreaterThanOrEqual(cy - 4);
		// the end is where the line meets the near plane, inside the image
		expect(smooth.minX, text).toBeLessThan(cx - 20);
		expect(smooth.minX, text).toBeGreaterThan(5);
		expect(smooth.maxY, text).toBeGreaterThan(cy + 20);
		expect(smooth.maxY, text).toBeLessThan(smooth.height - 5);
	});

/**
 * Lines without a material of their own follow the viewport default. When the
 * default changes opacity, alpha mode and depth write, the smooth batch made
 * from them must follow: `sdLineOpaque`, `depthPrePass` and the pixels.
 */
test("SS-10875 a batch of default-material lines follows a change of the default line material", async ({
	page,
}) => {
	await start(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const h = (window as any).__ss10875;
		const viewport = perf.viewport;
		viewport.clearColor = "#000000";
		const pixel = (2 * 6 * Math.tan(Math.PI / 6)) / 720;
		const nodes = [0, 40].map((offset, i) => {
			const node = h.lineAt(
				`default${i}`,
				0,
				"#ff0000",
				1,
				{},
				pixel / 2 + offset * pixel,
			);
			// no material of its own: the batch follows the default
			node.data[0].material = undefined;
			return node;
		});
		const setDefault = (properties: Record<string, unknown>) => {
			viewport.updateDefaultLineMaterial(
				new SDV.MaterialBasicLineData({
					color: "#ff0000",
					...properties,
				}),
			);
			viewport.update();
		};
		setDefault({});
		SDV.sceneTree.root.updateVersion();
		viewport.update();
		viewport.show = true;
		const looked = await h.look([0, -6, 0]);
		const state = async (name: string) => {
			const sum = await h.redSum(await h.refresh(nodes));
			const batches = h.objects().batches;
			const smooth = batches.filter((b: any) => b.isMesh === true);
			const batch = smooth[0];
			return {
				name,
				sum,
				batches: batches.length,
				smooth: smooth.length,
				opaque: batch?.screenLineUniforms.sdLineOpaque.value,
				prePass: batch?.depthPrePass,
				transparent: batch?.material.transparent,
			};
		};
		const first = await state("opaque");
		setDefault({
			opacity: 0.5,
			alphaMode: SDV.MATERIAL_ALPHA.BLEND,
			depthWrite: false,
		});
		const blended = await state("blend");
		setDefault({});
		const second = await state("opaque again");
		return {looked, steps: [first, blended, second]};
	});
	const text = JSON.stringify(result);
	expect(result.looked, text).toBe(true);
	const [first, blended, second] = result.steps;
	for (const step of [first, blended, second]) {
		expect(step.batches, text).toBe(1);
		expect(step.smooth, text).toBe(1);
	}
	for (const step of [first, second]) {
		expect(step.opaque, text).toBe(1);
		expect(step.prePass, text).toBe(true);
		// two full lines
		expect(step.sum, text).toBeGreaterThan(1.9);
	}
	// the blended default: not opaque, no pre-pass, half the red of two lines
	expect(blended.opaque, text).toBe(0);
	expect(blended.prePass, text).toBe(false);
	expect(blended.sum, text).toBeGreaterThan(0.8);
	expect(blended.sum, text).toBeLessThan(1.2);
});
