import {expect, type Page, type Request} from "@playwright/test";
import {installBatchRebuild} from "../fixtures/counters/batchRebuild";
import {syntheticGlb} from "../syntheticGlb";
import {syntheticSdtf} from "../syntheticSdtf";
import {open, test} from "./harness";

/**
 * SS-10791: loading the sdTF of a session late adds its data to the nodes
 * that are there. It does not merge a second tree into a new `content_array`
 * node, so nothing of the output is converted again.
 *
 * The real session engine runs against a fake geometry backend (`page.route`
 * on the model view URL): one output with a glb and an sdTF, the sdTF a
 * chunk named like the glb's root node with one item per mesh group. The
 * session starts with `loadSdtf: false`; then `loadSdtf = true`. Asserted
 * for the delayed load:
 *
 * - the only requests are the sdTF file (HEAD and GET),
 * - the node objects and ids of the session subtree are the same before and
 *   after, a marker data on a node is still there, no `content_array` node
 *   exists, the names of the tree are the same,
 * - each item node has one `SDTFItemData` with its attributes, the scene node
 *   has the overview, and a session with `loadSdtf: true` from the start has
 *   the same tree and data,
 * - the load event fires exactly once, no `OUTPUT_UPDATED` event, no
 *   converted-object callback of a node, no new shader program, no batch
 *   rebuild,
 * - the reads of `children` and `name` of tree nodes and the new tree versions
 *   are linear in the number of items (100 and 400 items),
 * - the attribute visualization engine shows the new attribute afterwards: the
 *   items are recoloured by their value (one colour per item instead of one
 *   for all).
 *
 * No pixels, no timing.
 */

const BACKEND = "https://fake-sdtf-backend.viewertests.invalid";
const FILES = "https://fake-sdtf-files.viewertests.invalid";
const CHUNK = "chunk";

/** Routes the fake backend of a session with one glb and one sdTF output. */
async function fakeBackend(page: Page, items: number) {
	const glb = syntheticGlb({
		meshes: items,
		instancesPerMesh: 1,
		gridSize: 2,
		jitter: true,
		rootName: CHUNK,
	});
	const sdtf = syntheticSdtf({chunkName: CHUNK, items});
	const headers = {"access-control-allow-origin": "*"};
	// files whose requests wait until the test releases them
	const holds = new Map<
		string,
		{promise: Promise<void>; release: () => void}
	>();
	const hold = (file: string) => {
		let release!: () => void;
		const promise = new Promise<void>((resolve) => (release = resolve));
		holds.set(file, {promise, release});
		return release;
	};
	await page.route(`${FILES}/**`, async (route) => {
		const url = route.request().url();
		await holds.get(url.split("/").pop()!)?.promise;
		const sdtfFile = url.endsWith(".sdtf");
		return route.fulfill({
			status: 200,
			headers,
			contentType: sdtfFile ? "model/vnd.sdtf" : "model/gltf-binary",
			body: sdtfFile ? sdtf : glb,
		});
	});

	// the parameter `p` is the version of the output: version 0 keeps the
	// names `output0.glb` and `output0.sdtf`, version n has `output0-vn.*`
	const response = (v: number) => {
		const file = v === 0 ? "output0" : `output0-v${v}`;
		return {
			version: "2.0",
			sessionId: "fake-session",
			model: {id: "fake-model", name: "fake", stat: "confirmed"},
			parameters: {
				p: {
					id: "p",
					name: "p",
					type: "Int",
					defval: "0",
					value: String(v),
					min: 0,
					max: 1000,
					decimalplaces: 0,
					hidden: false,
					order: 0,
				},
			},
			outputs: {
				output0: {
					id: "output0",
					name: "output0",
					version: `output0-v${v}`,
					dependency: [],
					hidden: false,
					order: 0,
					content: [
						{
							format: "glb",
							contentType: "model/gltf-binary",
							href: `${FILES}/${file}.glb`,
						},
						{
							format: "sdtf",
							contentType: "model/vnd.sdtf",
							href: `${FILES}/${file}.sdtf`,
						},
					],
				},
			},
			actions: [{name: "customize"}, {name: "export"}],
			exports: {},
			viewer: {config: {}},
		};
	};
	await page.route(`${BACKEND}/api/v2/ticket/**`, (route) =>
		route.fulfill({json: response(0)}),
	);
	await page.route(`${BACKEND}/api/v2/session/*/output`, (route) => {
		const body = route.request().postDataJSON() ?? {};
		return route.fulfill({json: response(Number(body.p ?? 0))});
	});
	await page.route(`${BACKEND}/api/v2/session/*/close`, (route) =>
		route.fulfill({json: {version: "2.0"}}),
	);
	return {hold};
}

/** Runs in the page: the session, a snapshot of it, the delayed load. */
function installSession() {
	const SDV = (window as any).SDV;
	const AV = (window as any).SDVAttributeVisualization;
	const perf = (window as any).__perf;
	const versions = () =>
		(globalThis as any)[Symbol.for("shapediver.viewer.treeVersion")]?.n ??
		0;

	/** The number of distinct colours of the meshes, without the white ones. */
	const meshColors = () => {
		const colors = new Set<string>();
		(window as any).__probe.scene.traverse((o: any) => {
			const hex = o.isMesh && o.material?.color?.getHexString?.();
			if (hex && hex !== "ffffff") colors.add(hex);
		});
		return colors.size;
	};

	/** All nodes of the session subtree. */
	const nodesOf = (root: any) => {
		const nodes: any[] = [];
		root.traverse((node: any) => nodes.push(node));
		return nodes;
	};
	/** names and the kinds of data of every node, in tree order */
	const signature = (root: any) => {
		const lines: string[] = [];
		const walk = (node: any, depth: number) => {
			const kinds = node.data
				.filter((d: any) => !d.__marker)
				.map((d: any) => d.constructor?.name ?? "?")
				.join(",");
			lines.push(`${depth}:${node.name}:${kinds}`);
			node.children.forEach((c: any) => walk(c, depth + 1));
		};
		walk(root, 0);
		return lines;
	};

	/** The number of sdTF item data in the subtree. */
	const itemCount = (root: any) =>
		nodesOf(root).reduce(
			(n: number, node: any) =>
				n +
				node.data.filter((d: any) => d instanceof SDV.SDTFItemData)
					.length,
			0,
		);

	/** The number of meshes of the most common colour (items without data). */
	const colouredMeshes = () => {
		const counts: Record<string, number> = {};
		(window as any).__probe.scene.traverse((o: any) => {
			const hex = o.isMesh && o.material?.color?.getHexString?.();
			if (hex) counts[hex] = (counts[hex] ?? 0) + 1;
		});
		return counts;
	};

	/** The attribute visualization engine of the viewport, showing `height`. */
	async function startEngine() {
		perf.viewport.type = SDV.RENDERER_TYPE.ATTRIBUTES;
		const engine = new AV.AttributeVisualizationEngine(perf.viewport);
		engine.updateAttributes([
			{
				key: "height",
				type: SDV.SDTF_TYPEHINT.DOUBLE,
				visualization: AV.ATTRIBUTE_VISUALIZATION.GREEN_WHITE_RED,
			},
		]);
		perf.viewport.update();
		await perf.nextFrame();
		(window as any).__engine = engine;
		return engine;
	}

	/** Watches the session: its output node now, the load events. */
	function watch() {
		const session = (window as any).__session;
		const state = {
			old: session.node.children[0],
			loaded: 0,
			custom: undefined as Promise<unknown> | undefined,
		};
		SDV.addListener(
			SDV.EVENTTYPE.SESSION.SESSION_SDTF_DELAYED_LOADED,
			() => {
				state.loaded++;
			},
		);
		(window as any).__watch = state;
	}

	/** Starts a computation: the parameter `p` is the version of the output. */
	function startCustomize(value: number) {
		const session = (window as any).__session;
		(window as any).__watch.custom = session.customize(
			{p: value},
			false,
			true,
		);
	}

	/** Waits for the computation and the load event, then reports. */
	async function settled(expectEvent: boolean) {
		const session = (window as any).__session;
		const state = (window as any).__watch;
		await state.custom;
		for (let i = 0; i < 100 && expectEvent && state.loaded === 0; i++)
			await new Promise((resolve) => setTimeout(resolve, 50));
		perf.viewport.update();
		await perf.nextFrame();
		await new Promise((resolve) => setTimeout(resolve, 300));
		const node = session.node.children[0];
		return {
			replaced: node !== state.old,
			itemsOld: itemCount(state.old),
			itemsNew: itemCount(node),
			newScene: node.children[0]?.children[0]?.data.some(
				(d: any) => d instanceof SDV.SDTFOverviewData,
			),
			loadedEvents: state.loaded,
			state: describe(),
		};
	}

	async function create(loadSdtf: boolean, withEngine: boolean) {
		await perf.create();
		const session = await SDV.createSession({
			id: "fake",
			ticket: "fake-ticket",
			modelViewUrl: "https://fake-sdtf-backend.viewertests.invalid",
			loadSdtf,
		});
		(window as any).__session = session;
		// let the first scene update finish
		await new Promise((resolve) => setTimeout(resolve, 200));
		perf.viewport.update();
		await perf.nextFrame();
		// the batch rebuild counter of the probe fixtures, on this viewport
		const core = perf.viewport.threeJsCoreObjects;
		(window as any).__probe = {
			counters: {},
			scene: core.scene,
			renderer: core.renderer,
		};
		(window as any).__installBatchRebuild?.();
		(window as any).__probe.counters.batchRebuild?.attach();
		const engine = withEngine && AV ? await startEngine() : undefined;
		const batchRoot = core.scene.getObjectByName("materialBatchRoot");
		return {
			engineAvailable: Boolean(AV?.AttributeVisualizationEngine),
			nodes: nodesOf(session.node).length,
			// the batch counter needs the batch root to exist
			batchRoot: Boolean(batchRoot),
			batchRootChildren: batchRoot?.children.length ?? 0,
			colorsBefore: meshColors(),
			overviewBefore: engine ? (engine.overview.height ?? null) : "none",
		};
	}

	/** The state to compare: the tree, its data, the item data. */
	function describe() {
		const session = (window as any).__session;
		const nodes = nodesOf(session.node);
		const scene = session.node.children[0]?.children[0]?.children[0];
		const itemNodes = nodes.filter((n: any) =>
			n.data.some((d: any) => d instanceof SDV.SDTFItemData),
		);
		return {
			signature: signature(session.node),
			itemNodes: itemNodes.length,
			itemDataCount: nodes.reduce(
				(n: number, node: any) =>
					n +
					node.data.filter((d: any) => d instanceof SDV.SDTFItemData)
						.length,
				0,
			),
			// the first item data of the first item node
			firstItem: itemNodes[0]
				? {
						name: itemNodes[0].name,
						height: itemNodes[0].data.find(
							(d: any) => d instanceof SDV.SDTFItemData,
						).attributes?.height?.value,
						layer: itemNodes[0].data.find(
							(d: any) => d instanceof SDV.SDTFItemData,
						).attributes?.layer?.value,
					}
				: null,
			overviewNodes: nodes
				.filter((n: any) =>
					n.data.some((d: any) => d instanceof SDV.SDTFOverviewData),
				)
				.map((n: any) => n.name),
			sceneName: scene?.name,
			sceneHasOverview: Boolean(
				scene?.data.some((d: any) => d instanceof SDV.SDTFOverviewData),
			),
			sceneOverviewHeight: scene?.data.find(
				(d: any) => d instanceof SDV.SDTFOverviewData,
			)?.overview?.height?.[0]?.count,
			contentArray: nodes.filter((n: any) => n.name === "content_array")
				.length,
			outputChildNames: session.node.children[0]?.children.map(
				(c: any) => c.name,
			),
		};
	}

	/** The delayed load, counted. */
	async function late() {
		const session = (window as any).__session;
		const before = nodesOf(session.node);
		const ids = before.map((n: any) => n.id);
		const marked = before[Math.min(5, before.length - 1)];
		const marker = new SDV.SDTFAttributesData();
		(marker as any).__marker = true;
		marked.data.push(marker);

		// counters
		let converted = 0;
		before.forEach((node: any) => {
			node.updateCallbackConvertedObject = () => converted++;
		});
		const programs = () => perf.renderer.info.programs?.length ?? 0;
		const programsBefore = programs();
		const rebuild = (window as any).__probe.counters.batchRebuild;
		rebuild?.reset();
		const versionsBefore = versions();
		let reads = 0;
		const patch = (property: string) => {
			let proto = Object.getPrototypeOf(session.node);
			while (proto && !Object.getOwnPropertyDescriptor(proto, property))
				proto = Object.getPrototypeOf(proto);
			const d = Object.getOwnPropertyDescriptor(proto, property)!;
			Object.defineProperty(proto, property, {
				configurable: true,
				get() {
					reads++;
					return d.get!.call(this);
				},
				set: d.set,
			});
			return () => Object.defineProperty(proto, property, d);
		};
		const restore = [patch("children"), patch("name")];
		const engine = (window as any).__engine;
		const overviewBefore = engine?.overview;

		// persistent listeners: they also count a second event
		let loadedEvents = 0;
		let outputUpdatedEvents = 0;
		const tokens: string[] = [];
		const loaded = new Promise<void>((resolve) => {
			tokens.push(
				SDV.addListener(
					SDV.EVENTTYPE.SESSION.SESSION_SDTF_DELAYED_LOADED,
					() => {
						loadedEvents++;
						resolve();
					},
				),
			);
		});
		tokens.push(
			SDV.addListener(SDV.EVENTTYPE.OUTPUT.OUTPUT_UPDATED, () => {
				outputUpdatedEvents++;
			}),
		);
		// the update callback of the output (App Builder puts node data there)
		let outputCallbacks = 0;
		session.getOutputByName("output0")[0].updateCallback = () => {
			outputCallbacks++;
		};
		session.loadSdtf = true;
		await loaded;
		// the reads of the attach, before the engine and the frames read
		const readsDuringLoad = reads;
		restore.forEach((r) => r());
		for (let i = 0; i < 2; i++) {
			perf.viewport.update();
			await perf.nextFrame();
		}
		// the engine reads the data after the event, give it a moment
		await new Promise((resolve) => setTimeout(resolve, 300));
		tokens.forEach((t) => SDV.removeListener(t));

		const after = nodesOf(session.node);
		const overviewAfter = engine?.overview;
		return {
			sameNodes:
				after.length === before.length &&
				after.every((n: any, i: number) => n === before[i]),
			sameIds: after.every((n: any, i: number) => n.id === ids[i]),
			markerKept: marked.data.includes(marker),
			loadedEvents,
			outputUpdatedEvents,
			outputCallbacks,
			colorsAfter: meshColors(),
			converted,
			newPrograms: programs() - programsBefore,
			newVersions: versions() - versionsBefore,
			batchRebuilds: rebuild?.read().calls ?? -1,
			reads: readsDuringLoad,
			overviewAfter: engine
				? (overviewAfter.height?.[0]?.count ?? null)
				: "none",
			overviewReplaced: engine ? overviewAfter !== overviewBefore : false,
			state: describe(),
		};
	}

	/**
	 * Two sessions of the same model and the same sdTF values: A with sdTF, B
	 * without. The engine shows `height` of A. Then B loads its sdTF: the
	 * merged overview keeps its value range, so only the forced recolour of the
	 * load event colours the items of B.
	 */
	async function two() {
		await perf.create();
		const make = (id: string, loadSdtf: boolean) =>
			SDV.createSession({
				id,
				ticket: "fake-ticket",
				modelViewUrl: "https://fake-sdtf-backend.viewertests.invalid",
				loadSdtf,
			});
		await make("fake-a", true);
		const b = await make("fake-b", false);
		(window as any).__session = b;
		await new Promise((resolve) => setTimeout(resolve, 200));
		perf.viewport.update();
		await perf.nextFrame();
		const core = perf.viewport.threeJsCoreObjects;
		(window as any).__probe = {counters: {}, scene: core.scene};
		const engine = await startEngine();
		await new Promise((resolve) => setTimeout(resolve, 300));
		const range = (e: any) => {
			const h = e.overview.height?.[0];
			return h ? `${h.min}..${h.max}` : null;
		};
		const before = {
			coloured: colouredMeshes(),
			range: range(engine),
			itemsB: itemCount(b.node),
		};
		watch();
		b.loadSdtf = true;
		const after = await settled(true);
		return {
			before,
			after: {
				coloured: colouredMeshes(),
				range: range(engine),
				itemsB: after.itemsNew,
				loadedEvents: after.loadedEvents,
			},
		};
	}

	/**
	 * Two sessions without sdTF and the attribute visualization with a custom
	 * callback (no engine). Both load their sdTF late. Then the overview item
	 * of A gets a new version: the overview the callback gets is the merge of
	 * the items of A and B.
	 */
	async function overviews() {
		await perf.create();
		const make = (id: string) =>
			SDV.createSession({
				id,
				ticket: "fake-ticket",
				modelViewUrl: "https://fake-sdtf-backend.viewertests.invalid",
				loadSdtf: false,
			});
		const a = await make("fake-a");
		const b = await make("fake-b");
		perf.viewport.update();
		await perf.nextFrame();
		let last: any;
		perf.viewport.type = SDV.RENDERER_TYPE.ATTRIBUTES;
		perf.viewport.visualizeAttributes = (overview: any) => {
			last = overview;
			return {
				material: new SDV.MaterialStandardData({color: "#ff0000"}),
				matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
			};
		};
		perf.viewport.update();
		await perf.nextFrame();
		const count = () => last?.height?.[0]?.count ?? null;
		const countBefore = count();
		const load = async (session: any) => {
			const done = new Promise<void>((resolve) => {
				const token = SDV.addListener(
					SDV.EVENTTYPE.SESSION.SESSION_SDTF_DELAYED_LOADED,
					() => {
						SDV.removeListener(token);
						resolve();
					},
				);
			});
			session.loadSdtf = true;
			await done;
		};
		await load(a);
		await load(b);
		perf.viewport.update();
		await perf.nextFrame();
		perf.viewport.updateAttributeVisualization([a.node, b.node]);
		await perf.nextFrame();
		const countLoaded = count();
		// the overview item of A gets a new version
		let item: any;
		a.node.traverse((node: any) => {
			for (const d of node.data)
				if (d instanceof SDV.SDTFOverviewData) item = d;
		});
		item.updateVersion();
		last = undefined;
		perf.viewport.update();
		await perf.nextFrame();
		perf.viewport.updateAttributeVisualization([a.node]);
		await perf.nextFrame();
		await new Promise((resolve) => setTimeout(resolve, 300));
		return {
			countBefore,
			countLoaded,
			countAfterBump: count(),
			itemFound: Boolean(item),
		};
	}

	(window as any).__ss10791 = {
		create,
		late,
		describe,
		two,
		overviews,
		watch,
		startCustomize,
		settled,
		enableSdtf: () => {
			(window as any).__session.loadSdtf = true;
		},
	};
}

/** Opens a page with the fake backend and the helpers, without a session. */
async function openFake(page: Page, items: number) {
	const requests: string[] = [];
	page.on("request", (request: Request) => {
		const url = request.url();
		if (url.startsWith(FILES) || url.startsWith(BACKEND))
			requests.push(`${request.method()} ${url}`);
	});
	const {hold} = await fakeBackend(page, items);
	await open(page);
	await page.evaluate(installSession);
	await page.evaluate(
		`window.__installBatchRebuild = ${installBatchRebuild.toString()}`,
	);
	return {requests, hold};
}

/** Opens a page with a session of `items` items. */
async function run(
	page: Page,
	items: number,
	loadSdtf: boolean,
	withEngine = false,
) {
	const {requests, hold} = await openFake(page, items);
	const created = await page.evaluate(
		([l, e]) => (window as any).__ss10791.create(l, e),
		[loadSdtf, withEngine] as const,
	);
	return {
		created,
		requests,
		hold,
		late: async () => {
			const start = requests.length;
			const result = await page.evaluate(() =>
				(window as any).__ss10791.late(),
			);
			return {...result, requests: requests.slice(start)};
		},
		describe: () =>
			page.evaluate(() => (window as any).__ss10791.describe()),
	};
}

test("SS-10791 the late load of sdTF adds its data to the nodes that are there", async ({
	browser,
}) => {
	const items = 40;
	const context = await browser.newContext();
	const page = await context.newPage();
	const r = await run(page, items, false);
	// no sdTF requested while loadSdtf is false
	expect(r.requests.filter((u) => u.includes(".sdtf"))).toEqual([]);
	const before = await r.describe();
	const late = await r.late();
	await context.close();

	// the control: loadSdtf from the start
	const context2 = await browser.newContext();
	const page2 = await context2.newPage();
	const control = await run(page2, items, true);
	const full = await control.describe();
	await context2.close();

	const text = JSON.stringify({before, late, full, created: r.created});
	// only the sdTF file is requested
	expect(new Set(late.requests.map((u) => u.split(" ")[1])), text).toEqual(
		new Set([`${FILES}/output0.sdtf`]),
	);
	expect(late.requests.map((u) => u.split(" ")[0]).sort(), text).toEqual([
		"GET",
		"HEAD",
	]);

	// nothing was replaced
	expect(late.sameNodes, text).toBe(true);
	expect(late.sameIds, text).toBe(true);
	expect(late.markerKept, text).toBe(true);
	expect(late.state.contentArray, text).toBe(0);
	expect(late.state.outputChildNames, text).toEqual(["transformation"]);
	expect(late.state.sceneName, text).toBeTruthy();
	// the names of the tree are the ones of the glb: the data is on them
	const names = (s: string[]) => s.map((l) => l.split(":").slice(0, 2));
	expect(names(late.state.signature), text).toEqual(names(before.signature));

	// before: no sdTF data; after: one item data per item and the overview
	expect(before.itemDataCount, text).toBe(0);
	expect(before.sceneHasOverview, text).toBe(false);
	expect(late.state.itemNodes, text).toBe(items);
	expect(late.state.itemDataCount, text).toBe(items);
	expect(late.state.sceneHasOverview, text).toBe(true);
	expect(late.state.overviewNodes, text).toEqual([late.state.sceneName]);
	expect(late.state.sceneOverviewHeight, text).toBe(items);
	expect(late.state.firstItem?.height, text).toBe(0.5);
	expect(late.state.firstItem?.layer, text).toBe("even");

	// no reconversion, no output update, one load event
	expect(late.loadedEvents, text).toBe(1);
	expect(late.outputUpdatedEvents, text).toBe(0);
	// the update callback of the output does not fire either
	expect(late.outputCallbacks, text).toBe(0);
	// the batch counter measured something: the batch root exists
	expect(r.created.batchRoot, text).toBe(true);
	expect(late.batchRebuilds, text).toBeGreaterThanOrEqual(0);
	expect(late.converted, text).toBe(0);
	expect(late.newPrograms, text).toBe(0);
	expect(late.batchRebuilds, text).toBe(0);

	// the same tree and data as a session that loaded the sdTF from the start
	expect(full.signature, text).toEqual(late.state.signature);
	expect(full.itemDataCount, text).toBe(items);
	expect(full.overviewNodes, text).toEqual(late.state.overviewNodes);
});

test("SS-10791 the late load of sdTF reads the tree linearly", async ({
	browser,
}) => {
	const reads: Record<number, number> = {};
	const versions: Record<number, number> = {};
	for (const items of [100, 400]) {
		const context = await browser.newContext();
		const page = await context.newPage();
		const r = await run(page, items, false);
		const late = await r.late();
		expect(late.state.itemDataCount, JSON.stringify(late)).toBe(items);
		reads[items] = late.reads;
		versions[items] = late.newVersions;
		expect(late.loadedEvents, JSON.stringify(late)).toBe(1);
		expect(late.outputUpdatedEvents, JSON.stringify(late)).toBe(0);
		expect(late.converted, JSON.stringify(late)).toBe(0);
		expect(late.newPrograms, JSON.stringify(late)).toBe(0);
		expect(late.batchRebuilds, JSON.stringify(late)).toBe(0);
		console.log(
			`SS-10791 ${items} items: reads ${late.reads}, new versions ${late.newVersions}, batch rebuilds ${late.batchRebuilds}, converted ${late.converted}, programs ${late.newPrograms}`,
		);
		await context.close();
	}
	const text = JSON.stringify(reads);
	expect(reads[100], text).toBeGreaterThan(0);
	// 4 times the items: about 4 times the reads (not 16)
	expect(reads[400] / reads[100], text).toBeLessThan(6);
	// the tree versions the load creates grow linearly as well
	const versionText = JSON.stringify(versions);
	expect(versions[100], versionText).toBeGreaterThan(0);
	expect(versions[400] / versions[100], versionText).toBeLessThan(6);
});

test("SS-10791 the attribute visualization engine shows the attribute after the late load", async ({
	browser,
}) => {
	const items = 40;
	const context = await browser.newContext();
	const page = await context.newPage();
	const r = await run(page, items, false, true);
	test.skip(
		!r.created.engineAvailable,
		"SDVAttributeVisualization is not exposed by the test-cdn",
	);
	const late = await r.late();
	await context.close();
	const text = JSON.stringify({created: r.created, late});

	// the engine had no `height` before, and shows all items after
	expect(r.created.overviewBefore, text).toBeNull();
	expect(late.overviewAfter, text).toBe(items);
	// its recolouring does not replace or convert the nodes again; it may
	// drop a program and reconcile the batches once
	expect(late.sameNodes, text).toBe(true);
	expect(late.sameIds, text).toBe(true);
	expect(late.markerKept, text).toBe(true);
	expect(late.converted, text).toBe(0);
	expect(late.newPrograms, text).toBeLessThanOrEqual(0);
	expect(late.batchRebuilds, text).toBeLessThanOrEqual(1);
	expect(late.state.itemDataCount, text).toBe(items);
	expect(late.loadedEvents, text).toBe(1);
	expect(late.outputUpdatedEvents, text).toBe(0);
	// the forced recolour on the load event: before, every item has the colour
	// of an item without the attribute; after, the items have one colour per
	// value of `height`
	expect(r.created.colorsBefore, text).toBeLessThanOrEqual(1);
	expect(late.colorsAfter, text).toBeGreaterThan(items / 2);
});

const waitFor = (requests: string[], text: string) =>
	expect
		.poll(() => requests.some((u) => u.includes(text)), {timeout: 15000})
		.toBe(true);
const count = (requests: string[], text: string) =>
	requests.filter((u) => u.includes(text)).length;

test("SS-10791 a computation after the late load loads the sdTF of the new output itself", async ({
	browser,
}) => {
	const items = 40;
	const context = await browser.newContext();
	const page = await context.newPage();
	const r = await run(page, items, false);
	const late = await r.late();
	expect(late.state.itemDataCount).toBe(items);
	await page.evaluate(() => (window as any).__ss10791.watch());
	await page.evaluate(() => (window as any).__ss10791.startCustomize(1));
	const result = await page.evaluate(() =>
		(window as any).__ss10791.settled(false),
	);
	await context.close();
	const text = JSON.stringify({result, requests: r.requests});

	// the new output node has its own items and the overview
	expect(result.replaced, text).toBe(true);
	expect(result.itemsNew, text).toBe(items);
	expect(result.newScene, text).toBe(true);
	// the replaced node keeps what it had; the event of the late load does
	// not fire again
	expect(result.itemsOld, text).toBe(items);
	expect(result.loadedEvents, text).toBe(0);
	// the sdTF of each version is downloaded once
	expect(count(r.requests, "output0.sdtf"), text).toBe(2);
	expect(count(r.requests, "GET " + FILES + "/output0.sdtf"), text).toBe(1);
	expect(count(r.requests, "GET " + FILES + "/output0-v1.sdtf"), text).toBe(
		1,
	);
	expect(count(r.requests, "output0-v1.glb"), text).toBe(1);
});

test("SS-10791 a computation that started without sdTF loads it when loadSdtf turns true while its glTF loads", async ({
	browser,
}) => {
	const items = 40;
	const context = await browser.newContext();
	const page = await context.newPage();
	const r = await run(page, items, false);
	// the new glTF waits
	const releaseGlb = r.hold("output0-v1.glb");
	await page.evaluate(() => (window as any).__ss10791.watch());
	await page.evaluate(() => (window as any).__ss10791.startCustomize(1));
	await waitFor(r.requests, "output0-v1.glb");
	// loadSdtf turns true while the computation loads its glTF; the late
	// load waits for the computation
	await page.evaluate(() => (window as any).__ss10791.enableSdtf());
	// the glTF arrives: the computation loads the sdTF of its output itself
	releaseGlb();
	await waitFor(r.requests, "output0-v1.sdtf");
	await expect
		.poll(
			() =>
				page.evaluate(
					() =>
						(window as any).__session.node.children[0] !==
						(window as any).__watch.old,
				),
			{timeout: 15000},
		)
		.toBe(true);
	// the late load runs after the computation: the new node has its sdTF
	const result = await page.evaluate(() =>
		(window as any).__ss10791.settled(true),
	);
	await context.close();
	const text = JSON.stringify({result, requests: r.requests});

	// the committed node has its items and the overview
	expect(result.replaced, text).toBe(true);
	expect(result.itemsNew, text).toBe(items);
	expect(result.newScene, text).toBe(true);
	// the replaced node got nothing; the old sdTF is never downloaded
	expect(result.itemsOld, text).toBe(0);
	expect(result.loadedEvents, text).toBe(1);
	expect(count(r.requests, "output0.sdtf"), text).toBe(0);
	expect(count(r.requests, "GET " + FILES + "/output0-v1.sdtf"), text).toBe(
		1,
	);
});

test("SS-10791 the load event recolours the items of a session whose overview did not change", async ({
	browser,
}) => {
	const items = 40;
	const context = await browser.newContext();
	const page = await context.newPage();
	await openFake(page, items);
	const has = await page.evaluate(() =>
		Boolean((window as any).SDVAttributeVisualization),
	);
	test.skip(!has, "SDVAttributeVisualization is not exposed by the test-cdn");
	const result = await page.evaluate(() => (window as any).__ss10791.two());
	await context.close();
	const text = JSON.stringify(result);

	// A shows `height` already; the data of B does not change the value range
	expect(result.before.itemsB, text).toBe(0);
	expect(result.before.range, text).toBe(`0.5..${items - 0.5}`);
	expect(result.after.itemsB, text).toBe(items);
	expect(result.after.range, text).toBe(result.before.range);
	expect(result.after.loadedEvents, text).toBe(1);
	// Before, the items of B share the colour of an item without the
	// attribute; after, each value has its colour on the item of A and the
	// item of B with that value, none is shared by all items of B.
	const most = (counts: Record<string, number>) =>
		Math.max(0, ...Object.values(counts));
	expect(most(result.before.coloured), text).toBeGreaterThanOrEqual(
		items - 5,
	);
	expect(most(result.after.coloured), text).toBeLessThanOrEqual(6);
});

test("SS-10791 a new version of one overview item keeps the overview of the other outputs after a late load", async ({
	browser,
}) => {
	const items = 40;
	const context = await browser.newContext();
	const page = await context.newPage();
	await openFake(page, items);
	const result = await page.evaluate(() =>
		(window as any).__ss10791.overviews(),
	);
	await context.close();
	const text = JSON.stringify(result);

	expect(result.itemFound, text).toBe(true);
	// `merge` adds one to the count of an attribute per merged overview: the
	// overview of one output has `items`, the merge of two `items + 1`
	// the callback gets the overview of both outputs after the late loads ...
	expect(result.countLoaded, text).toBe(items + 1);
	// ... and still after a new version of the overview item of one output
	expect(result.countAfterBump, text).toBe(items + 1);
});
