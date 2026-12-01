import {expect, type Page} from "@playwright/test";
import {syntheticGlb} from "../syntheticGlb";
import {open, test} from "./harness";

/**
 * SS-10633: a computation costs the outputs that changed, not the session.
 *
 * The real session engine runs against a fake geometry backend (`page.route`
 * on the model view URL): a session of N outputs of the same size, one
 * parameter that changes only `output1`. Counted from the `customize` call
 * until the viewport has the result:
 *
 * - the versions the tree creates,
 * - the nodes of the scene change report and its removed ids,
 * - the converted-object callbacks of the nodes of unchanged outputs.
 *
 * Each is the same on a session of 6 and one of 30 outputs. The session node
 * keeps its object and id, the unchanged outputs keep their nodes and
 * versions, and the session callback gets a detached `oldNode` with what was
 * replaced. No pixels, no timing.
 */

const BACKEND = "https://fake-geometry-backend.viewertests.invalid";
const FILES = "https://fake-geometry-files.viewertests.invalid";
/** Nodes of the glb of each output: a group per mesh and its instance. */
const MESHES_PER_OUTPUT = 10;

/** Routes the fake backend of a session with `outputCount` outputs. */
async function fakeBackend(
	page: Page,
	outputCount: number,
	meshes = MESHES_PER_OUTPUT,
) {
	const glb = syntheticGlb({
		meshes,
		instancesPerMesh: 1,
		gridSize: 3,
		jitter: true,
	});
	await page.route(`${FILES}/**`, (route) =>
		route.fulfill({
			status: 200,
			contentType: "model/gltf-binary",
			body: glb,
		}),
	);

	const outputs = (version: number) => {
		const result: Record<string, unknown> = {};
		for (let i = 0; i < outputCount; i++) {
			const id = `output${i}`;
			// only output1 changes with the parameter
			const v = i === 1 ? version : 0;
			result[id] = {
				id,
				name: id,
				version: `${id}-v${v}`,
				dependency: [],
				hidden: false,
				order: i,
				content: [
					{
						format: "glb",
						contentType: "model/gltf-binary",
						href: `${FILES}/${id}-v${v}.glb`,
					},
				],
			};
		}
		return result;
	};
	const response = (version: number) => ({
		version: "2.0",
		sessionId: "fake-session",
		model: {id: "fake-model", name: "fake", stat: "confirmed"},
		parameters: {
			p: {
				id: "p",
				name: "p",
				type: "Int",
				defval: "0",
				value: String(version),
				min: 0,
				max: 1000,
				decimalplaces: 0,
				hidden: false,
				order: 0,
			},
		},
		outputs: outputs(version),
		actions: [{name: "customize"}, {name: "export"}],
		exports: {},
		viewer: {config: {}},
	});

	await page.route(`${BACKEND}/api/v2/ticket/**`, (route) =>
		route.fulfill({json: response(0)}),
	);
	await page.route(`${BACKEND}/api/v2/session/*/output`, (route) => {
		const body = route.request().postDataJSON() ?? {};
		route.fulfill({json: response(Number(body.p ?? 0))});
	});
	await page.route(`${BACKEND}/api/v2/session/*/close`, (route) =>
		route.fulfill({json: {version: "2.0"}}),
	);
}

/** Runs in the page: the session, the viewport, and the counters. */
function installSession() {
	const SDV = (window as any).SDV;
	const state = {
		sceneChangeNodes: 0,
		removedNodeIds: 0,
		viewportUpdates: 0,
		converted: 0,
		convertedNodeIds: new Set<string>(),
		callbackNewNode: null as any,
		callbackOldNode: null as any,
		outputCallbacks: [] as string[],
	};
	const versions = () =>
		(globalThis as any)[Symbol.for("shapediver.viewer.treeVersion")]?.n ??
		0;
	const countNodes = (node: any) => {
		let n = 0;
		node.traverse(() => n++);
		return n;
	};

	SDV.addListener(SDV.EVENTTYPE.VIEWPORT.VIEWPORT_UPDATED, (event: any) => {
		state.viewportUpdates++;
		state.sceneChangeNodes = event.sceneChanges?.nodes.length ?? -1;
		state.removedNodeIds = event.sceneChanges?.removedNodeIds.length ?? -1;
	});

	async function create() {
		await (window as any).__perf.create();
		const session = await SDV.createSession({
			id: "fake",
			ticket: "fake-ticket",
			modelViewUrl: "https://fake-geometry-backend.viewertests.invalid",
		});
		(window as any).__session = session;
		// let the first scene update finish
		await new Promise((resolve) => setTimeout(resolve, 200));
		(window as any).__perf.viewport.update();
		await (window as any).__perf.nextFrame();
		return {
			nodes: countNodes(session.node),
			outputNodes: session.node.children.length,
		};
	}

	/** Takes a snapshot of the identities before a computation. */
	function snapshot() {
		const session = (window as any).__session;
		const before = {
			node: session.node,
			id: session.node.id,
			children: [...session.node.children],
			versions: session.node.children.map((c: any) => c.version),
			childCount: session.node.children.length,
		};
		(window as any).__before = before;
		// the converted-object callbacks of every node that is not output1
		session.node.children.forEach((child: any, i: number) => {
			if (i === 1) return;
			child.traverse((node: any) => {
				node.updateCallbackConvertedObject = () => {
					state.converted++;
					state.convertedNodeIds.add(node.id);
				};
			});
		});
		session.updateCallback = (newNode: any, oldNode: any) => {
			state.callbackNewNode = newNode;
			state.callbackOldNode = oldNode;
		};
		session.getOutputByName("output1")[0].updateCallback = (
			newNode: any,
			oldNode: any,
		) => {
			state.outputCallbacks.push(
				`${newNode?.name}/${oldNode?.name}/${newNode !== oldNode}`,
			);
		};
	}

	/** The computation: parameter p changes, only output1 gets a new version. */
	async function compute(value: number) {
		const session = (window as any).__session;
		snapshot();
		const before = versions();
		state.sceneChangeNodes = 0;
		state.removedNodeIds = 0;
		state.converted = 0;
		state.viewportUpdates = 0;
		state.outputCallbacks = [];
		const returned = await session.customize({p: value}, false, true);
		const after = versions();
		const b = (window as any).__before;
		const newOutputNodes = countNodes(
			session.getOutputByName("output1")[0].node,
		);
		return {
			versionsCreated: after - before,
			sceneChangeNodes: state.sceneChangeNodes,
			removedNodeIds: state.removedNodeIds,
			converted: state.converted,
			viewportUpdates: state.viewportUpdates,
			newOutputNodes,
			sameSessionNode: session.node === b.node && returned === b.node,
			sameId: session.node.id === b.id,
			sameChildren: session.node.children.every(
				(c: any, i: number) => i === 1 || c === b.children[i],
			),
			sameVersions: session.node.children.every(
				(c: any, i: number) => i === 1 || c.version === b.versions[i],
			),
			newOutput1: session.node.children[1] !== b.children[1],
			output1IsOutputNode:
				session.getOutputByName("output1")[0].node ===
				session.node.children[1],
			childCount: session.node.children.length === b.childCount,
			callbackNewIsSession: state.callbackNewNode === session.node,
			callbackOldIsDetached:
				state.callbackOldNode !== null &&
				state.callbackOldNode !== session.node &&
				state.callbackOldNode.children.length === 1 &&
				state.callbackOldNode.children[0] === b.children[1],
			outputCallbacks: state.outputCallbacks.slice(),
		};
	}

	(window as any).__ss10633 = {create, compute};
}

async function run(page: Page, outputCount: number, meshes?: number) {
	await fakeBackend(page, outputCount, meshes);
	await open(page);
	await page.evaluate(installSession);
	await page.evaluate(() => (window as any).__perf.create());
	return {
		session: await page.evaluate(() => (window as any).__ss10633.create()),
		compute: (value: number) =>
			page.evaluate((v) => (window as any).__ss10633.compute(v), value),
	};
}

test("SS-10633 a computation costs the output that changed, not the session", async ({
	browser,
}) => {
	const results: Record<string, any> = {};
	for (const [label, count] of [
		["small", 6],
		["large", 30],
	] as const) {
		const context = await browser.newContext();
		const page = await context.newPage();
		const r = await run(page, count);
		results[label] = {session: r.session, first: await r.compute(1)};
		// a second computation: the same cost
		results[label].second = await r.compute(2);
		await context.close();
	}
	const text = JSON.stringify(results);
	for (const label of ["small", "large"]) {
		for (const key of ["first", "second"]) {
			const r = results[label][key];
			// the session node and the unchanged outputs stay
			expect(r.sameSessionNode, text).toBe(true);
			expect(r.sameId, text).toBe(true);
			expect(r.sameChildren, text).toBe(true);
			expect(r.sameVersions, text).toBe(true);
			expect(r.newOutput1, text).toBe(true);
			expect(r.output1IsOutputNode, text).toBe(true);
			expect(r.childCount, text).toBe(true);
			// the callbacks
			expect(r.callbackNewIsSession, text).toBe(true);
			expect(r.callbackOldIsDetached, text).toBe(true);
			expect(r.outputCallbacks, text).toEqual(["output1/output1/true"]);
			// the unchanged outputs are not converted again
			expect(r.converted, text).toBe(0);
		}
	}
	// the cost does not depend on the session size
	for (const key of ["first", "second"]) {
		const small = results.small[key];
		const large = results.large[key];
		expect(large.versionsCreated, text).toBe(small.versionsCreated);
		expect(large.sceneChangeNodes, text).toBe(small.sceneChangeNodes);
		expect(large.removedNodeIds, text).toBe(small.removedNodeIds);
		// the new output's nodes, the session node and the root
		expect(small.sceneChangeNodes, text).toBe(small.newOutputNodes + 2);
		// the old output's nodes
		expect(small.removedNodeIds, text).toBe(small.newOutputNodes);
		expect(small.viewportUpdates, text).toBeGreaterThan(0);
	}
});

/** Runs in the page: sdTF attributes on the outputs, the engine, the counters. */
function installAttributes() {
	const SDV = (window as any).SDV;
	const AV = (window as any).SDVAttributeVisualization;
	const session = (window as any).__session;
	const viewport = (window as any).__perf.viewport;

	/** A number on every drawn item of the output, and the overview of it. */
	function addAttributes(output: any, low: number, high: number) {
		const items: any[] = [];
		output.traverse((node: any) => {
			if (node.data.some((d: any) => d instanceof SDV.GeometryData))
				items.push(node);
		});
		items.forEach((node, i) => {
			const value =
				low + ((high - low) * i) / Math.max(1, items.length - 1);
			node.addData(
				new SDV.SDTFItemData("Object", null, {
					height: {typeHint: SDV.SDTF_TYPEHINT.DOUBLE, value},
					layer: {typeHint: SDV.SDTF_TYPEHINT.STRING, value: "L"},
				}),
			);
		});
		output.addData(
			new SDV.SDTFOverviewData({
				height: [
					{
						typeHint: SDV.SDTF_TYPEHINT.DOUBLE,
						count: items.length,
						min: low,
						max: high,
					},
				],
				layer: [
					{
						typeHint: SDV.SDTF_TYPEHINT.STRING,
						count: items.length,
						values: ["L"],
						countForValue: [items.length],
					},
				],
			}),
		);
		return items.length;
	}

	// Counts the calls of the callback the engine sets on the viewport.
	const state = {visualizeCalls: 0, dataReads: 0, listeners: 0};
	let proto = Object.getPrototypeOf(viewport);
	while (
		proto &&
		!Object.getOwnPropertyDescriptor(proto, "visualizeAttributes")
	)
		proto = Object.getPrototypeOf(proto);
	const descriptor = Object.getOwnPropertyDescriptor(
		proto,
		"visualizeAttributes",
	)!;
	Object.defineProperty(viewport, "visualizeAttributes", {
		configurable: true,
		get() {
			return descriptor.get!.call(this);
		},
		set(callback: any) {
			descriptor.set!.call(
				this,
				callback
					? (...args: any[]) => {
							state.visualizeCalls++;
							return callback(...args);
						}
					: callback,
			);
		},
	});
	// Counts the reads of the data of a node.
	let nodeProto = Object.getPrototypeOf(session.node);
	while (nodeProto && !Object.getOwnPropertyDescriptor(nodeProto, "data"))
		nodeProto = Object.getPrototypeOf(nodeProto);
	const dataDescriptor = Object.getOwnPropertyDescriptor(nodeProto, "data")!;
	Object.defineProperty(nodeProto, "data", {
		configurable: true,
		get() {
			state.dataReads++;
			return dataDescriptor.get!.call(this);
		},
		set: dataDescriptor.set,
	});

	let items = 0;
	async function start() {
		session.node.children.forEach((output: any) => {
			items += addAttributes(output, 0, 10);
		});
		session.node.updateVersion();
		viewport.type = SDV.RENDERER_TYPE.ATTRIBUTES;
		const engine = new AV.AttributeVisualizationEngine(viewport);
		engine.updateAttributes([
			{
				key: "height",
				type: SDV.SDTF_TYPEHINT.DOUBLE,
				visualization: AV.ATTRIBUTE_VISUALIZATION.GREEN_WHITE_RED,
			},
		]);
		engine.addListener(() => state.listeners++);
		(window as any).__engine = engine;
		viewport.update();
		await (window as any).__perf.nextFrame();
		return items;
	}

	async function compute(value: number, low: number, high: number) {
		const engine = (window as any).__engine;
		const output = session.getOutputByName("output1")[0];
		let added = 0;
		output.updateCallback = (newNode: any) => {
			added = addAttributes(newNode, low, high);
		};
		const overview = engine.overview;
		state.visualizeCalls = 0;
		state.dataReads = 0;
		state.listeners = 0;
		// The callback of the output adds the attributes before the session
		// is customized (not with waitForViewportUpdate).
		await session.customize({p: value}, false, false);
		await new Promise<void>((resolve) => {
			const token = SDV.addListener(
				SDV.EVENTTYPE.VIEWPORT.VIEWPORT_UPDATED,
				() => {
					SDV.removeListener(token);
					resolve();
				},
			);
		});
		await (window as any).__perf.nextFrame();
		return {
			added,
			visualizeCalls: state.visualizeCalls,
			dataReads: state.dataReads,
			listeners: state.listeners,
			sameOverview: engine.overview === overview,
			overviewMin: engine.overview.height?.[0]?.min,
			overviewMax: engine.overview.height?.[0]?.max,
			layers: Object.keys(engine.layers),
		};
	}

	(window as any).__ss10633Attributes = {start, compute};
}

test("SS-10633 the attribute visualization reads the outputs that changed", async ({
	browser,
}) => {
	test.setTimeout(600_000);
	const results: Record<string, any> = {};
	for (const [label, count] of [
		["small", 3],
		["large", 6],
	] as const) {
		const context = await browser.newContext();
		const page = await context.newPage();
		// small outputs: the visualization of every item is slow on software
		const r = await run(page, count, 2);
		await page.evaluate(installAttributes);
		const items = await page.evaluate(() =>
			(window as any).__ss10633Attributes.start(),
		);
		// the first computation settles the attribute materials of the items
		await page.evaluate(() =>
			(window as any).__ss10633Attributes.compute(1, 0, 10),
		);
		// the value range of the new output stays inside the old one
		const inside = await page.evaluate(() =>
			(window as any).__ss10633Attributes.compute(2, 2, 8),
		);
		// the new output extends the range of the shown attribute
		const outside = await page.evaluate(() =>
			(window as any).__ss10633Attributes.compute(3, 0, 50),
		);
		results[label] = {items, inside, outside, nodes: r.session.nodes};
		await context.close();
	}
	const text = JSON.stringify(results);
	const small = results.small;
	const large = results.large;
	// the range stays: only what changed is read and converted
	expect(small.inside.sameOverview, text).toBe(true);
	expect(small.inside.listeners, text).toBe(1);
	expect(large.inside.dataReads, text).toBe(small.inside.dataReads);
	expect(large.inside.visualizeCalls, text).toBe(small.inside.visualizeCalls);
	expect(small.inside.visualizeCalls, text).toBeLessThanOrEqual(
		small.inside.added * 2,
	);
	// the range grows: the overview is new and every item is coloured again
	expect(small.outside.sameOverview, text).toBe(false);
	expect(small.outside.overviewMax, text).toBe(50);
	expect(small.outside.listeners, text).toBe(1);
	expect(small.outside.visualizeCalls, text).toBeGreaterThanOrEqual(
		small.items,
	);
	expect(large.outside.visualizeCalls, text).toBeGreaterThanOrEqual(
		large.items,
	);
	expect(large.outside.visualizeCalls, text).toBeGreaterThan(
		small.outside.visualizeCalls,
	);
});
