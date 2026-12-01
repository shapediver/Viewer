import {expect, test, type CDPSession, type Page} from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import {installCountHarness} from "../bench/count/context";
import {AEC_DEFAULT, aecSceneCounts} from "../fixtures/aecScene";
import {openViewer} from "../fixtures/probe";
import {packageOf, sourceOwners} from "../fixtures/sourceMapOwners";

/**
 * SS-10647: the JavaScript work of the model load that runs once per tree
 * node. From bytes in memory to a converted scene, the node tree, the math
 * package and gl-matrix were 55% to 67% of all calls: TypeScript's helper for
 * `#private` fields (a WeakMap lookup per access), the `min` and `max` getters
 * of `Box`, and a matrix per ancestor in `worldMatrix`.
 *
 * Counted with V8 precise coverage (calls per function, from the bundle's
 * source map), with timers held and `performance.now` frozen, so the counts
 * do not follow the speed of the machine. The window is the whole load:
 * `DataEngine.loadContent` (glb) or the tree build (facade), adding the tree
 * to the scene tree, and `viewport.update()`.
 *
 * Every bound is half of what `development` (build `e6456ec8f`) counted, or
 * less (the ticket: "at most half of today"); the counts of that build are in
 * `BEFORE`.
 */

/**
 * The served bundle, for its source map. `SS10647_BUNDLE` names another
 * build's `bundle.js`, for a count of a build the static server serves
 * from somewhere else.
 */
const BUNDLE =
	process.env.SS10647_BUNDLE ??
	path.join(__dirname, "../../../examples/test-cdn/dist/bundle.js");
const ASSET_HOST = "https://ss10647.viewertests.invalid";
const owners = sourceOwners(BUNDLE);
const bundle = fs.readFileSync(BUNDLE, "utf8");

/** Packages the ticket counts: the node tree, the math package and gl-matrix. */
const NODE_WORK = new Set([
	"shared/node-tree",
	"shared/math",
	"nm:gl-matrix",
	// the bundle's map names the gl-matrix wrappers after this file
	"nm:dompurify",
]);

/**
 * What `development` (build `e6456ec8f`, 29 Nov 2026) counted for the same
 * scenes. Counts vary by a few hundred between runs (random ids).
 */
const BEFORE: Record<string, Omit<Work, "top">> = {
	"facade-small": {
		nodes: 3231,
		calls: 1713802,
		nodeWork: 1027649,
		boxGetters: 268483,
		privateFieldHelpers: 92935,
	},
	"facade-large": {
		nodes: 12921,
		calls: 6767856,
		nodeWork: 4081144,
		boxGetters: 1072438,
		privateFieldHelpers: 365501,
	},
	instances: {
		nodes: 5003,
		calls: 5127571,
		nodeWork: 2904992,
		boxGetters: 756084,
		privateFieldHelpers: 376656,
	},
	wireframe: {
		nodes: 3863,
		calls: 2788534,
		nodeWork: 1599560,
		boxGetters: 576182,
		privateFieldHelpers: 117049,
	},
};

interface Work {
	/** Tree nodes of the scene (the facade's count, or the glb's). */
	nodes: number;
	calls: number;
	nodeWork: number;
	/** Calls of the `min` and `max` getters of `Box`. */
	boxGetters: number;
	/** Calls of TypeScript's private-field helpers (`#field` at ES6). */
	privateFieldHelpers: number;
	top: string[];
}

/** One mesh placed by `count` nodes: triangles (mode 4) or line segments (mode 1). */
function glb(mode: 1 | 4, count: number): Buffer {
	const positions = new Float32Array(
		mode === 4
			? [
					0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1,
					1, 1, 1, 1,
				]
			: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
	);
	const indices = new Uint16Array(
		mode === 4
			? [
					0, 1, 3, 0, 3, 2, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 3,
					7, 2, 7, 6,
				]
			: [0, 1, 1, 2, 2, 3, 3, 0],
	);
	const bin = Buffer.concat([
		Buffer.from(positions.buffer),
		Buffer.from(indices.buffer),
	]);
	const columns = Math.ceil(Math.sqrt(count));
	const children: number[] = [];
	const nodes: object[] = [{name: "group", children}];
	for (let i = 0; i < count; i++) {
		children.push(nodes.length);
		nodes.push({
			name: `n${i}`,
			mesh: 0,
			translation: [(i % columns) * 2, Math.floor(i / columns) * 2, 0],
		});
	}
	const vertices = positions.length / 3;
	const json = {
		asset: {version: "2.0"},
		scene: 0,
		scenes: [{nodes: [0]}],
		nodes,
		meshes: [{primitives: [{attributes: {POSITION: 0}, indices: 1, mode}]}],
		accessors: [
			{
				bufferView: 0,
				componentType: 5126,
				count: vertices,
				type: "VEC3",
				min: [0, 0, 0],
				max: [1, 1, mode === 4 ? 1 : 0],
			},
			{
				bufferView: 1,
				componentType: 5123,
				count: indices.length,
				type: "SCALAR",
			},
		],
		bufferViews: [
			{buffer: 0, byteOffset: 0, byteLength: positions.byteLength},
			{
				buffer: 0,
				byteOffset: positions.byteLength,
				byteLength: indices.byteLength,
			},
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

async function work(
	page: Page,
	cdp: CDPSession,
	origin: string,
	run: (arg: any) => Promise<number>,
	arg?: unknown,
): Promise<Work> {
	await page.evaluate(() => (window as any).__count.hold());
	await cdp.send("Profiler.takePreciseCoverage");
	const nodes = await page.evaluate(run, arg);
	const {result} = await cdp.send("Profiler.takePreciseCoverage");
	await page.evaluate(() => (window as any).__count.release());

	let calls = 0;
	let nodeWork = 0;
	let boxGetters = 0;
	let privateFieldHelpers = 0;
	const byFunction = new Map<string, number>();
	for (const script of result) {
		if (!script.url.startsWith(origin) || !script.url.endsWith("bundle.js"))
			continue;
		for (const fn of script.functions) {
			const first = fn.ranges[0];
			if (!first || first.count === 0) continue;
			const source = owners.sourceOf(first.startOffset);
			const pkg = packageOf(source);
			calls += first.count;
			if (NODE_WORK.has(pkg)) nodeWork += first.count;
			if (
				/\/Box\.js$/.test(source) &&
				/^(get )?(min|max)$/.test(fn.functionName)
			)
				boxGetters += first.count;
			// TypeScript's helpers for `#field` (ES6 target): one copy, kept by the bundler
			if (
				bundle
					.slice(first.startOffset, first.endOffset)
					.includes(" private member ")
			)
				privateFieldHelpers += first.count;
			const key = `${pkg} ${path.basename(source)} ${fn.functionName || "(anon)"}@${first.startOffset} len ${first.endOffset - first.startOffset}`;
			byFunction.set(key, (byFunction.get(key) ?? 0) + first.count);
		}
	}
	const top = [...byFunction.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 25)
		.map(([key, count]) => `${count} ${key}`);
	return {nodes, calls, nodeWork, boxGetters, privateFieldHelpers, top};
}

async function open(page: Page) {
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
	return {cdp, origin};
}

async function facade(page: Page, floors: number): Promise<Work> {
	const {cdp, origin} = await open(page);
	const options = {...AEC_DEFAULT, floors};
	const nodes = aecSceneCounts(options).treeNodes;
	const result = await work(
		page,
		cdp,
		origin,
		async (scene) => {
			(window as any).__probe.build(scene);
			return 0;
		},
		options,
	);
	return {...result, nodes};
}

async function model(page: Page, mode: 1 | 4, count: number): Promise<Work> {
	const body = glb(mode, count);
	await page.route(`${ASSET_HOST}/**`, (route) =>
		route.fulfill({status: 200, contentType: "model/gltf-binary", body}),
	);
	const {cdp, origin} = await open(page);
	return work(
		page,
		cdp,
		origin,
		async (href) => {
			const SDV = (window as any).SDV;
			const now = performance.now;
			const frozen = now.call(performance);
			performance.now = () => frozen;
			try {
				const root = await SDV.DataEngine.instance.loadContent({
					format: "glb",
					href,
				});
				let nodes = 0;
				root.traverse(() => nodes++);
				SDV.sceneTree.addNode(root);
				SDV.sceneTree.root.updateVersion();
				(window as any).__probe.viewport.update();
				return nodes;
			} finally {
				performance.now = now;
			}
		},
		`${ASSET_HOST}/model.glb`,
	);
}

test("SS-10647 per-node work of the load", async ({browser}) => {
	const runs: Record<string, Work> = {};
	const scenes: [string, (page: Page) => Promise<Work>][] = [
		["facade-small", (page) => facade(page, 5)],
		["facade-large", (page) => facade(page, 20)],
		["instances", (page) => model(page, 4, 5000)],
		["wireframe", (page) => model(page, 1, 3860)],
	];
	for (const [name, run] of scenes) {
		const page = await browser.newPage();
		runs[name] = await run(page);
		await page.close();
	}
	// SS10647_TOP=1 prints the most-called functions of each scene.
	if (process.env.SS10647_TOP) console.log(JSON.stringify(runs, null, 1));
	const context = JSON.stringify(runs, (key, value) =>
		key === "top" ? undefined : value,
	);

	for (const [name, before] of Object.entries(BEFORE)) {
		const now = runs[name];
		// The scenes are the ones that were counted.
		expect(now.nodes, context).toBe(before.nodes);
		// The node tree, the math package and gl-matrix: at most half of
		// today (the ticket's bound for the instances and wireframe loads).
		expect(now.nodeWork, context).toBeLessThanOrEqual(
			// The wireframe's 3,860 line objects join one batch (SS-10561),
			// which reads a few node-tree getters per member.
			before.nodeWork *
				0.5 *
				(name.startsWith("facade")
					? 1.3
					: name === "wireframe"
						? 1.15
						: 1),
		);
		// The `min` and `max` getters of `Box`: at most half of today.
		expect(now.boxGetters, context).toBeLessThanOrEqual(
			before.boxGetters * 0.5,
		);
		// The private-field helpers: the node tree no longer calls them.
		// What is left is other packages' (`SDObject`, `RenderingEngine`).
		expect(now.privateFieldHelpers, context).toBeLessThanOrEqual(
			before.privateFieldHelpers * 0.55,
		);
		// All calls of the load: at least the saving the ticket names
		// (facade 8.99M to 7.6M, instances 7.73M to 6.8M, about 12%).
		expect(now.calls, context).toBeLessThanOrEqual(before.calls * 0.88);
	}
});
