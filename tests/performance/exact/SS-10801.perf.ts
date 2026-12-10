import {expect, test, type CDPSession, type Page} from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import {installCountHarness} from "../bench/count/context";
import {openViewer} from "../fixtures/probe";
import {packageOf, sourceOwners} from "../fixtures/sourceMapOwners";
import {syntheticGlb} from "../syntheticGlb";

/**
 * SS-10801: switching the attribute visualization on or off
 * (`viewport.type = ATTRIBUTES` / `STANDARD`) updated every node of the scene
 * (a `SceneTreeManager.updateNode` pass per node, 2N for N attributed nodes
 * with the engine's own pass, every geometry reloaded). When only the type
 * changed and the tree did not, the converted meshes (static batch members and
 * plain meshes) now only get the material of the new type, inside the batch
 * manager's `refreshMaterials`. GPU-instanced meshes keep the full pass.
 *
 * The scene: N boxes, one distinct geometry each and one material (one static
 * batch), every node with an sdTF item. Counted with V8 precise coverage (calls
 * per function, from the bundle's source map), timers and frames held: a window
 * is the work of one switch, including the engine's `updateAttributes` and the
 * viewport's `update()`. Counted per window: all JS calls, `updateNode`,
 * `updateData` and `swapRendererTypeMaterials` of the `SceneTreeManager`,
 * `updateGeometryMaterial`, three.js `updateWorldMatrix`, and gl-matrix
 * `mat4.multiply`. The control window (a version bump and a full
 * `updateNodes`) must count `updateNode`, `updateData`, `updateWorldMatrix` and
 * `mat4.multiply`, so those zeros are known to be zeros. A switch window must
 * count one swap and one material update per node, so the work cannot move
 * into a timer unnoticed.
 *
 * What is drawn after each switch must equal a full re-conversion (the same
 * switch after a root version bump, which takes the full pass).
 */

/** The served bundle. `SS10801_BUNDLE` names another build's `bundle.js`. */
const BUNDLE =
	process.env.SS10801_BUNDLE ??
	path.join(__dirname, "../../../examples/test-cdn/dist/bundle.js");
const ASSET_HOST = "https://ss10801.viewertests.invalid";
const owners = sourceOwners(BUNDLE);
const bundle = fs.readFileSync(BUNDLE, "utf8");
const N = 200;

/** gl-matrix's `mat4.multiply` in the minified bundle. */
const MAT4_MULTIPLY =
	/=\w\[15\],\w=\w\[0\],\w=\w\[1\],\w=\w\[2\],\w=\w\[3\];return \w\[0\]=\w\*\w\+/;

interface Counts {
	calls: number;
	updateNode: number;
	updateData: number;
	swapRendererTypeMaterials: number;
	updateGeometryMaterial: number;
	updateWorldMatrix: number;
	mat4Multiply: number;
}

function countsOf(
	result: {
		url: string;
		functions: {
			functionName: string;
			ranges: {startOffset: number; count: number}[];
		}[];
	}[],
	origin: string,
): Counts {
	const counts: Counts = {
		calls: 0,
		updateNode: 0,
		updateData: 0,
		swapRendererTypeMaterials: 0,
		updateGeometryMaterial: 0,
		updateWorldMatrix: 0,
		mat4Multiply: 0,
	};
	for (const script of result) {
		if (!script.url.startsWith(origin) || !script.url.endsWith("bundle.js"))
			continue;
		for (const fn of script.functions) {
			const first = fn.ranges[0];
			if (!first || first.count === 0) continue;
			const source = owners
				.sourceOf(first.startOffset)
				.replace(/\\/g, "/");
			const pkg = packageOf(source);
			counts.calls += first.count;
			if (/SceneTreeManager\.[jt]s$/.test(source)) {
				// One `visitNode` per node of a pass (SS-10804 moved the
				// recursion out of `updateNode`, which only drains it).
				if (fn.functionName === "visitNode")
					counts.updateNode += first.count;
				if (fn.functionName === "updateData")
					counts.updateData += first.count;
				if (fn.functionName === "swapRendererTypeMaterials")
					counts.swapRendererTypeMaterials += first.count;
			}
			if (
				/GeometryLoader\.[jt]s$/.test(source) &&
				fn.functionName === "updateGeometryMaterial"
			)
				counts.updateGeometryMaterial += first.count;
			if (fn.functionName === "updateWorldMatrix" && pkg === "nm:three")
				counts.updateWorldMatrix += first.count;
			if (
				pkg === "nm:gl-matrix" &&
				/mat4\.js$/.test(source) &&
				MAT4_MULTIPLY.test(
					bundle.slice(first.startOffset, first.startOffset + 400),
				)
			)
				counts.mat4Multiply += first.count;
		}
	}
	return counts;
}

/** Runs in the page. Adds `window.__s`. */
function installTools() {
	const probe = (window as any).__probe;
	const SDV = (window as any).SDV;
	const SDVAV = (window as any).SDVAttributeVisualization;
	const s: any = {nodes: [] as any[]};
	(window as any).__s = s;

	function boxGeometry(min: number[], max: number[]) {
		const positions = new Float32Array(24);
		for (let i = 0; i < 8; i++) {
			positions[i * 3] = i & 1 ? max[0] : min[0];
			positions[i * 3 + 1] = i & 2 ? max[1] : min[1];
			positions[i * 3 + 2] = i & 4 ? max[2] : min[2];
		}
		const indices = new Uint16Array([
			0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 7, 3, 2, 6,
			7, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5,
		]);
		return new SDV.GeometryData(
			new SDV.PrimitiveData(
				{
					POSITION: new SDV.AttributeData(
						positions,
						3,
						12,
						0,
						4,
						false,
						positions.length,
					),
				},
				new SDV.AttributeData(
					indices,
					1,
					2,
					0,
					2,
					false,
					indices.length,
				),
			),
			SDV.PRIMITIVE_MODE.TRIANGLES,
		);
	}

	/** Every mesh node gets an sdTF item, the root the overview. */
	function addAttributes(root: any, nodes: any[]) {
		nodes.forEach((node, index) =>
			node.addData(
				new SDV.SDTFItemData("string", `item${index}`, {
					zone: {typeHint: "string", value: `zone${index % 4}`},
					load: {typeHint: "double", value: index * 1.25},
				}),
			),
		);
		root.addData(
			new SDV.SDTFOverviewData({
				zone: [
					{
						typeHint: "string",
						count: nodes.length,
						values: Array.from({length: 4}, (_, i) => `zone${i}`),
						countForValue: Array.from({length: 4}, (_, i) =>
							Math.floor((nodes.length + 3 - i) / 4),
						),
					},
				],
				load: [
					{
						typeHint: "double",
						count: nodes.length,
						min: 0,
						max: (nodes.length + 5) * 1.25,
					},
				],
			}),
		);
		s.nodes = nodes;
		root.updateVersion();
		probe.viewport.update();
	}

	/** N boxes with one material: one static batch. */
	s.addBoxes = (count: number, given?: any, second?: any) => {
		const first = given ?? new SDV.MaterialStandardData({color: "#66cc88"});
		const columns = Math.ceil(Math.sqrt(count));
		const nodes: any[] = [];
		for (let i = 0; i < count; i++) {
			const x = (i % columns) * 2;
			const y = Math.floor(i / columns) * 2;
			const geometry = boxGeometry(
				[x - 0.6, y - 0.6, 0],
				[x + 0.6, y + 0.6, 0.8],
			);
			geometry.material = second && i % 2 === 1 ? second : first;
			const node = new SDV.TreeNode(`b${i}`);
			node.addData(geometry);
			SDV.sceneTree.root.addChild(node);
			nodes.push(node);
		}
		addAttributes(SDV.sceneTree.root, nodes);
	};

	/** The material of the "textured" and "depth" scenes. */
	s.material = async (scene: string) => {
		if (scene === "depth")
			return new SDV.MaterialStandardData({
				color: "#66cc88",
				depthWrite: false,
				depthTest: false,
			});
		const canvas = document.createElement("canvas");
		canvas.width = 32;
		canvas.height = 16;
		const context = canvas.getContext("2d")!;
		for (let i = 0; i < 32; i += 8) {
			context.fillStyle = `rgb(${i * 8}, ${255 - i * 8}, 128)`;
			context.fillRect(i, 0, 8, 16);
		}
		const blob: Blob = await new Promise((resolve) =>
			canvas.toBlob((b) => resolve(b!)),
		);
		const element = new Image();
		const loaded = new Promise((resolve) => (element.onload = resolve));
		element.src = URL.createObjectURL(blob);
		await loaded;
		return new SDV.MaterialStandardData({
			color: "#66cc88",
			map: new SDV.MapData(element),
		});
	};

	/**
	 * Every node of zone 0 pulses (it leaves the batch): the cached attribute
	 * material of that zone is then shown by no mesh but the pulse clones.
	 */
	s.startPulse = async () => {
		s.pulsing = true;
		s.nodes.forEach((node: any, index: number) => {
			if (index % 4 !== 0) return;
			const geometry = node.data.find(
				(data: any) => data instanceof SDV.GeometryData,
			);
			geometry.effectPulses.push({
				effect: {type: "pulse", color: "#ff0078"},
				token: "pulse",
			});
			node.updateVersion();
		});
		probe.viewport.update();
		await s.settle(3);
	};

	/** The pulsed mesh: its colour over some frames, and its material type. */
	s.pulseState = async () => {
		const colours = new Set<string>();
		// the harness holds timers and frames: let them run while sampling
		(window as any).__count.release();
		for (let i = 0; i < 6; i++) {
			await new Promise((resolve) => requestAnimationFrame(resolve));
			await new Promise((resolve) => setTimeout(resolve, 150));
			colours.add(meshOf(s.nodes[0]).material.color.getHexString());
		}
		(window as any).__count.hold();
		const mesh = meshOf(s.nodes[0]);
		return {
			type: mesh.material.type,
			batched: Boolean(mesh.userData.batchedMesh),
			colours: colours.size,
			depth: `${mesh.material.depthWrite}/${mesh.material.depthTest}`,
		};
	};

	/** GPU textures that are alive. */
	s.textures = () => probe.renderer.info.memory.textures;

	/** The nodes of a loaded glb that hold a geometry (GPU-instanced). */
	s.addGlb = async (href: string) => {
		const root = await SDV.DataEngine.instance.loadContent({
			format: "glb",
			href,
		});
		SDV.sceneTree.addNode(root);
		SDV.sceneTree.root.updateVersion();
		probe.viewport.update();
		const nodes: any[] = [];
		root.traverse((node: any) => {
			if (node.data.some((data: any) => data instanceof SDV.GeometryData))
				nodes.push(node);
		});
		addAttributes(root, nodes);
	};

	/**
	 * One GeometryData (the first box's) on `count` more nodes, each with its
	 * own sdTF item (4 zones). GPU instancing is off, so every node keeps its
	 * own clone of the mesh.
	 */
	s.addShared = (count: number) => {
		const root = SDV.sceneTree.root;
		const geometry = s.nodes[0].data.find(
			(data: any) => data instanceof SDV.GeometryData,
		);
		const shared: any[] = [];
		for (let i = 0; i < count; i++) {
			const node = new SDV.TreeNode(`shared${i}`);
			node.addData(geometry);
			node.addData(
				new SDV.SDTFItemData("string", `shared${i}`, {
					zone: {typeHint: "string", value: `zone${i % 4}`},
					load: {
						typeHint: "double",
						value: (s.nodes.length + i) * 1.25,
					},
				}),
			);
			root.addChild(node);
			shared.push(node);
		}
		s.nodes = [...s.nodes, ...shared];
		root.updateVersion();
		probe.viewport.update();
	};

	const firstMesh = (object: any) => {
		let mesh: any;
		object?.traverse((child: any) => {
			if (!mesh && (child.isMesh || child.isLine)) mesh = child;
		});
		return mesh;
	};

	/** The node's own object first: a shared geometry has a clone per node. */
	const meshOf = (node: any) => {
		const item = node.data.find(
			(data: any) =>
				data.convertedObject?.[probe.viewport.id] !== undefined,
		);
		const own = node.convertedObject?.[probe.viewport.id]?.children.find(
			(child: any) => child.userData.SDid === item.id,
		);
		return firstMesh(own) ?? item.convertedObject[probe.viewport.id];
	};

	/** What is drawn: the colour of every node's member or instance, and more. */
	s.drawn = async () => {
		probe.passes.length = 0;
		probe.viewport.render();
		await s.settle(3);
		// A pending parallel shader compile skips frames: wait for a main pass
		// that drew something.
		const drawnPass = () =>
			probe.passes.filter((pass: any) => pass.main && pass.calls > 0);
		for (let tries = 0; drawnPass().length === 0 && tries < 100; tries++) {
			probe.viewport.render();
			await s.settle(2);
		}
		const batches = new Set<any>();
		const instanced = new Set<any>();
		const materialTypes = new Set<string>();
		const maps = new Set<string>();
		const depth = new Set<string>();
		const note = (material: any) => {
			const map = material.map;
			maps.add(map ? `${map.image?.width}x${map.image?.height}` : "none");
			depth.add(`${material.depthWrite}/${material.depthTest}`);
		};
		const colours = s.nodes.map((node: any, index: number) => {
			const mesh = meshOf(node);
			// the pulsing mesh shows a clone of its own
			if (!(index % 4 === 0 && s.pulsing))
				note(mesh.userData.batchedMesh?.material ?? mesh.material);
			if (mesh.isInstancedMesh) {
				instanced.add(mesh);
				materialTypes.add(mesh.material.type);
				const slot = mesh.userData.instanceNodes.indexOf(node);
				return mesh.instanceColor && slot >= 0
					? `i${Array.from(
							mesh.instanceColor.array.slice(
								slot * 3,
								slot * 3 + 3,
							),
						)
							.map((v: number) => v.toFixed(3))
							.join(",")}`
					: `m${mesh.material.color?.getHexString?.()}`;
			}
			const batch = mesh.userData.batchedMesh;
			if (batch && mesh.userData.batchId !== undefined) {
				batches.add(batch);
				materialTypes.add(batch.material.type);
				const color = batch.material.color.clone();
				batch.getColorAt(mesh.userData.batchId, color);
				return `b${color.getHexString()}`;
			}
			materialTypes.add(mesh.material.type);
			return `m${mesh.material.color?.getHexString?.()}`;
		});
		const main = drawnPass();
		return {
			colours,
			batches: batches.size,
			instanced: instanced.size,
			materialTypes: [...materialTypes].sort(),
			maps: [...maps].sort(),
			depth: [...depth].sort(),
			calls: main.length ? main[main.length - 1].calls : null,
		};
	};

	s.settle = async (frames = 3) => {
		(window as any).__count.release();
		for (let i = 0; i < frames; i++)
			await new Promise((resolve) => requestAnimationFrame(resolve));
		await new Promise((resolve) => setTimeout(resolve, 50));
		(window as any).__count.hold();
	};

	const attributes = [
		{
			key: "zone",
			type: SDV.SDTF_TYPEHINT.STRING,
			visualization: SDVAV.ATTRIBUTE_VISUALIZATION.GREEN_WHITE_RED,
		},
	];

	/** One engine call for another attribute, while the type stays. */
	s.show = async (key: string) => {
		s.engine.updateAttributes([
			{
				key,
				type:
					key === "load"
						? SDV.SDTF_TYPEHINT.DOUBLE
						: SDV.SDTF_TYPEHINT.STRING,
				visualization: SDVAV.ATTRIBUTE_VISUALIZATION.GREEN_WHITE_RED,
			},
		]);
		await Promise.resolve();
		await Promise.resolve();
	};

	/** "on": the engine, its settings and the type, as an app does. */
	s.on = async (fresh: boolean) => {
		probe.viewport.type = SDV.RENDERER_TYPE.ATTRIBUTES;
		if (fresh)
			s.engine = new SDVAV.AttributeVisualizationEngine(probe.viewport);
		s.engine.updateAttributes(attributes);
		await Promise.resolve();
		await Promise.resolve();
		probe.viewport.update();
	};

	/**
	 * Scene materials that were not alive at `s.baseline()`: each gets a
	 * dispose listener (the material cache disposes what it drops).
	 */
	const watched = new Map<any, {disposed: boolean}>();
	let baseline = new Set<any>();
	const sceneMaterials = () => {
		const materials = new Set<any>();
		probe.scene.traverse((object: any) => {
			if (!object.material) return;
			for (const m of Array.isArray(object.material)
				? object.material
				: [object.material])
				if (m) materials.add(m);
		});
		return materials;
	};
	s.baseline = () => {
		baseline = sceneMaterials();
	};
	s.watch = () => {
		for (const m of sceneMaterials()) {
			if (baseline.has(m) || watched.has(m)) continue;
			const state = {disposed: false};
			watched.set(m, state);
			m.addEventListener("dispose", () => (state.disposed = true));
		}
	};
	/** Watched materials no object uses that were not disposed. */
	s.leaked = () => {
		const inScene = sceneMaterials();
		let leaked = 0;
		for (const [m, state] of watched)
			if (!state.disposed && !inScene.has(m)) leaked++;
		return {leaked, watched: watched.size};
	};

	/** A dispose listener on node 0's material: is it disposed? */
	const tracked = {disposed: false};
	s.trackMaterialOf = () => {
		tracked.disposed = false;
		const mesh = meshOf(s.nodes[0]);
		mesh.material.addEventListener(
			"dispose",
			() => (tracked.disposed = true),
		);
	};
	s.trackedDisposed = () => tracked.disposed;

	s.off = () => {
		probe.viewport.type = SDV.RENDERER_TYPE.STANDARD;
		probe.viewport.update();
	};

	/** A full conversion of the same switch: a root version bump first. */
	s.full = async (toAttributes: boolean) => {
		SDV.sceneTree.root.updateVersion();
		if (toAttributes) await s.on(false);
		else s.off();
		await s.settle(3);
	};

	/**
	 * What the reconvert of SS-10792 does: in the standard type the engine
	 * gets no attributes, then the settings again, then the type goes back to
	 * ATTRIBUTES. `full` bumps the root version before each switch.
	 */
	s.reconvertLike = async (full: boolean, key = "zone") => {
		const own = key === "zone" ? attributes : null;
		const bump = () => {
			if (full) SDV.sceneTree.root.updateVersion();
		};
		bump();
		probe.viewport.type = SDV.RENDERER_TYPE.STANDARD;
		s.engine.updateAttributes([]);
		await Promise.resolve();
		await Promise.resolve();
		if (own) {
			s.engine.updateAttributes(own);
			await Promise.resolve();
			await Promise.resolve();
		} else await s.show(key);
		probe.viewport.update();
		await s.settle(2);
		bump();
		probe.viewport.type = SDV.RENDERER_TYPE.ATTRIBUTES;
		probe.viewport.update();
		await s.settle(3);
	};

	/** The nodes of the scene tree, the root included. */
	s.treeSize = () => {
		let count = 0;
		const stack = [SDV.sceneTree.root];
		while (stack.length > 0) {
			const node = stack.pop();
			count++;
			stack.push(...node.children);
		}
		return count;
	};

	s.control = () => {
		SDV.sceneTree.root.updateVersion();
		probe.viewport.updateNodes([SDV.sceneTree.root]);
	};
}

async function measure(
	page: Page,
	cdp: CDPSession,
	origin: string,
	run: (arg: any) => Promise<void> | void,
	arg?: any,
): Promise<Counts> {
	await cdp.send("Profiler.takePreciseCoverage");
	await page.evaluate(run, arg);
	return countsOf(
		(await cdp.send("Profiler.takePreciseCoverage")).result,
		origin,
	);
}

/**
 * The settle after a switch (held timers and frames released, the render
 * loop's next update), measured: a cheap swap must not be followed by a full
 * pass on the next frame.
 */
const measureSettle = (page: Page, cdp: CDPSession, origin: string) =>
	measure(page, cdp, origin, () => (window as any).__s.settle(3));

/**
 * No node is updated while a switch settles. three.js still updates a few
 * world matrices of its own per frame (camera, scene): far fewer than one per
 * node, which a full pass would count.
 */
function expectQuiet(name: string, counts: Counts, context: string) {
	expect(counts.updateNode, `${name} settle: ${context}`).toBe(0);
	expect(counts.updateData, `${name} settle: ${context}`).toBe(0);
	expect(counts.mat4Multiply, `${name} settle: ${context}`).toBe(0);
	expect(counts.updateWorldMatrix, `${name} settle: ${context}`).toBeLessThan(
		N / 4,
	);
}

type Drawn = {
	colours: string[];
	batches: number;
	instanced: number;
	materialTypes: string[];
	maps: string[];
	depth: string[];
	calls: number | null;
};

const settleAndDraw = async (page: Page): Promise<Drawn> => {
	const drawn: Drawn = await page.evaluate(async () =>
		(window as any).__s.drawn(),
	);
	// a frame that drew nothing would make two equal states pass vacuously
	expect(drawn.calls, JSON.stringify(drawn.colours.length)).toBeGreaterThan(
		0,
	);
	return drawn;
};

async function open(
	page: Page,
	scene: "boxes" | "glb" | "shared" | "textured" | "depth",
) {
	const body = syntheticGlb({
		meshes: 2,
		instancesPerMesh: 10,
		gridSize: 4,
		jitter: true,
	});
	await page.route(`${ASSET_HOST}/**`, (route) =>
		route.fulfill({status: 200, contentType: "model/gltf-binary", body}),
	);
	await page.addInitScript(installCountHarness);
	await openViewer(page, "/index.html");
	const origin = new URL(page.url()).origin;
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Profiler.enable");
	await cdp.send("Profiler.startPreciseCoverage", {
		callCount: true,
		detailed: true,
	});
	await page.evaluate(async () => {
		await (window as any).__probe.createViewport({
			id: "count",
			shadows: false,
			ssao: false,
		});
	});
	await page.evaluate(installTools);
	const nodes = await page.evaluate(
		async ({scene, count, href}) => {
			const s = (window as any).__s;
			const probe = (window as any).__probe;
			if (scene === "glb") await s.addGlb(href);
			else {
				if (scene === "shared")
					probe.viewport.gpuInstancing.enabled = false;
				s.addBoxes(
					count,
					scene === "textured" || scene === "depth"
						? await s.material(scene)
						: undefined,
					// a colour variant that writes depth
					scene === "depth"
						? new (window as any).SDV.MaterialStandardData({
								color: "#cc6688",
							})
						: undefined,
				);
				if (scene === "shared") s.addShared(6);
			}
			probe.viewport.show = true;
			(window as any).__count.hold();
			await s.settle(3);
			return s.nodes.length;
		},
		{scene, count: N, href: `${ASSET_HOST}/model.glb`},
	);
	return {origin, cdp, nodes};
}

test("SS-10801 renderer type switch on static batches", async ({page}) => {
	test.setTimeout(300_000);
	const {origin, cdp, nodes} = await open(page, "boxes");
	expect(nodes).toBe(N);

	const start = await settleAndDraw(page);
	const on = await measure(
		page,
		cdp,
		origin,
		(a) => (window as any).__s.on(a),
		true,
	);
	const settleOn = await measureSettle(page, cdp, origin);
	const drawnOn = await settleAndDraw(page);
	const off = await measure(page, cdp, origin, () =>
		(window as any).__s.off(),
	);
	const settleOff = await measureSettle(page, cdp, origin);
	const drawnOff = await settleAndDraw(page);
	const onAgain = await measure(
		page,
		cdp,
		origin,
		(a) => (window as any).__s.on(a),
		false,
	);
	const settleOnAgain = await measureSettle(page, cdp, origin);
	const drawnOnAgain = await settleAndDraw(page);
	const control = await measure(page, cdp, origin, () =>
		(window as any).__s.control(),
	);
	await page.evaluate(() => (window as any).__s.settle(3));

	// The same two switches through the full pass (a root version bump).
	await page.evaluate(() => (window as any).__s.full(false));
	const fullOff = await settleAndDraw(page);
	await page.evaluate(() => (window as any).__s.full(true));
	const fullOn = await settleAndDraw(page);

	const context = JSON.stringify({
		on,
		off,
		onAgain,
		settleOn,
		settleOff,
		settleOnAgain,
		control,
		start: {...start, colours: new Set(start.colours).size},
		drawnOn: {...drawnOn, colours: new Set(drawnOn.colours).size},
		drawnOff: {...drawnOff, colours: new Set(drawnOff.colours).size},
	});
	console.log(context);

	// The counters count: the control window updates every node and moves
	// world matrices.
	expect(control.updateNode, context).toBeGreaterThan(0);
	expect(control.updateWorldMatrix, context).toBeGreaterThan(0);
	expect(control.updateData, context).toBeGreaterThan(0);
	expect(control.mat4Multiply, context).toBeGreaterThan(0);

	// The spec: at most N node updates per switch (it was 2N). The batch
	// members only swap their materials, so no node is updated at all and no
	// geometry is loaded again. No node moved: no world matrix.
	for (const [name, counts] of Object.entries({on, off, onAgain})) {
		expect(counts.updateNode, `${name}: ${context}`).toBeLessThanOrEqual(N);
		expect(counts.updateNode, `${name}: ${context}`).toBe(0);
		expect(counts.updateData, `${name}: ${context}`).toBe(0);
		expect(counts.updateWorldMatrix, `${name}: ${context}`).toBe(0);
		expect(counts.mat4Multiply, `${name}: ${context}`).toBe(0);
		// the work happened: one swap, one material update per node (a swap
		// moved into a timer would count zero here)
		expect(counts.swapRendererTypeMaterials, `${name}: ${context}`).toBe(1);
		expect(
			counts.updateGeometryMaterial,
			`${name}: ${context}`,
		).toBeGreaterThanOrEqual(N);
	}

	expectQuiet("on", settleOn, context);
	expectQuiet("off", settleOff, context);
	expectQuiet("onAgain", settleOnAgain, context);

	// Before: the standard material, one batch, every member the one colour.
	expect(start.batches, context).toBe(1);
	expect(new Set(start.colours).size, context).toBe(1);
	// On: every member shows its zone colour (4 zones, one colour each), with
	// the attribute material, not the standard one.
	expect(new Set(drawnOn.colours).size, context).toBe(4);
	expect(drawnOn.materialTypes, context).not.toEqual(start.materialTypes);
	// Off: everything as before the switch.
	expect(drawnOff, context).toEqual(start);
	// On again: as the first time on.
	expect(drawnOnAgain, context).toEqual(drawnOn);
	// The cheap switches draw what the full pass draws.
	expect(drawnOff, context).toEqual(fullOff);
	expect(drawnOn, context).toEqual(fullOn);
});

test("SS-10801 attribute materials leave the material cache", async ({
	page,
}) => {
	test.setTimeout(300_000);
	const {nodes} = await open(page, "boxes");
	expect(nodes).toBe(N);
	await page.evaluate(() => (window as any).__s.baseline());
	// Every "on" makes new attribute materials (the callback runs again):
	// leaving the visualization must drop them again.
	const leaks: {leaked: number; watched: number}[] = [];
	for (let cycle = 0; cycle < 3; cycle++) {
		await page.evaluate(async (fresh) => {
			const s = (window as any).__s;
			await s.on(fresh);
			await s.settle(3);
			s.watch();
		}, cycle === 0);
		await page.evaluate(async () => {
			const s = (window as any).__s;
			s.off();
			await s.settle(3);
		});
		leaks.push(await page.evaluate(() => (window as any).__s.leaked()));
	}
	const context = JSON.stringify(leaks);
	// something was watched, and all of it is gone after each switch off
	expect(leaks[2].watched, context).toBeGreaterThan(0);
	for (const {leaked} of leaks) expect(leaked, context).toBe(0);
});

test("SS-10801 renderer type switch on GPU-instanced meshes", async ({
	page,
}) => {
	test.setTimeout(300_000);
	const {origin, cdp, nodes} = await open(page, "glb");
	expect(nodes).toBe(20);
	// The instanced meshes take the full pass by design, but a node is updated
	// once (the early return in `updateAttributeVisualization`): one update per
	// node of the tree.
	const start = await settleAndDraw(page);
	expect(start.instanced).toBeGreaterThan(0);
	const treeSize: number = await page.evaluate(() =>
		(window as any).__s.treeSize(),
	);
	const on = await measure(
		page,
		cdp,
		origin,
		(a) => (window as any).__s.on(a),
		true,
	);
	await page.evaluate(() => (window as any).__s.settle(3));
	const drawnOn = await settleAndDraw(page);
	const off = await measure(page, cdp, origin, () =>
		(window as any).__s.off(),
	);
	await page.evaluate(() => (window as any).__s.settle(3));
	const drawnOff = await settleAndDraw(page);
	const context = JSON.stringify({
		treeSize,
		on,
		off,
		start,
		drawnOn,
		drawnOff,
	});
	console.log(context);
	for (const [name, counts] of Object.entries({on, off})) {
		expect(counts.updateNode, `${name}: ${context}`).toBeGreaterThan(0);
		expect(counts.updateNode, `${name}: ${context}`).toBe(treeSize);
	}
	// The instances show their zone colours (4 zones, same as the nodes) as
	// instance colours, and go back to one colour.
	expect(drawnOn.instanced, context).toBe(start.instanced);
	expect(new Set(drawnOn.colours).size, context).toBe(4);
	expect(
		drawnOn.colours.every((c) => c.startsWith("i")),
		context,
	).toBe(true);
	expect(drawnOff, context).toEqual(start);
});

test("SS-10801 one geometry on several nodes", async ({page}) => {
	test.setTimeout(300_000);
	const {origin, cdp, nodes} = await open(page, "shared");
	expect(nodes).toBe(N + 6);
	const run = (fn: string, arg?: any) =>
		measure(
			page,
			cdp,
			origin,
			({fn, arg}) => (window as any).__s[fn](arg),
			{fn, arg},
		);
	const settleAndDrawNow = async () => {
		const settle = await measureSettle(page, cdp, origin);
		return {settle, drawn: await settleAndDraw(page)};
	};

	const start = await settleAndDraw(page);
	const on = await measure(
		page,
		cdp,
		origin,
		(a) => (window as any).__s.on(a),
		true,
	);
	const {settle: settleOn, drawn: drawnOn} = await settleAndDrawNow();
	const off = await run("off");
	const {settle: settleOff, drawn: drawnOff} = await settleAndDrawNow();
	const onAgain = await measure(
		page,
		cdp,
		origin,
		(a) => (window as any).__s.on(a),
		false,
	);
	const {settle: settleOnAgain, drawn: drawnOnAgain} =
		await settleAndDrawNow();
	// the reconvert order, cheap
	const reconvert = await measure(page, cdp, origin, () =>
		(window as any).__s.reconvertLike(false),
	);
	const drawnReconvert = await settleAndDraw(page);

	// the same through the full pass
	await page.evaluate(() => (window as any).__s.full(false));
	const fullOff = await settleAndDraw(page);
	await page.evaluate(() => (window as any).__s.full(true));
	const fullOn = await settleAndDraw(page);
	await page.evaluate(() => (window as any).__s.reconvertLike(true));
	const fullReconvert = await settleAndDraw(page);

	const context = JSON.stringify({
		on,
		off,
		onAgain,
		reconvert,
		settleOn,
		settleOff,
		settleOnAgain,
		start: {...start, colours: [...new Set(start.colours)]},
		drawnOn: {...drawnOn, colours: [...new Set(drawnOn.colours)]},
		sharedOn: drawnOn.colours.slice(N),
		sharedFullOn: fullOn.colours.slice(N),
		sharedReconvert: drawnReconvert.colours.slice(N),
		sharedFullReconvert: fullReconvert.colours.slice(N),
	});
	console.log(context);

	for (const [name, counts] of Object.entries({on, off, onAgain})) {
		expect(counts.updateNode, `${name}: ${context}`).toBe(0);
		expect(counts.swapRendererTypeMaterials, `${name}: ${context}`).toBe(1);
		expect(
			counts.updateGeometryMaterial,
			`${name}: ${context}`,
		).toBeGreaterThanOrEqual(N + 6);
	}
	expectQuiet("on", settleOn, context);
	expectQuiet("off", settleOff, context);
	expectQuiet("onAgain", settleOnAgain, context);
	// (The reconvert order is not cheap: the engine's `updateAttributes` is a
	// change of the tree, so it takes the full pass.)
	// Every shared node shows the colour of its own zone.
	expect(new Set(drawnOn.colours.slice(N)).size, context).toBe(4);
	expect(drawnOnAgain, context).toEqual(drawnOn);
	expect(drawnOff, context).toEqual(start);
	// Node by node: the cheap switches draw what the full pass draws.
	expect(drawnOff.colours, context).toEqual(fullOff.colours);
	expect(drawnOn.colours, context).toEqual(fullOn.colours);
	expect(drawnReconvert.colours, context).toEqual(fullReconvert.colours);
	expect(drawnReconvert.colours, context).toEqual(fullOn.colours);
	expect(drawnOn, context).toEqual(fullOn);
	expect(drawnReconvert, context).toEqual(fullReconvert);
});

test("SS-10801 attribute change with one geometry on several nodes", async ({
	page,
}) => {
	test.setTimeout(300_000);
	const {nodes} = await open(page, "shared");
	expect(nodes).toBe(N + 6);
	await page.evaluate(() => (window as any).__s.on(true));
	const drawnZone = await (async () => {
		await page.evaluate(() => (window as any).__s.settle(3));
		return settleAndDraw(page);
	})();
	// the attribute changes after a full re-conversion (as in SS-10792)
	await page.evaluate(() => (window as any).__s.reconvertLike(true, "load"));
	const drawnLoad = await settleAndDraw(page);
	await page.evaluate(async () => {
		const s = (window as any).__s;
		await s.show("zone");
		await s.settle(3);
	});
	const drawnZoneAgain = await settleAndDraw(page);
	const context = JSON.stringify({
		zone: drawnZone.colours.slice(N),
		load: drawnLoad.colours.slice(N),
		zoneAgain: drawnZoneAgain.colours.slice(N),
	});
	expect(new Set(drawnZone.colours.slice(N)).size, context).toBe(4);
	expect(drawnLoad.colours, context).not.toEqual(drawnZone.colours);
	// back to the zones: node by node what was drawn the first time
	expect(drawnZoneAgain.colours, context).toEqual(drawnZone.colours);
});

/** on, off, on, off: what is drawn after each "off" (and more per call). */
async function twoRounds<T>(
	page: Page,
	extra: () => Promise<T> | T = () => undefined as T,
	freshFirst = true,
) {
	const offs: {drawn: Drawn; extra: T}[] = [];
	for (let round = 0; round < 2; round++) {
		await page.evaluate(
			async (fresh) => {
				const s = (window as any).__s;
				await s.on(fresh);
				await s.settle(3);
				s.watch();
			},
			round === 0 && freshFirst,
		);
		await page.evaluate(async () => {
			const s = (window as any).__s;
			s.off();
			await s.settle(3);
		});
		offs.push({drawn: await settleAndDraw(page), extra: await extra()});
	}
	return offs;
}

test("SS-10801 a textured material comes back with its texture", async ({
	page,
}) => {
	test.setTimeout(300_000);
	await open(page, "textured");
	const textures = () => page.evaluate(() => (window as any).__s.textures());
	const start = await settleAndDraw(page);
	const startTextures = await textures();
	await page.evaluate(() => (window as any).__s.baseline());
	// the standard material leaves the material cache when the switch to the
	// attribute visualization leaves no mesh showing it (both directions)
	await page.evaluate(async () => {
		const s = (window as any).__s;
		s.trackMaterialOf();
		await s.on(true);
		await s.settle(3);
	});
	const standardDisposedOnLeaving = await page.evaluate(() =>
		(window as any).__s.trackedDisposed(),
	);
	await page.evaluate(async () => {
		const s = (window as any).__s;
		s.off();
		await s.settle(3);
	});
	const offs = await twoRounds(page, textures, false);
	const leaks = await page.evaluate(() => (window as any).__s.leaked());
	await page.evaluate(() => (window as any).__s.full(false));
	const fullOff = await settleAndDraw(page);
	const fullTextures = await textures();
	const context = JSON.stringify({
		start,
		standardDisposedOnLeaving,
		offs,
		fullOff,
		startTextures,
		leaks,
	});
	expect(start.maps, context).toHaveLength(1);
	expect(start.maps[0], context).toBe("32x16");
	expect(start.batches, context).toBe(1);
	expect(standardDisposedOnLeaving, context).toBe(true);
	for (const {drawn, extra} of offs) {
		expect(drawn, context).toEqual(start);
		expect(drawn, context).toEqual(fullOff);
		// no texture is left behind or lost
		expect(extra, context).toBe(startTextures);
	}
	expect(fullTextures, context).toBe(startTextures);
	expect(leaks.watched, context).toBeGreaterThan(0);
	expect(leaks.leaked, context).toBe(0);
});

test("SS-10801 a pulsing mesh through the renderer type switch", async ({
	page,
}) => {
	test.setTimeout(300_000);
	await open(page, "boxes");
	// The pulse starts while the attribute visualization is on: the pulsing
	// mesh shows a clone, the cached attribute material is in no mesh but
	// is watched, and must go when the type switches back.
	const disposedWhilePulsing = await page.evaluate(async () => {
		const s = (window as any).__s;
		s.baseline();
		await s.on(true);
		await s.settle(3);
		s.watch();
		// the cached attribute material of zone 0, shown by no mesh once the
		// pulse clones it
		s.trackMaterialOf();
		await s.startPulse();
		s.watch();
		return s.trackedDisposed();
	});
	const startPulse = await page.evaluate(() =>
		(window as any).__s.pulseState(),
	);
	const offs = await twoRounds(
		page,
		() => page.evaluate(() => (window as any).__s.pulseState()),
		false,
	);
	const leaks = await page.evaluate(() => (window as any).__s.leaked());
	const attributeMaterialDisposed = await page.evaluate(() =>
		(window as any).__s.trackedDisposed(),
	);
	await page.evaluate(() => (window as any).__s.full(false));
	const fullOff = await settleAndDraw(page);
	const fullPulse = await page.evaluate(() =>
		(window as any).__s.pulseState(),
	);
	const context = JSON.stringify({
		offs,
		fullOff,
		startPulse,
		fullPulse,
		leaks,
		attributeMaterialDisposed,
		disposedWhilePulsing,
	});
	// the pulsing mesh left the batch, the others stayed
	expect(startPulse.batched, context).toBe(false);
	expect(startPulse.colours, context).toBeGreaterThan(1);
	expect(fullOff.batches, context).toBe(1);
	for (const {drawn, extra} of offs) {
		// the colour of the pulsing node changes with time: the rest must match
		const rest = (colours: string[]) =>
			colours.filter((_, i) => i % 4 !== 0);
		expect({...drawn, colours: rest(drawn.colours)}, context).toEqual({
			...fullOff,
			colours: rest(fullOff.colours),
		});
		// still pulsing, as after the full pass
		expect(extra.batched, context).toBe(false);
		expect(extra.type, context).toBe(fullPulse.type);
		expect(extra.colours, context).toBeGreaterThan(1);
	}
	// no material is left over: the pulse clones and the freed ones are gone
	expect(leaks.watched, context).toBeGreaterThan(0);
	expect(leaks.leaked, context).toBe(0);
	// the cached material behind the pulse clone left the cache with the
	// switch, not before
	expect(disposedWhilePulsing, context).toBe(false);
	expect(attributeMaterialDisposed, context).toBe(true);
});

test("SS-10801 depth flags of a material come back as after the load", async ({
	page,
}) => {
	test.setTimeout(300_000);
	await open(page, "depth");
	const start = await settleAndDraw(page);
	// one pulsing node (zone 0): its clone is made with the flags of the swap
	await page.evaluate(() => (window as any).__s.startPulse());
	const offs = await twoRounds(page, () =>
		page.evaluate(() => (window as any).__s.pulseState()),
	);
	await page.evaluate(() => (window as any).__s.full(false));
	const fullOff = await settleAndDraw(page);
	const fullPulse = await page.evaluate(() =>
		(window as any).__s.pulseState(),
	);
	const context = JSON.stringify({start, offs, fullOff, fullPulse});
	// `load` draws a solid material with depth write and test on
	expect(fullOff.depth, context).toEqual(["true/true"]);
	expect(fullPulse.depth, context).toBe("true/true");
	// the depth-off material and its colour variant that writes depth share
	// one batch, as after the full pass
	expect(fullOff.batches, context).toBe(1);
	for (const {drawn, extra} of offs) {
		expect(drawn.depth, context).toEqual(fullOff.depth);
		expect(drawn.batches, context).toBe(fullOff.batches);
		expect(drawn.calls, context).toBe(fullOff.calls);
		// the colour of the pulsing node changes with time: the rest must match
		const rest = (colours: string[]) =>
			colours.filter((_, i) => i % 4 !== 0);
		expect({...drawn, colours: rest(drawn.colours)}, context).toEqual({
			...fullOff,
			colours: rest(fullOff.colours),
		});
		// the pulse clone was made from the material with the flags of the load
		expect(extra.batched, context).toBe(false);
		expect(extra.depth, context).toBe("true/true");
	}
});

test("SS-10801 a matrix changed in place takes the full pass on the switch", async ({
	page,
}) => {
	test.setTimeout(300_000);
	const {origin, cdp} = await open(page, "boxes");
	// node 0 gets a transformation of its own, drawn by a normal update
	await page.evaluate(async () => {
		const s = (window as any).__s;
		s.nodes[0].addTransformation({
			id: "ss10801",
			matrix: new Float32Array([
				1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1,
			]),
		});
		s.control();
		await s.settle(3);
	});
	const drawnX = () =>
		page.evaluate(
			() =>
				(window as any).__s.nodes[0].convertedObject[
					(window as any).__probe.viewport.id
				].matrix.elements[12],
		);
	expect(await drawnX()).toBe(1);
	// then its matrix is changed in place: no setter of the node sees it
	await page.evaluate(() => {
		const node = (window as any).__s.nodes[0];
		node.transformations.find((t: any) => t.id === "ss10801").matrix[12] =
			3;
	});
	// The type setter alone: no later update may be needed to draw the pose
	// (the full pass on the switch drew it).
	const on = await measure(page, cdp, origin, () => {
		const SDV = (window as any).SDV;
		(window as any).__probe.viewport.type = SDV.RENDERER_TYPE.ATTRIBUTES;
	});
	const xAfterSwitch = await drawnX();
	await page.evaluate(async () => {
		const s = (window as any).__s;
		await s.on(true);
		await s.settle(3);
	});
	const drawn = await settleAndDraw(page);
	const context = JSON.stringify({on, xAfterSwitch, drawn}); // the material swap does not draw the new pose: the full pass does
	expect(on.updateNode, context).toBeGreaterThan(0);
	expect(xAfterSwitch, context).toBe(3);
	expect(await drawnX(), context).toBe(3);
	expect(new Set(drawn.colours).size, context).toBe(4);
});

test("SS-10801 an excluded subtree with an overview takes the full pass on the switch", async ({
	page,
}) => {
	test.setTimeout(300_000);
	const {origin, cdp} = await open(page, "boxes");
	// A subtree with an overview of 8 zones, converted, then excluded from
	// the viewport: the full pass reads its overview, so the 4 zones of the
	// boxes get the colours of a scale of 8.
	await page.evaluate(async () => {
		const SDV = (window as any).SDV;
		const s = (window as any).__s;
		const probe = (window as any).__probe;
		const extra = new SDV.TreeNode("excluded");
		extra.addData(
			new SDV.SDTFOverviewData({
				zone: [
					{
						typeHint: "string",
						count: 8,
						values: Array.from({length: 8}, (_, i) => `zone${i}`),
						countForValue: Array.from({length: 8}, () => 1),
					},
				],
			}),
		);
		SDV.sceneTree.root.addChild(extra);
		SDV.sceneTree.root.updateVersion();
		probe.viewport.update();
		await s.settle(3);
		extra.excludeViewports = [probe.viewport.id];
		SDV.sceneTree.root.updateVersion();
		probe.viewport.update();
		await s.settle(3);
	});
	const on = await measure(
		page,
		cdp,
		origin,
		(a) => (window as any).__s.on(a),
		true,
	);
	await page.evaluate(() => (window as any).__s.settle(3));
	const fast = await settleAndDraw(page);
	await page.evaluate(() => (window as any).__s.full(false));
	await page.evaluate(() => (window as any).__s.full(true));
	const full = await settleAndDraw(page);
	const context = JSON.stringify({on, fast, full});
	expect(on.updateNode, context).toBeGreaterThan(0);
	expect(new Set(full.colours).size, context).toBe(4);
	expect(fast, context).toEqual(full);
});
