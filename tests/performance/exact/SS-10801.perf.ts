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
 * viewport's `update()`. Counted per window: all JS calls, `updateNode` and
 * `updateData` of the `SceneTreeManager`, three.js `updateWorldMatrix`, and
 * gl-matrix `mat4.multiply`. The control window (a version bump and a full
 * `updateNodes`) must count them, so zeros are known to be zeros.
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
				if (fn.functionName === "updateNode")
					counts.updateNode += first.count;
				if (fn.functionName === "updateData")
					counts.updateData += first.count;
			}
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
					},
				],
			}),
		);
		s.nodes = nodes;
		root.updateVersion();
		probe.viewport.update();
	}

	/** N boxes with one material: one static batch. */
	s.addBoxes = (count: number) => {
		const material = new SDV.MaterialStandardData({color: "#66cc88"});
		const columns = Math.ceil(Math.sqrt(count));
		const nodes: any[] = [];
		for (let i = 0; i < count; i++) {
			const x = (i % columns) * 2;
			const y = Math.floor(i / columns) * 2;
			const geometry = boxGeometry(
				[x - 0.6, y - 0.6, 0],
				[x + 0.6, y + 0.6, 0.8],
			);
			geometry.material = material;
			const node = new SDV.TreeNode(`b${i}`);
			node.addData(geometry);
			SDV.sceneTree.root.addChild(node);
			nodes.push(node);
		}
		addAttributes(SDV.sceneTree.root, nodes);
	};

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

	const meshOf = (node: any) =>
		node.data.find(
			(data: any) =>
				data.convertedObject?.[probe.viewport.id] !== undefined,
		).convertedObject[probe.viewport.id];

	/** What is drawn: the colour of every node's member or instance, and more. */
	s.drawn = async () => {
		probe.passes.length = 0;
		probe.viewport.render();
		await s.settle(3);
		const batches = new Set<any>();
		const instanced = new Set<any>();
		const materialTypes = new Set<string>();
		const colours = s.nodes.map((node: any) => {
			const mesh = meshOf(node);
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
		const main = probe.passes.filter((pass: any) => pass.main);
		return {
			colours,
			batches: batches.size,
			instanced: instanced.size,
			materialTypes: [...materialTypes].sort(),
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

type Drawn = {
	colours: string[];
	batches: number;
	instanced: number;
	materialTypes: string[];
	calls: number | null;
};

const settleAndDraw = (page: Page): Promise<Drawn> =>
	page.evaluate(async () => (window as any).__s.drawn());

async function open(page: Page, scene: "boxes" | "glb") {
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
			if (scene === "boxes") s.addBoxes(count);
			else await s.addGlb(href);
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
	await page.evaluate(() => (window as any).__s.settle(3));
	const drawnOn = await settleAndDraw(page);
	const off = await measure(page, cdp, origin, () =>
		(window as any).__s.off(),
	);
	await page.evaluate(() => (window as any).__s.settle(3));
	const drawnOff = await settleAndDraw(page);
	const onAgain = await measure(
		page,
		cdp,
		origin,
		(a) => (window as any).__s.on(a),
		false,
	);
	await page.evaluate(() => (window as any).__s.settle(3));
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

	// The spec: at most N node updates per switch (it was 2N). The batch
	// members only swap their materials, so no node is updated at all and no
	// geometry is loaded again. No node moved: no world matrix.
	for (const [name, counts] of Object.entries({on, off, onAgain})) {
		expect(counts.updateNode, `${name}: ${context}`).toBeLessThanOrEqual(N);
		expect(counts.updateNode, `${name}: ${context}`).toBe(0);
		expect(counts.updateData, `${name}: ${context}`).toBe(0);
		expect(counts.updateWorldMatrix, `${name}: ${context}`).toBe(0);
	}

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
	const {nodes} = await open(page, "glb");
	expect(nodes).toBe(20);
	// The instanced meshes take the full pass by design: only what is drawn
	// is asserted.
	const start = await settleAndDraw(page);
	expect(start.instanced).toBeGreaterThan(0);
	await page.evaluate(() => (window as any).__s.on(true));
	await page.evaluate(() => (window as any).__s.settle(3));
	const drawnOn = await settleAndDraw(page);
	await page.evaluate(() => (window as any).__s.off());
	await page.evaluate(() => (window as any).__s.settle(3));
	const drawnOff = await settleAndDraw(page);
	const context = JSON.stringify({start, drawnOn, drawnOff});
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
