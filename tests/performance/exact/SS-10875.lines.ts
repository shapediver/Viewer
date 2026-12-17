import {type Page} from "@playwright/test";

import {open} from "./harness";

/** Page helpers of the SS-10875 exact tests (SS-10875.perf.ts, SS-10875-b.perf.ts). */
export function install() {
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

export async function start(page: Page) {
	await open(page);
	await page.evaluate(async () => {
		await (window as any).__perf.create({shadows: false});
	});
	await page.evaluate(install);
}
