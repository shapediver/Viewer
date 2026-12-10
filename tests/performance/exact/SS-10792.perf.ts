import {expect, test, type CDPSession, type Page} from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import {installCountHarness} from "../bench/count/context";
import {AEC_DEFAULT} from "../fixtures/aecScene";
import {openViewer} from "../fixtures/probe";
import {packageOf, sourceOwners} from "../fixtures/sourceMapOwners";
import {syntheticGlb} from "../syntheticGlb";

/**
 * SS-10792: `AttributeVisualizationEngine.updateAttributes` on the App
 * Builder tower model (422 attributed nodes) cost 0.31M to 0.43M JavaScript
 * calls per call (the ticket's numbers: 730 to 1,020 per attributed node;
 * this test's scene needs about 390 per item), also with settings that had
 * not changed: a full `viewport.updateNode` per item (every world matrix
 * rebuilt, about 9.4k three.js `updateWorldMatrix`, the bounds refreshed)
 * and a TinyColor parse per item for its gradient colour. The change skips
 * an unchanged call in the engine, sends a changed one through
 * `viewport.updateAttributeVisualization(nodes)` (materials and colours
 * only: no world matrices, no bounding boxes, the batch manager in a
 * material-only mode), parses each gradient step colour once, and works out
 * each look once per distinct layer, attribute and value (gem materials
 * excepted), though the viewer still calls the callback per item.
 *
 * Counted with V8 precise coverage (calls per function, from the bundle's
 * source map), with timers and frames held. A window is one engine call
 * plus the two microtasks the engine needs to run its update, as in the
 * ticket. The scene is the AEC tower with 2 floors (384 items). The numbers
 * in `BEFORE` are what `development` (`830701284`) counted in the same
 * windows.
 *
 * After each changed step, what the items are drawn with after the cheap
 * update must equal what a full re-conversion of the scene draws (renderer
 * type switched away and back, with a fresh engine pass and an empty
 * callback memo): the colours and opacities, the draw calls (not for the tower's layer steps, see `meshNodes`), the number of
 * instanced meshes, batches and instance occurrences, and the matrices of
 * the batch members and instance slots. Counters with only upper bounds
 * could silently count nothing, so a control window (a version bump and a
 * full `updateNodes`) must count world matrices, and the unchanged steps
 * must draw no frame while the changed ones do.
 */

/**
 * The served bundle, for its source map. `SS10792_BUNDLE` names another
 * build's `bundle.js`.
 */
const BUNDLE =
	process.env.SS10792_BUNDLE ??
	path.join(__dirname, "../../../examples/test-cdn/dist/bundle.js");
const ASSET_HOST = "https://ss10792.viewertests.invalid";
const owners = sourceOwners(BUNDLE);
const bundle = fs.readFileSync(BUNDLE, "utf8");

/**
 * What `development` (`830701284`, 4 Dec 2026) counted in the same windows.
 * Calls vary by a few hundred between runs.
 */
const BEFORE = {
	/** `showAttribute("zone")` after "load". */
	zone: {calls: 149_880, updateWorldMatrix: 9357, tinyColor: 2704},
	/** The same zone again, nothing changed. */
	zoneAgain: {calls: 147_960, updateWorldMatrix: 9357},
	/** `showAttribute("load")` after "zone". */
	load: {calls: 163_878, updateWorldMatrix: 9357, tinyColor: 3240},
	/** The same load again, nothing changed. */
	loadAgain: {calls: 164_834, updateWorldMatrix: 9357},
};

/**
 * gl-matrix's `mat4.multiply` in the minified bundle: 16 values read from
 * the second argument, then the first column of the third.
 */
const MAT4_MULTIPLY =
	/=\w\[15\],\w=\w\[0\],\w=\w\[1\],\w=\w\[2\],\w=\w\[3\];return \w\[0\]=\w\*\w\+/;

interface Counts {
	calls: number;
	/** three.js `Object3D.updateWorldMatrix`. */
	updateWorldMatrix: number;
	/** gl-matrix `mat4.multiply`. */
	mat4Multiply: number;
	/** TinyColor constructions. */
	tinyColor: number;
	top: string[];
}

/** Counts of the coverage taken since the last take. */
function countsOf(
	result: {
		url: string;
		functions: {
			functionName: string;
			ranges: {startOffset: number; endOffset: number; count: number}[];
		}[];
	}[],
	origin: string,
): Counts {
	let calls = 0;
	let updateWorldMatrix = 0;
	let mat4Multiply = 0;
	let tinyColor = 0;
	const byFunction = new Map<string, number>();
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
			calls += first.count;
			if (fn.functionName === "updateWorldMatrix" && pkg === "nm:three")
				updateWorldMatrix += first.count;
			if (
				pkg === "nm:gl-matrix" &&
				/mat4\.js$/.test(source) &&
				MAT4_MULTIPLY.test(
					bundle.slice(first.startOffset, first.startOffset + 400),
				)
			)
				mat4Multiply += first.count;
			// The minifier renames the class, so the constructor is found
			// by its signature as well.
			if (
				/tinycolor/i.test(source) &&
				(fn.functionName === "TinyColor" ||
					/^constructor\(\w="",\w=\{\}\)/.test(
						bundle.slice(first.startOffset, first.startOffset + 40),
					))
			)
				tinyColor += first.count;
			const key = `${pkg} ${path.basename(source)} ${fn.functionName || "(anon)"}@${first.startOffset}`;
			byFunction.set(key, (byFunction.get(key) ?? 0) + first.count);
		}
	}
	const top = [...byFunction.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 30)
		.map(([key, count]) => `${count} ${key}`);
	return {calls, updateWorldMatrix, mat4Multiply, tinyColor, top};
}

/**
 * Runs in the page. Adds `window.__s`: the drawn colour of every mesh node
 * below `roots` (its batch slot, its instance slot, or its material), the
 * draw calls of the last canvas pass and the window helper.
 */
function installTools() {
	const probe = (window as any).__probe;
	const SDV = (window as any).SDV;
	const SDVAV = (window as any).SDVAttributeVisualization;

	/** Whether a node or one of its ancestors carries sdTF item data. */
	function attributed(node: any): boolean {
		for (let n = node; n; n = n.parent)
			if (n.data.some((data: any) => data instanceof SDV.SDTFItemData))
				return true;
		return false;
	}

	/**
	 * The attributed nodes that hold a converted mesh below `roots`. The
	 * others (the tower's slabs) are left out: the engine refreshes only
	 * attributed nodes, so a default layer change reaches them at the next
	 * full conversion only, as on `development`. `all`: the others as well.
	 */
	function meshNodes(roots: any[], all = false) {
		const nodes: any[] = [];
		for (const root of roots)
			root.traverse((node: any) => {
				if (
					(all || attributed(node)) &&
					node.data.some(
						(data: any) =>
							data.convertedObject?.[probe.viewport.id] !==
							undefined,
					)
				)
					nodes.push(node);
			});
		return nodes;
	}

	const hex = (rgb: ArrayLike<number>) =>
		[0, 1, 2]
			.map((i) =>
				Math.round(rgb[i] * 255)
					.toString(16)
					.padStart(2, "0"),
			)
			.join("");

	/** The converted mesh of a mesh node (the first mesh below its object). */
	function meshOf(node: any) {
		const item = node.data.find(
			(data: any) =>
				data.convertedObject?.[probe.viewport.id] !== undefined,
		);
		const firstMesh = (object: any) => {
			let mesh: any;
			object?.traverse((child: any) => {
				if (!mesh && (child.isMesh || child.isLine)) mesh = child;
			});
			return mesh;
		};
		// The node's own object first: a data item on several nodes (one
		// `convertedObject` entry) has a clone below each of them. An
		// instanced item has no mesh there, only its instanced mesh.
		const own = node.convertedObject?.[probe.viewport.id]?.children.find(
			(child: any) => child.userData.SDid === item.id,
		);
		const object = item.convertedObject[probe.viewport.id];
		return firstMesh(own) ?? firstMesh(object) ?? object;
	}

	/** The colour of a material, or its type when it has none. */
	const colourOf = (material: any) =>
		material?.color?.getHexString?.() ?? `(${material?.type})`;

	/** Colour and opacity of every mesh node as drawn, in tree order. */
	function colours(roots: any[]) {
		const slots = new Map<any, Map<any, number>>();
		return meshNodes(roots).map((node: any) => {
			const mesh = meshOf(node);
			if (mesh.isInstancedMesh) {
				if (!slots.has(mesh))
					slots.set(
						mesh,
						new Map(
							mesh.userData.instanceNodes.map(
								(n: any, i: number) => [n, i],
							),
						),
					);
				const slot = slots.get(mesh)!.get(node);
				if (slot === undefined) return "no slot";
				return mesh.instanceColor
					? `i${hex(mesh.instanceColor.array.slice(slot * 3, slot * 3 + 3))}@${mesh.material.opacity}`
					: `m${colourOf(mesh.material)}@${mesh.material.opacity}`;
			}
			const batch = mesh.userData.batchedMesh;
			if (batch && mesh.userData.batchId !== undefined) {
				const color = batch.material.color.clone();
				batch.getColorAt(mesh.userData.batchId, color);
				return `b${color.getHexString()}@${batch.material.opacity}`;
			}
			return `m${colourOf(mesh.material)}@${mesh.material.opacity}`;
		});
	}

	/**
	 * The matrix of every mesh node's batch member or instance slot, or the
	 * world matrix of a mesh drawn on its own, in tree order.
	 */
	function matrices(roots: any[]) {
		const slots = new Map<any, Map<any, number>>();
		return meshNodes(roots).map((node: any) => {
			const mesh = meshOf(node);
			const matrix = mesh.matrix.clone();
			if (mesh.isInstancedMesh) {
				if (!slots.has(mesh))
					slots.set(
						mesh,
						new Map(
							mesh.userData.instanceNodes.map(
								(n: any, i: number) => [n, i],
							),
						),
					);
				const slot = slots.get(mesh)!.get(node);
				if (slot === undefined) return null;
				mesh.getMatrixAt(slot, matrix);
				return Array.from(matrix.elements) as number[];
			}
			const batch = mesh.userData.batchedMesh;
			if (batch && mesh.userData.batchId !== undefined) {
				batch.getMatrixAt(mesh.userData.batchId, matrix);
				return Array.from(matrix.elements) as number[];
			}
			return Array.from(mesh.matrixWorld.elements) as number[];
		});
	}

	/** How many instanced meshes, batches and instance occurrences there are. */
	function structure(roots: any[]) {
		const instanced = new Set<any>();
		const batches = new Set<any>();
		for (const node of meshNodes(roots)) {
			const mesh = meshOf(node);
			if (mesh.isInstancedMesh) instanced.add(mesh);
			else if (mesh.userData.batchedMesh)
				batches.add(mesh.userData.batchedMesh);
		}
		let occurrences = 0;
		for (const mesh of instanced) occurrences += mesh.count;
		return {
			instancedMeshes: instanced.size,
			occurrences,
			batches: batches.size,
		};
	}

	/** Draw calls of the last pass into the canvas. */
	function canvasCalls() {
		const main = probe.passes.filter((pass: any) => pass.main);
		return main.length ? main[main.length - 1].calls : null;
	}

	function mainPasses() {
		return probe.passes.filter((pass: any) => pass.main && pass.calls > 0)
			.length;
	}

	function attribute(key: string) {
		return [
			{
				key,
				type:
					key === "load"
						? SDV.SDTF_TYPEHINT.DOUBLE
						: SDV.SDTF_TYPEHINT.STRING,
				visualization: SDVAV.ATTRIBUTE_VISUALIZATION.GREEN_WHITE_RED,
			},
		];
	}

	/** One `updateAttributes` call of `__s.engine` and the two microtasks the engine needs. */
	async function show(key: string) {
		const engine = (window as any).__s.engine;
		engine.updateAttributes(attribute(key));
		await Promise.resolve();
		await Promise.resolve();
	}

	/**
	 * One engine call of a step (an attribute or the default layer) and the
	 * two microtasks the engine needs.
	 */
	async function apply(run: {key?: string; layer?: any}) {
		const engine = (window as any).__s.engine;
		if (run.layer) engine.updateDefaultLayer(run.layer);
		else engine.updateAttributes(attribute(run.key!));
		await Promise.resolve();
		await Promise.resolve();
	}

	/**
	 * The control window: every root gets a new version and the viewport
	 * updates all of it, which rebuilds every world matrix.
	 */
	function control() {
		const s = (window as any).__s;
		for (const root of s.roots()) root.updateVersion();
		probe.viewport.updateNodes(s.roots());
	}

	/**
	 * Runs everything the held timers and frames left, then waits for the
	 * given number of frames.
	 */
	async function settle(frames = 3) {
		(window as any).__count.release();
		for (let i = 0; i < frames; i++)
			await new Promise((resolve) => requestAnimationFrame(resolve));
		await new Promise((resolve) => setTimeout(resolve, 50));
		(window as any).__count.hold();
	}

	/**
	 * A full re-conversion: the renderer type away and back, each with an
	 * update. With `__s.rebuildInstances`, GPU instancing is also switched off
	 * and on, which disposes and creates the instance groups.
	 *
	 * The engine's callback memo and its materials of the last pass must not
	 * carry over from the cheap pass, or the comparison would be circular (a
	 * pass hands the materials of the previous pass to the callback). While
	 * the type is the standard one the callback does not run, so each pass
	 * ends with no materials: the first pass (`updateAttributes([])`) takes
	 * the cheap pass's materials as the previous ones, the second (the
	 * settings again) takes the empty ones of the first. When the type is
	 * switched back the conversion finds nothing to reuse, and the callback
	 * computes every layer, attribute and value again. No pass is left
	 * pending then.
	 */
	async function reconvert(key: string) {
		if ((window as any).__s.rebuildInstances) {
			probe.viewport.gpuInstancing.enabled = false;
			probe.viewport.update();
			await settle(2);
			probe.viewport.gpuInstancing.enabled = true;
			probe.viewport.update();
			await settle(2);
		}
		// A type switch with an unchanged tree only swaps the materials
		// (SS-10801): a new root version makes each switch a full pass.
		for (const root of (window as any).__s.roots()) root.updateVersion();
		probe.viewport.type = SDV.RENDERER_TYPE.STANDARD;
		const engine = (window as any).__s.engine;
		engine.updateAttributes([]);
		await Promise.resolve();
		await Promise.resolve();
		engine.updateAttributes(attribute(key));
		await Promise.resolve();
		await Promise.resolve();
		probe.viewport.update();
		await settle(2);
		for (const root of (window as any).__s.roots()) root.updateVersion();
		probe.viewport.type = SDV.RENDERER_TYPE.ATTRIBUTES;
		probe.viewport.update();
		await settle(3);
	}

	/** The drawn meshes of the mesh nodes, to tell a rebuild. */
	function uuids() {
		return (window as any).__s
			.roots()
			.flatMap((root: any) => meshNodes([root]))
			.map((node: any) => meshOf(node).uuid);
	}

	/** Draws one frame on request and reads what it drew. */
	async function drawn() {
		probe.passes.length = 0;
		probe.viewport.render();
		await settle(3);
		return {
			colours: colours((window as any).__s.roots()),
			calls: canvasCalls(),
			uuids: uuids(),
			matrices: matrices((window as any).__s.roots()),
			structure: structure((window as any).__s.roots()),
		};
	}

	(window as any).__s = {
		meshNodes,
		colours,
		canvasCalls,
		mainPasses,
		show,
		apply,
		control,
		settle,
		reconvert,
		drawn,
		hex,
	};
}

/** One measured window: the counts of the work `run` does in the page. */
async function measure<T>(
	page: Page,
	cdp: CDPSession,
	origin: string,
	run: (arg: T) => Promise<void> | void,
	arg: T,
): Promise<Counts> {
	await cdp.send("Profiler.takePreciseCoverage");
	await page.evaluate(run, arg);
	return countsOf(
		(await cdp.send("Profiler.takePreciseCoverage")).result,
		origin,
	);
}

async function startCoverage(page: Page) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Profiler.enable");
	await cdp.send("Profiler.startPreciseCoverage", {
		callCount: true,
		detailed: true,
	});
	return cdp;
}

interface Drawn {
	colours: string[];
	/** Draw calls of the last pass into the canvas. */
	calls: number | null;
	/** The converted objects, to tell that a scene was converted again. */
	uuids: string[];
	/** Batch member and instance slot matrices, null for other nodes. */
	matrices: (number[] | null)[];
	structure: {instancedMeshes: number; occurrences: number; batches: number};
}

interface LayerSetting {
	color: string;
	opacity: number;
	enabled: boolean;
}

/** One engine call: show an attribute or set the default layer. */
type Run = {key: "zone" | "load"} | {layer: LayerSetting};

interface Step {
	name: string;
	run: Run;
	/** Compare what is drawn with a full re-conversion after the step. */
	compare: boolean;
}

interface StepResult {
	name: string;
	counts: Counts;
	/** Distinct colours the items are drawn with after the step. */
	drawnColours: number;
	/** Canvas passes before and after the frames that followed the step. */
	frame: {before: number; after: number};
	cheap?: Drawn;
	full?: Drawn;
	reconvert?: Counts;
}

interface Sequence {
	steps: StepResult[];
	/** A version bump and a full `updateNodes`: counters must count here. */
	control: Counts;
}

/**
 * The default layer steps: the items turn transparent (they leave instancing
 * or change their batch), then disabled (opacity 0), then opaque again.
 * Each is compared with a full re-conversion.
 */
const LAYER_STEPS: Step[] = [
	{
		name: "layerHalf",
		run: {layer: {color: "#ff0000", opacity: 0.5, enabled: true}},
		compare: true,
	},
	{
		name: "layerOff",
		run: {layer: {color: "#ff0000", opacity: 0, enabled: false}},
		compare: true,
	},
	{
		name: "layerBack",
		run: {layer: {color: "#ff0000", opacity: 1, enabled: true}},
		compare: true,
	},
];

/**
 * Runs the steps one after the other, one window each (timers and frames are
 * held; what a window leaves runs outside it). After each step the frames
 * run without any `viewport.render()` call. After a step with `compare`, what
 * the items are drawn with is read, the scene is converted again from scratch
 * (the window is counted too) and read once more. The last step must leave
 * the same settings as the step that is compared. At the end the control
 * window runs.
 */
async function sequence(
	page: Page,
	cdp: CDPSession,
	origin: string,
	steps: Step[],
	initialKey: "zone" | "load",
): Promise<Sequence> {
	const results: StepResult[] = [];
	let key = initialKey;
	for (const step of steps) {
		if ("key" in step.run) key = step.run.key;
		await page.evaluate(() => {
			(window as any).__probe.passes.length = 0;
		});
		const counts = await measure(
			page,
			cdp,
			origin,
			(run) => (window as any).__s.apply(run),
			step.run,
		);
		// A frame is drawn after a change, nobody calls `render()`.
		const frame = await page.evaluate(async () => {
			const s = (window as any).__s;
			const before = s.mainPasses();
			await s.settle(3);
			return {before, after: s.mainPasses()};
		});
		const result: StepResult = {
			name: step.name,
			counts,
			drawnColours: 0,
			frame,
		};
		if (step.compare) {
			result.cheap = await page.evaluate(() =>
				(window as any).__s.drawn(),
			);
			result.drawnColours = distinct(result.cheap!.colours);
			result.reconvert = await measure(
				page,
				cdp,
				origin,
				(key) => (window as any).__s.reconvert(key),
				key,
			);
			result.full = await page.evaluate(() =>
				(window as any).__s.drawn(),
			);
		} else
			result.drawnColours = distinct(
				await page.evaluate(() => {
					const s = (window as any).__s;
					return s.colours(s.roots());
				}),
			);
		results.push(result);
	}
	const control = await measure(
		page,
		cdp,
		origin,
		() => (window as any).__s.control(),
		undefined,
	);
	await page.evaluate(() => (window as any).__s.settle(3));
	return {steps: results, control};
}

function distinct(values: string[]): number {
	return new Set(values).size;
}

function summary(value: unknown): string {
	return JSON.stringify(value, (key, item) =>
		key === "top" ||
		key === "colours" ||
		key === "uuids" ||
		key === "matrices"
			? undefined
			: item,
	);
}

/** The largest difference of two matrix lists; infinite for a missing one. */
function worstMatrixDifference(
	a: (number[] | null)[],
	b: (number[] | null)[],
): number {
	if (a.length !== b.length) return Infinity;
	let worst = 0;
	for (let i = 0; i < a.length; i++) {
		const x = a[i];
		const y = b[i];
		if (x === null || y === null) {
			if (x !== y) return Infinity;
			continue;
		}
		for (let j = 0; j < 16; j++)
			worst = Math.max(worst, Math.abs(x[j] - y[j]));
	}
	return worst;
}

const MATRIX_TOLERANCE = 1e-4;

/** What the cheap update drew must equal what a full re-conversion draws. */
function expectSameAsFull(
	result: StepResult,
	context: string,
	sameDrawCalls = true,
) {
	const {cheap, full} = result;
	const name = `${result.name}: ${context}`;
	expect(cheap, name).toBeDefined();
	expect(full, name).toBeDefined();
	expect(cheap!.colours.length, name).toBeGreaterThan(0);
	expect(full!.colours, name).toEqual(cheap!.colours);
	if (sameDrawCalls) expect(full!.calls, name).toBe(cheap!.calls);
	expect(full!.structure, name).toEqual(cheap!.structure);
	expect(
		cheap!.matrices.some((matrix) => matrix !== null),
		name,
	).toBe(true);
	expect(
		worstMatrixDifference(cheap!.matrices, full!.matrices),
		name,
	).toBeLessThanOrEqual(MATRIX_TOLERANCE);
	// The full side converted again: it drew new meshes (a node whose
	// geometry is shared can keep its mesh).
	expect(
		full!.uuids.filter((uuid, i) => uuid !== cheap!.uuids[i]).length,
		name,
	).toBeGreaterThan(full!.uuids.length / 2);
}

/** A changed step draws a frame, an unchanged one does not. */
function expectFrames(
	results: StepResult[],
	unchanged: string[],
	context: string,
) {
	for (const result of results) {
		if (unchanged.includes(result.name))
			expect(result.frame.after, `${result.name}: ${context}`).toBe(
				result.frame.before,
			);
		else
			expect(
				result.frame.after,
				`${result.name}: ${context}`,
			).toBeGreaterThan(result.frame.before);
	}
}

/**
 * The counters count: the control window (a full update) computes world
 * matrices, and it or a full re-conversion multiplies matrices (unless
 * `multiplies` is false: no window of the scene multiplies).
 */
function expectControl(run: Sequence, context: string, multiplies = true) {
	expect(run.control.updateWorldMatrix, context).toBeGreaterThan(0);
	if (!multiplies) return;
	expect(
		Math.max(
			run.control.mat4Multiply,
			...run.steps.map((step) => step.reconvert?.mat4Multiply ?? 0),
		),
		context,
	).toBeGreaterThan(0);
}

test("SS-10792 attribute changes on the AEC tower", async ({page}) => {
	test.setTimeout(300_000);
	await page.addInitScript(installCountHarness);
	await openViewer(page, "/index.html");
	const origin = new URL(page.url()).origin;
	const cdp = await startCoverage(page);
	await page.evaluate(
		(options) =>
			(window as any).__probe.create(
				{id: "a", shadows: false, ssao: false},
				options,
			),
		{...AEC_DEFAULT, floors: 2},
	);
	await page.evaluate(installTools);
	const items = await page.evaluate(async () => {
		const probe = (window as any).__probe;
		const s = (window as any).__s;
		probe.setupAttributes();
		// Show "load" first and let everything it leaves run, outside the
		// windows.
		probe.showAttribute("load");
		s.engine = probe.engine;
		probe.viewport.update();
		s.roots = () => [probe.aec.root];
		(window as any).__count.hold();
		await s.settle(3);
		// Entering the attribute renderer leaves the two slabs, which carry no
		// attributes, in their own batch with their old material, while a full
		// conversion draws them with the default one. Convert once from scratch,
		// so the comparison below is about the attribute change only.
		await s.reconvert("load");
		return probe.aec.items.length;
	});
	expect(items).toBe(384);

	// zone, zone again (unchanged), load, load again (unchanged), then the
	// default layer. The AEC items have no `layer` attribute, so they use the
	// default layer.
	const run = await sequence(
		page,
		cdp,
		origin,
		[
			{name: "zone", run: {key: "zone"}, compare: true},
			{name: "zoneAgain", run: {key: "zone"}, compare: false},
			{name: "load", run: {key: "load"}, compare: true},
			{name: "loadAgain", run: {key: "load"}, compare: false},
			...LAYER_STEPS,
		],
		"load",
	);
	const at = (name: string) => run.steps.find((step) => step.name === name)!;
	const zone = at("zone");
	const load = at("load");
	if (process.env.SS10792_TOP) console.log(JSON.stringify(run, null, 1));
	console.log(summary(run));
	const context = summary(run);

	// Unchanged settings: the engine returns before any pass over the items,
	// so what is left is the call itself (about 13 calls) and the cost does
	// not grow with the items. The limit is far below one call per item
	// (384) and far below the 147,960 calls `development` needed.
	for (const name of ["zoneAgain", "loadAgain"]) {
		const counts = at(name).counts;
		expect(counts.calls, context).toBeLessThanOrEqual(1000);
		expect(counts.tinyColor, context).toBe(0);
		expect(counts.updateWorldMatrix, context).toBe(0);
	}
	// Changed settings: materials and colours only, no world matrices.
	for (const step of [zone, load]) {
		expect(step.counts.updateWorldMatrix, context).toBe(0);
		expect(step.counts.mat4Multiply, context).toBe(0);
		expect(step.counts.tinyColor, context).toBeGreaterThanOrEqual(1);
	}
	// The counters count where the work is done: the control window.
	expectControl(run, context);
	// Colours are parsed once per distinct value, not once per item. Per
	// value there is one `toHexColor` of the interpolation and the material
	// loader's own parses of each new material (colour, and the like); the
	// load attribute counted 394 constructions for 95 colours (4.1 each) and
	// the zone attribute 26 for 9 colours (2.9 each), so 5 per colour holds
	// with a spare. `development` counted 2,704 (zone) and 3,240 (load) for
	// 384 items.
	const TINY_COLOR_PER_VALUE = 5;
	expect(zone.counts.tinyColor, context).toBeLessThanOrEqual(
		TINY_COLOR_PER_VALUE * zone.drawnColours,
	);
	expect(load.counts.tinyColor, context).toBeLessThanOrEqual(
		TINY_COLOR_PER_VALUE * load.drawnColours,
	);
	// Calls: half of what `development` counted in the window. The change
	// counts about 59k (zone) and 70k (load) here, 40% and 43% of it, so the limit
	// leaves room for the few hundred calls the runs differ by, while a
	// full update per item (about 390 calls each) cannot return.
	expect(zone.counts.calls, context).toBeLessThanOrEqual(
		BEFORE.zone.calls * 0.5,
	);
	expect(load.counts.calls, context).toBeLessThanOrEqual(
		BEFORE.load.calls * 0.5,
	);
	// A layer change (opacity, off, back) only changes materials as well: the
	// items move between the batch and their own meshes without a world
	// matrix.
	for (const name of ["layerHalf", "layerOff", "layerBack"])
		expect(at(name).counts.updateWorldMatrix, `${name}: ${context}`).toBe(
			0,
		);

	// A frame was drawn after each change and none after an unchanged call.
	expectFrames(run.steps, ["zoneAgain", "loadAgain"], context);
	// The cheap update draws what a full conversion draws, after each change.
	// A layer change also reaches the slabs at the full conversion only (see
	// `meshNodes`), so their draw calls differ there.
	for (const name of ["zone", "load"]) expectSameAsFull(at(name), context);
	for (const name of ["layerHalf", "layerOff", "layerBack"])
		expectSameAsFull(at(name), context, false);
});

/**
 * The synthetic GPU-instanced scene: 4 groups of 20 instances, every mesh
 * node with an sdTF attribute set. With `nested`, the parents of the mesh
 * nodes carry attributes too (the child's own data wins for its geometry).
 */
async function openGpuScene(page: Page, nested: boolean) {
	const body = syntheticGlb({
		meshes: 4,
		instancesPerMesh: 20,
		gridSize: 4,
		jitter: true,
	});
	await page.route(`${ASSET_HOST}/**`, (route) =>
		route.fulfill({status: 200, contentType: "model/gltf-binary", body}),
	);
	await page.addInitScript(installCountHarness);
	await openViewer(page, "/index.html");
	const origin = new URL(page.url()).origin;
	const cdp = await startCoverage(page);
	await page.evaluate(async () => {
		await (window as any).__probe.createViewport({
			id: "count",
			shadows: false,
			ssao: false,
		});
	});
	await page.evaluate(installTools);
	const scene = await page.evaluate(
		async ({href, nested}) => {
			const probe = (window as any).__probe;
			const SDV = (window as any).SDV;
			const SDVAV = (window as any).SDVAttributeVisualization;
			const s = (window as any).__s;
			const root = await SDV.DataEngine.instance.loadContent({
				format: "glb",
				href,
			});
			SDV.sceneTree.addNode(root);
			SDV.sceneTree.root.updateVersion();
			probe.viewport.update();
			s.roots = () => [root];
			probe.viewport.show = true;
			// Every node that holds a mesh gets an sdTF attribute set.
			const nodes = s.meshNodes([root], true);
			nodes.forEach((node: any, index: number) =>
				node.addData(
					new SDV.SDTFItemData("string", `item${index}`, {
						zone: {typeHint: "string", value: `zone${index % 4}`},
						load: {typeHint: "double", value: index * 1.25},
					}),
				),
			);
			if (nested)
				for (const parent of new Set(
					nodes.map((node: any) => node.parent).filter(Boolean),
				) as Set<any>)
					parent.addData(
						new SDV.SDTFItemData("string", "parent", {
							zone: {typeHint: "string", value: "zone3"},
							load: {typeHint: "double", value: 0},
						}),
					);
			root.addData(
				new SDV.SDTFOverviewData({
					zone: [
						{
							typeHint: "string",
							count: nodes.length,
							values: Array.from(
								{length: 4},
								(_, i) => `zone${i}`,
							),
						},
					],
					load: [
						{
							typeHint: "double",
							count: nodes.length,
							min: 0,
							max: (nodes.length - 1) * 1.25,
						},
					],
				}),
			);
			root.updateVersion();
			probe.viewport.update();
			const instanced = new Set<any>();
			for (const node of nodes) {
				const mesh = node.data.find(
					(data: any) =>
						data.convertedObject?.[probe.viewport.id] !== undefined,
				).convertedObject[probe.viewport.id];
				if (mesh.isInstancedMesh) instanced.add(mesh);
			}
			const occurrences = [...instanced].reduce(
				(sum: number, mesh: any) => sum + mesh.count,
				0,
			);
			// Switch the attribute visualization on.
			probe.viewport.type = SDV.RENDERER_TYPE.ATTRIBUTES;
			s.engine = new SDVAV.AttributeVisualizationEngine(probe.viewport);
			await s.show("zone");
			probe.viewport.update();
			(window as any).__count.hold();
			await s.settle(3);
			// A full conversion first, so both sides below start from one. It
			// builds the instance groups again as well.
			s.rebuildInstances = true;
			await s.reconvert("zone");
			const after = new Set<any>();
			for (const node of nodes) {
				const mesh = node.data.find(
					(data: any) =>
						data.convertedObject?.[probe.viewport.id] !== undefined,
				).convertedObject[probe.viewport.id];
				if (mesh.isInstancedMesh) after.add(mesh);
			}
			return {
				nodes: nodes.length,
				groups: instanced.size,
				occurrences,
				groupsInAttributes: after.size,
			};
		},
		{href: `${ASSET_HOST}/model.glb`, nested},
	);
	// The scene has the instance groups of the ticket's tower: 4 groups of 20.
	expect(scene.nodes).toBe(80);
	expect(scene.groups).toBe(4);
	expect(scene.occurrences).toBe(80);
	expect(scene.groupsInAttributes).toBe(4);
	return {origin, cdp, scene};
}

test("SS-10792 GPU-instanced items", async ({page}) => {
	test.setTimeout(300_000);
	const {origin, cdp, scene} = await openGpuScene(page, false);

	// load, then zone (the cheap switch), then zone again (unchanged), then
	// the default layer. The items have no `layer` attribute, so they use the
	// default layer.
	const run = await sequence(
		page,
		cdp,
		origin,
		[
			{name: "load", run: {key: "load"}, compare: true},
			{name: "zone", run: {key: "zone"}, compare: true},
			{name: "zoneAgain", run: {key: "zone"}, compare: false},
			...LAYER_STEPS,
		],
		"zone",
	);
	const at = (name: string) => run.steps.find((step) => step.name === name)!;
	const load = at("load");
	const zone = at("zone");
	const zoneAgain = at("zoneAgain");
	const context = summary({scene, ...run});
	console.log(summary({scene, ...run}));

	// The cheap switches rebuild no world matrix.
	for (const step of [load, zone]) {
		expect(step.counts.updateWorldMatrix, context).toBe(0);
		expect(step.counts.mat4Multiply, context).toBe(0);
	}
	expect(load.counts.tinyColor, context).toBeGreaterThanOrEqual(1);
	expect(zone.counts.tinyColor, context).toBeGreaterThanOrEqual(1);
	// The counters count where the work is done: the control window.
	expectControl(run, context);
	// Unchanged: the engine's early return, as with the batched tower.
	expect(zoneAgain.counts.calls, context).toBeLessThanOrEqual(1000);
	expect(zoneAgain.counts.updateWorldMatrix, context).toBe(0);
	// The layer windows are counted (see the log) but have no matrix
	// assertion: an opacity change on instanced items takes the full update
	// by design (the items leave their instance group).
	//
	// The instances are drawn with their zone colour: one per zone value, not
	// the one colour of the group, and the same as after a full conversion.
	expect(zone.drawnColours, context).toBe(4);
	expect(zone.cheap!.colours.every((colour) => colour.startsWith("i"))).toBe(
		true,
	);
	expectFrames(run.steps, ["zoneAgain"], context);
	for (const name of ["load", "zone", "layerHalf", "layerOff", "layerBack"])
		expectSameAsFull(at(name), context);
});

test("SS-10792 nested attributed nodes", async ({page}) => {
	test.setTimeout(300_000);
	const {origin, cdp, scene} = await openGpuScene(page, true);

	// The parents carry zone3 and load 0, the mesh nodes their own values:
	// the own data wins for the geometry.
	const run = await sequence(
		page,
		cdp,
		origin,
		[
			{name: "load", run: {key: "load"}, compare: true},
			{name: "zone", run: {key: "zone"}, compare: true},
		],
		"zone",
	);
	const context = summary({scene, ...run});
	console.log(context);
	const zone = run.steps.find((step) => step.name === "zone")!;
	// The cheap switches rebuild no world matrix. No window of this scene
	// multiplies matrices (the GPU test covers that counter), so only
	// `updateWorldMatrix` is checked.
	for (const step of run.steps)
		expect(step.counts.updateWorldMatrix, context).toBe(0);
	expectControl(run, context, false);
	// One colour per zone value of the children, not the parent's.
	expect(zone.drawnColours, context).toBe(4);
	for (const step of run.steps) expectSameAsFull(step, context);
	expectFrames(run.steps, [], context);
});

test("SS-10792 one geometry on several nodes", async ({page}) => {
	test.setTimeout(300_000);
	const {origin, cdp, scene} = await openGpuScene(page, false);

	// One GeometryData on several nodes, each with its own item data. With
	// GPU instancing off every node keeps its own clone of the mesh (see the
	// clone branch of `SceneTreeManager.updateData`), so each node must get
	// the material of its own values.
	const shared = await page.evaluate(async () => {
		const probe = (window as any).__probe;
		const SDV = (window as any).SDV;
		const s = (window as any).__s;
		const root = s.roots()[0];
		const geometry = s
			.meshNodes([root], true)[0]
			.data.find((data: any) => data instanceof SDV.GeometryData);
		const loads: number[] = [];
		for (let i = 0; i < 6; i++) {
			const node = new SDV.TreeNode(`shared${i}`);
			node.addData(geometry);
			const load = 1.25 * 5 * i + 0.6;
			loads.push(load);
			node.addData(
				new SDV.SDTFItemData("string", `shared${i}`, {
					zone: {typeHint: "string", value: `zone${i % 4}`},
					load: {typeHint: "double", value: load},
				}),
			);
			root.addChild(node);
		}
		probe.viewport.gpuInstancing.enabled = false;
		s.rebuildInstances = false;
		root.updateVersion();
		probe.viewport.update();
		await s.settle(3);
		// The engine reads the attributed nodes at its construction and on
		// session events only: nodes added later need a new engine. The old
		// engine never refreshed the added nodes. Before SS-10801 the test
		// passed only because every clone showed the original mesh's material
		// in the full pass (a bug SS-10801 fixes), which hid this.
		s.engine = new (
			window as any
		).SDVAttributeVisualization.AttributeVisualizationEngine(
			probe.viewport,
		);
		await s.reconvert("zone");
		return {nodes: loads.length};
	});
	expect(shared.nodes).toBe(6);

	const run = await sequence(
		page,
		cdp,
		origin,
		[
			{name: "load", run: {key: "load"}, compare: true},
			{name: "zone", run: {key: "zone"}, compare: true},
		],
		"zone",
	);
	const context = summary({scene, ...run});
	console.log(context);
	const load = run.steps.find((step) => step.name === "load")!;
	const zone = run.steps.find((step) => step.name === "zone")!;
	// Each shared node is drawn with its own zone (zone0 to zone3 over the
	// six), not with the last one injected. (Load values are not counted:
	// the 8-bit gradient draws close values with one colour.)
	const sharedColours = await page.evaluate(() => {
		const s = (window as any).__s;
		const colours = s.colours(s.roots());
		return s
			.meshNodes(s.roots())
			.map((node: any, i: number) =>
				node.name.startsWith("shared") ? colours[i] : undefined,
			)
			.filter((colour: string | undefined) => colour !== undefined);
	});
	expect(sharedColours.length, context).toBe(6);
	expect(new Set(sharedColours).size, context).toBe(4);
	expect(load.drawnColours, context).toBeGreaterThan(4);
	expect(zone.drawnColours, context).toBe(4);
	for (const step of run.steps) expectSameAsFull(step, context);
	expectFrames(run.steps, [], context);
});
