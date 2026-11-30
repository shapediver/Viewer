import {expect, type Page} from "@playwright/test";
import {ASSET_HOST, open, test} from "./harness";

/**
 * SS-10645: a hover or selection highlight swaps a material and nothing else.
 *
 * A highlight on or off used to update the node again (`viewport.updateNode`,
 * a scene update of that node), recompute the bounds of every instance group
 * and effect mesh, clone a material per instanced highlight (the old one is
 * disposed when its batch empties, so its program was linked again) and
 * upload the whole instance matrix buffer.
 *
 * Hover on and off and select on and off, each at two sizes: 500 and 5,000
 * GPU instances, and 100 and 1,000 batched bays (boxes of one material).
 * Per operation (the work until the frame after it was drawn):
 * - `updateNode`: calls of `viewport.updateNode`,
 * - `boundsVisits`: instances visited by `InstancedMesh` and `BatchedMesh`
 *   bounds computations,
 * - `scans`: `Object.keys` and `Object.entries` calls on an object with
 *   more than 200 keys (the scan of the geometry cache is the case this
 *   count was made for),
 * - `links`: `linkProgram` calls,
 * - `uploadBytes`: bytes of `bufferSubData` and `bufferData`.
 * The operations are the second highlight of the same effect: the first one
 * is the warm-up, it compiles the program of the effect material.
 */

/** A glb with one box mesh and `count` nodes that place it on a grid. */
function instancesGlb(count: number): Buffer {
	const positions = new Float32Array(24);
	for (let i = 0; i < 8; i++) {
		positions[i * 3] = i & 1 ? 0.4 : -0.4;
		positions[i * 3 + 1] = i & 2 ? 0.4 : -0.4;
		positions[i * 3 + 2] = i & 4 ? 0.8 : 0;
	}
	const indices = new Uint16Array([
		0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 7, 3, 2, 6, 7,
		0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5,
	]);
	const bin = Buffer.concat([
		Buffer.from(positions.buffer),
		Buffer.from(indices.buffer),
	]);
	const columns = Math.ceil(Math.sqrt(count));
	const nodes: object[] = [{name: "instances", children: [] as number[]}];
	for (let i = 0; i < count; i++) {
		(nodes[0] as {children: number[]}).children.push(nodes.length);
		nodes.push({
			name: `i${i}`,
			mesh: 0,
			translation: [(i % columns) * 2, Math.floor(i / columns) * 2, 0],
		});
	}
	const json = {
		asset: {version: "2.0"},
		scene: 0,
		scenes: [{nodes: [0]}],
		nodes,
		meshes: [
			{primitives: [{attributes: {POSITION: 0}, indices: 1, mode: 4}]},
		],
		accessors: [
			{
				bufferView: 0,
				componentType: 5126,
				count: 8,
				type: "VEC3",
				min: [-0.4, -0.4, 0],
				max: [0.4, 0.4, 0.8],
			},
			{bufferView: 1, componentType: 5123, count: 36, type: "SCALAR"},
		],
		bufferViews: [
			{buffer: 0, byteOffset: 0, byteLength: 96},
			{buffer: 0, byteOffset: 96, byteLength: 72},
		],
		buffers: [{byteLength: bin.length}],
	};
	let text = JSON.stringify(json);
	while (text.length % 4) text += " ";
	const jsonChunk = Buffer.from(text, "utf8");
	const binChunk = Buffer.concat([
		bin,
		Buffer.alloc((4 - (bin.length % 4)) % 4),
	]);
	const header = Buffer.alloc(12);
	header.writeUInt32LE(0x46546c67, 0);
	header.writeUInt32LE(2, 4);
	header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8);
	const chunk = (type: number, data: Buffer) => {
		const head = Buffer.alloc(8);
		head.writeUInt32LE(data.length, 0);
		head.writeUInt32LE(type, 4);
		return Buffer.concat([head, data]);
	};
	return Buffer.concat([
		header,
		chunk(0x4e4f534a, jsonChunk),
		chunk(0x004e4942, binChunk),
	]);
}

type Work = {
	updateNode: number;
	boundsVisits: number;
	scans: number;
	links: number;
	uploadBytes: number;
};

type Result = {
	/** Instanced or batched meshes that carry the scene. */
	kind: string;
	hoverOn: Work;
	hoverOff: Work;
	selectOn: Work;
	selectOff: Work;
	/** The nodes of the highlight carry the effect material while on. */
	highlighted: boolean;
};

/**
 * Runs in the page, after the scene exists. Counts what the highlight does.
 * It must not reference anything outside its own body.
 */
function installCounters() {
	const perf = (window as any).__perf;
	const state = {
		updateNode: 0,
		boundsVisits: 0,
		scans: 0,
		links: 0,
		uploadBytes: 0,
	};
	(window as any).__highlightWork = {
		state,
		reset() {
			for (const key of Object.keys(state)) (state as any)[key] = 0;
		},
		read: () => ({...state}),
	};

	const viewport = perf.viewport;
	const updateNode = viewport.updateNode;
	viewport.updateNode = function (this: unknown, ...args: any[]) {
		state.updateNode++;
		return updateNode.apply(this, args);
	};

	let instanced: any;
	let batched: any;
	viewport.threeJsCoreObjects.scene.traverse((object: any) => {
		if (object.isInstancedMesh && !instanced) instanced = object;
		if (object.isBatchedMesh && !batched) batched = object;
	});
	for (const sample of [instanced, batched]) {
		if (!sample) continue;
		const proto = Object.getPrototypeOf(sample);
		for (const name of ["computeBoundingBox", "computeBoundingSphere"]) {
			if (!Object.prototype.hasOwnProperty.call(proto, name)) continue;
			const original = proto[name];
			proto[name] = function (this: any, ...args: any[]) {
				state.boundsVisits += this._instanceInfo
					? this._instanceInfo.length
					: (this.count ?? 0);
				return original.apply(this, args);
			};
		}
	}

	for (const name of ["keys", "entries"] as const) {
		const original = Object[name];
		(Object as any)[name] = function (this: unknown, value: any) {
			if (
				value &&
				typeof value === "object" &&
				!Array.isArray(value) &&
				(original.call(Object, value) as unknown[]).length > 200
			)
				state.scans++;
			return original.call(Object, value);
		};
	}

	const gl = WebGL2RenderingContext.prototype;
	const linkProgram = gl.linkProgram;
	gl.linkProgram = function (this: unknown, ...args: [WebGLProgram]) {
		state.links++;
		return linkProgram.apply(this, args);
	};
	const bufferSubData = gl.bufferSubData as any;
	(gl as any).bufferSubData = function (this: unknown, ...args: any[]) {
		const data = args[2];
		if (data && data.byteLength !== undefined) {
			const bytes = data.BYTES_PER_ELEMENT ?? 1;
			const length =
				args[4] !== undefined
					? args[4]
					: (data.byteLength ?? 0) / bytes - (args[3] ?? 0);
			state.uploadBytes += length * bytes;
		}
		return bufferSubData.apply(this, args);
	};
	const bufferData = gl.bufferData as any;
	(gl as any).bufferData = function (this: unknown, ...args: any[]) {
		const data = args[1];
		state.uploadBytes +=
			typeof data === "number" ? data : (data?.byteLength ?? 0);
		return bufferData.apply(this, args);
	};
}

/** Runs the four operations on `nodes[0]`, second time. Runs in the page. */
async function runOperations(
	kind: string,
	pointOf: (node: any) => number[],
	nodes: any[],
): Promise<Result> {
	const perf = (window as any).__perf;
	const SDV = (window as any).SDV;
	const work = (window as any).__highlightWork;
	const {InteractionEngine, HoverManager, SelectManager} = (window as any)
		.SDVInteractions;
	const engine = new InteractionEngine(perf.viewport);
	const effect = new SDV.MaterialStandardData({color: "#dddddd"});
	const hover = new HoverManager();
	hover.effectMaterial = effect;
	const select = new SelectManager();
	select.effectMaterial = effect;
	engine.addInteractionManager(hover);
	engine.addInteractionManager(select);

	const target = nodes[Math.floor(nodes.length / 2)];
	const other = nodes[1];
	const screen = (node: any) =>
		perf.viewport.convert3Dto2D(pointOf(node)).client;
	const move = (p: number[]) =>
		engine.onPointerMove(
			new PointerEvent("pointermove", {
				clientX: p[0],
				clientY: p[1],
				pointerId: 1,
				buttons: 0,
			}),
		);
	const intersection = (node: any) => ({
		node,
		point: pointOf(node),
		distance: 1,
		normal: [0, 0, 1],
	});
	const targetPoint = screen(target);
	const otherPoint = screen(other);

	const measure = async (operation: () => void): Promise<Work> => {
		work.reset();
		operation();
		await perf.nextFrame();
		return work.read();
	};

	const hasEffect = () => {
		let count = 0;
		perf.viewport.threeJsCoreObjects.scene.traverse((object: any) => {
			if (!object.isMesh || !object.visible) return;
			const materials = Array.isArray(object.material)
				? object.material
				: [object.material];
			if (materials.some((m: any) => m?.userData?.SDid === effect.id))
				count++;
		});
		return count > 0;
	};

	// The first highlight compiles the program of the effect material.
	move(targetPoint);
	await perf.nextFrame();
	move([1, 1]);
	await perf.nextFrame();
	select.select(intersection(target));
	await perf.nextFrame();
	select.deselect();
	await perf.nextFrame();

	// The second highlight with the same effect, on another node.
	const hoverOn = await measure(() => move(otherPoint));
	const highlighted = hasEffect();
	const hoverOff = await measure(() => move([1, 1]));
	const selectOn = await measure(() => select.select(intersection(other)));
	const selectOff = await measure(() => select.deselect());
	return {kind, hoverOn, hoverOff, selectOn, selectOff, highlighted};
}

async function measureInstances(page: Page, count: number): Promise<Result> {
	const name = `ss10645-${count}.glb`;
	const glb = instancesGlb(count);
	await page.route(`${ASSET_HOST}/${name}`, (route) =>
		route.fulfill({
			status: 200,
			contentType: "model/gltf-binary",
			body: glb,
		}),
	);
	await open(page);
	return page.evaluate(
		async ({href, installSource, runSource}) => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			const {InteractionData} = (window as any).SDVInteractions;
			await perf.create({shadows: false});
			const root = await SDV.DataEngine.instance.loadContent({
				format: "glb",
				href,
			});
			const nodes: any[] = [];
			root.traverse((node: any) => {
				if (/^i\d+$/.test(node.name)) {
					nodes.push(node);
					node.addData(
						new InteractionData({hover: true, select: true}),
					);
				}
			});
			SDV.sceneTree.addNode(root);
			SDV.sceneTree.root.updateVersion();
			perf.viewport.update();
			perf.viewport.show = true;
			await perf.viewport.camera.zoomTo(undefined, {duration: 0});
			await perf.nextFrame();
			const meshes = new Set<any>();
			for (const node of nodes)
				for (const data of node.data) {
					const converted = data.convertedObject?.[perf.viewport.id];
					if (converted?.isInstancedMesh) meshes.add(converted);
				}
			if (meshes.size === 0) throw new Error("No instanced mesh");
			const install = new Function(`return (${installSource})`)();
			install();
			const run = new Function(`return (${runSource})`)();
			const viewportId = perf.viewport.id;
			const point = (node: any) => {
				const object = node.convertedObject[viewportId];
				object.updateWorldMatrix(true, false);
				const e = object.matrixWorld.elements;
				return [0, 1, 2].map((r) => e[12 + r] + 0.4 * e[8 + r]);
			};
			return run("instances", point, nodes);
		},
		{
			href: `${ASSET_HOST}/${name}`,
			installSource: installCounters.toString(),
			runSource: runOperations.toString(),
		},
	);
}

async function measureBatched(page: Page, count: number): Promise<Result> {
	await open(page);
	return page.evaluate(
		async ({count, installSource, runSource}) => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			const {InteractionData} = (window as any).SDVInteractions;
			await perf.create({shadows: false});
			const material = new SDV.MaterialStandardData({
				color: "#66cc88",
				roughness: 0.5,
				side: SDV.MATERIAL_SIDE.FRONT,
			});
			const columns = Math.ceil(Math.sqrt(count));
			const nodes: any[] = [];
			for (let i = 0; i < count; i++) {
				const x = (i % columns) * 2;
				const y = Math.floor(i / columns) * 2;
				// A different size each: distinct geometries, one material.
				const size = 0.5 + (i % 7) * 0.05;
				const geometry = perf.boxGeometry(
					[x, y, 0],
					[x + size, y + size, size],
				);
				geometry.material = material;
				const node = new SDV.TreeNode(`bay${i}`);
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
			let batches = 0;
			perf.viewport.threeJsCoreObjects.scene.traverse((o: any) => {
				if (o.isBatchedMesh) batches++;
			});
			if (batches === 0) throw new Error("No batch");
			const install = new Function(`return (${installSource})`)();
			install();
			const run = new Function(`return (${runSource})`)();
			const point = (node: any) => {
				const bounds = node.boundingBox;
				return [
					(bounds.min[0] + bounds.max[0]) / 2,
					(bounds.min[1] + bounds.max[1]) / 2,
					(bounds.min[2] + bounds.max[2]) / 2,
				];
			};
			return run("batched", point, nodes);
		},
		{
			count,
			installSource: installCounters.toString(),
			runSource: runOperations.toString(),
		},
	);
}

/** At most 20% more work on ten times the objects, plus one visit. */
function bounded(large: number, small: number) {
	return large <= Math.max(small * 1.2, small + 1);
}

const OPERATIONS = ["hoverOn", "hoverOff", "selectOn", "selectOff"] as const;

function check(small: Result, large: Result) {
	const text = JSON.stringify({small, large});
	for (const result of [small, large]) {
		expect(result.highlighted, text).toBe(true);
		for (const operation of OPERATIONS) {
			const work = result[operation];
			expect(work.updateNode, `${operation} updateNode ${text}`).toBe(0);
			expect(work.scans, `${operation} scans ${text}`).toBe(0);
			expect(work.links, `${operation} links ${text}`).toBe(0);
		}
	}
	for (const operation of OPERATIONS) {
		expect(
			bounded(
				large[operation].boundsVisits,
				small[operation].boundsVisits,
			),
			`${operation} boundsVisits ${text}`,
		).toBe(true);
		expect(
			bounded(large[operation].uploadBytes, small[operation].uploadBytes),
			`${operation} uploadBytes ${text}`,
		).toBe(true);
	}
}

test("SS-10645 a highlight on GPU instances swaps a material and nothing else", async ({
	page,
}) => {
	const small = await measureInstances(page, 500);
	const large = await measureInstances(page, 5000);
	check(small, large);
	// The upload of a highlight: the matrix (16 floats) and the color (3
	// floats) of at most two slots.
	for (const operation of OPERATIONS)
		expect(
			large[operation].uploadBytes,
			`${operation} ${JSON.stringify(large)}`,
		).toBeLessThanOrEqual(2 * (16 + 3) * 4);
});

test("SS-10645 a highlight on batched bays swaps a material and nothing else", async ({
	page,
}) => {
	const small = await measureBatched(page, 100);
	const large = await measureBatched(page, 1000);
	check(small, large);
});
