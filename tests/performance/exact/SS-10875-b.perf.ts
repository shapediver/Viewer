import {expect} from "@playwright/test";

import {
	isSoftwareRenderer,
	open,
	skipOnSoftwareRenderer,
	test,
} from "./harness";
import {start} from "./SS-10875.lines";

/**
 * SS-10875, part b (split from SS-10875.perf.ts so each CI shard stays under
 * 5 minutes): the line width on the canvas and in screenshots, moving frames,
 * dashed and depth-writing transparent lines, the depth pre-pass cases,
 * clipping, crossing lines, program compiles, hover, opacity, member
 * transformations, the near plane and default material changes.
 */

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
