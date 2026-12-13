import {expect, type Browser, type Page} from "@playwright/test";
import {openViewer} from "../fixtures/probe";
import {test} from "./harness";

/**
 * SS-10804: the first conversion of a viewport that is hidden and was never
 * visible runs in slices of 200 nodes with a yield to the browser between
 * them, so the page can repaint while a big scene is converted.
 * `viewport.update()` stays synchronous, and the converted scene is the one a
 * single synchronous pass makes.
 *
 * `updateInSlices` is not public API. The state engine's viewport access
 * object has it, and nothing on `window.SDV` reaches the state engine, so the
 * page captures the access object when the viewer stores it under the
 * viewport id (an inherited setter on `Object.prototype` for that one key,
 * removed again right after `createViewport`). The session tests wrap its
 * `updateInSlices` to record the progress reports of the real first load.
 *
 * The scene is 4,800 instanced occurrences of two meshes with two colours and
 * a block of unique meshes that the static batching turns into batches. The
 * walk visits every tree node once and yields on visit 200, 400, ...: it
 * reports `floor(nodes / 200)` times with `done = 199, 399, ...`, then once
 * `(nodes, nodes)`. The scene is compared by counts, a hash of matrices,
 * colours and material types, the visible meshes, the draw calls of one
 * frame and the bounds of the root.
 *
 * What depends on time: the animation frames delivered while the conversion
 * runs. The page's CPU is throttled four times (CDP) around the call, so the
 * conversion lasts many frames on any machine, and the tests assert only
 * `frames > 0`. The numbers compared between runs (nodes, slices, scene) do
 * not depend on time.
 */

const ASSET_HOST = "https://ss10804.viewertests.invalid";
const OCCURRENCES = 4800;
const NODES_PER_SLICE = 200;

interface MeshSpec {
	size: [number, number, number];
	material: number;
}

/** A box primitive per mesh, 12 triangles. */
function boxPrimitive(size: [number, number, number]) {
	const [x, y, z] = size;
	const positions = new Float32Array([
		0,
		0,
		0,
		x,
		0,
		0,
		0,
		y,
		0,
		x,
		y,
		0,
		0,
		0,
		z,
		x,
		0,
		z,
		0,
		y,
		z,
		x,
		y,
		z,
	]);
	const indices = new Uint16Array([
		0, 1, 3, 0, 3, 2, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6,
		0, 2, 6, 0, 6, 4, 1, 3, 7, 1, 7, 5,
	]);
	return {positions, indices, max: size};
}

function glb(
	meshes: MeshSpec[],
	materials: number[][],
	nodes: object[],
): Buffer {
	const parts: Buffer[] = [];
	const accessors: object[] = [];
	const bufferViews: object[] = [];
	let offset = 0;
	const gltfMeshes = meshes.map((mesh) => {
		const {positions, indices, max} = boxPrimitive(mesh.size);
		const views = [positions, indices].map((data) => {
			const bytes = Buffer.from(data.buffer);
			const padded = Buffer.concat([
				bytes,
				Buffer.alloc((4 - (bytes.length % 4)) % 4),
			]);
			bufferViews.push({
				buffer: 0,
				byteOffset: offset,
				byteLength: bytes.length,
			});
			parts.push(padded);
			offset += padded.length;
			return bufferViews.length - 1;
		});
		accessors.push(
			{
				bufferView: views[0],
				componentType: 5126,
				count: positions.length / 3,
				type: "VEC3",
				min: [0, 0, 0],
				max,
			},
			{
				bufferView: views[1],
				componentType: 5123,
				count: indices.length,
				type: "SCALAR",
			},
		);
		return {
			primitives: [
				{
					attributes: {POSITION: accessors.length - 2},
					indices: accessors.length - 1,
					mode: 4,
					material: mesh.material,
				},
			],
		};
	});
	const bin = Buffer.concat(parts);
	const json = {
		asset: {version: "2.0"},
		scene: 0,
		scenes: [{nodes: [0]}],
		nodes,
		meshes: gltfMeshes,
		accessors,
		bufferViews,
		buffers: [{byteLength: bin.length}],
		materials: materials.map((color) => ({
			pbrMetallicRoughness: {baseColorFactor: color},
		})),
	};
	let text = JSON.stringify(json);
	while (text.length % 4) text += " ";
	const jsonChunk = Buffer.from(text, "utf8");
	const header = Buffer.alloc(12);
	header.writeUInt32LE(0x46546c67, 0);
	header.writeUInt32LE(2, 4);
	header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + bin.length, 8);
	const chunk = (type: number, data: Buffer) => {
		const head = Buffer.alloc(8);
		head.writeUInt32LE(data.length, 0);
		head.writeUInt32LE(type, 4);
		return Buffer.concat([head, data]);
	};
	return Buffer.concat([
		header,
		chunk(0x4e4f534a, jsonChunk),
		chunk(0x004e4942, bin),
	]);
}

/** Unique meshes (every one its own geometry) that static batching joins. */
const UNIQUE_MESHES = 40;

/**
 * Two meshes with two colours, placed alternately by `count` nodes in a grid
 * (instanced), and `UNIQUE_MESHES` meshes of their own size (batched).
 */
function sceneGlb(count: number): Buffer {
	const columns = Math.ceil(Math.sqrt(count));
	const children: number[] = [];
	const nodes: object[] = [{name: "group", children}];
	const meshes: MeshSpec[] = [
		{size: [1, 1, 1], material: 0},
		{size: [1, 2, 0.5], material: 1},
	];
	for (let i = 0; i < count; i++) {
		children.push(nodes.length);
		nodes.push({
			name: `n${i}`,
			mesh: i % 2,
			translation: [(i % columns) * 2, Math.floor(i / columns) * 2, 0],
		});
	}
	for (let k = 0; k < UNIQUE_MESHES; k++) {
		meshes.push({size: [1 + 0.05 * k, 1, 1.5], material: k % 2});
		children.push(nodes.length);
		nodes.push({
			name: `u${k}`,
			mesh: 2 + k,
			translation: [k * 3, -10, 0],
		});
	}
	return glb(
		meshes,
		[
			[0.8, 0.3, 0.2, 1],
			[0.2, 0.5, 0.9, 1],
		],
		nodes,
	);
}

/** The extent of the scene of `sceneGlb(OCCURRENCES)`. */
function expectedBounds(): number[] {
	const columns = Math.ceil(Math.sqrt(OCCURRENCES));
	const rows = Math.ceil(OCCURRENCES / columns);
	// the last column holds only odd nodes (the 1 x 2 x 0.5 mesh)
	const maxX = Math.max(
		(columns - 1) * 2 + 1,
		(UNIQUE_MESHES - 1) * 3 + 1 + 0.05 * (UNIQUE_MESHES - 1),
	);
	const maxY = (rows - 1) * 2 + 2;
	// the viewer is y-up: x stays, y is minus the glTF z, z is the glTF y
	return [0, -1.5, -10, maxX, 0, maxY];
}

type Mode =
	| "sliced"
	| "sync"
	| "inside"
	| "shown"
	| "showInProgress"
	| "closeInProgress"
	| "throws"
	| "hiddenAgain";

interface Snapshot {
	meshes: number;
	visibleMeshes: number;
	instancedMeshes: number;
	batchedMeshes: number;
	instances: number;
	/** `renderer.info.render.calls` of one frame of the scene. */
	drawCalls: number;
	/** FNV-1a over instance matrices, colours, material types, plain meshes. */
	hash: string;
	/** Min and max of the scene root's `boundingBoxViewport`. */
	rootBounds: number[];
}

interface Run {
	/** Nodes of the scene tree, its own root included. */
	nodes: number;
	/** `[done, total]` of every `onProgress` call. */
	progress: [number, number][];
	/** Animation frames delivered between the start and the end of the call. */
	frames: number;
	/** `VIEWPORT_UPDATED` events of the viewport, after the call settled. */
	updatedEvents: number;
	/** `show` of the viewport when the call started. */
	showAtStart: boolean;
	/** Tree nodes with a converted object after the call. */
	converted: number;
	/** Tree nodes with a converted object when `VIEWPORT_VISIBLE` came. */
	convertedAtVisible?: number;
	/** The call rejected, with this message. */
	rejected?: string;
	/** Tree nodes with a converted object right after the call rejected. */
	convertedAfterReject?: number;
	/** `slicedPassPending` of the scene tree manager right after the call rejected. */
	pendingAfterReject?: boolean;
	/** Tree nodes with a converted object at each render once shown (`showInProgress`). */
	renderConverted?: number[];
	/** `VIEWPORT_UPDATED` events sent at each of those renders. */
	renderUpdated?: number[];
	/** Inside the first `onProgress` call, mode `inside` only. */
	inside?: {
		/** Tree nodes with a converted object, before and after the call. */
		convertedBefore: number;
		convertedAfter: number;
		doneAtCall: number;
	};
	/** Total of the tracker's conversion phase after the call. */
	conversionTotal?: number;
	/** Not for a closed viewport. */
	snapshot?: Snapshot;
}

/** Runs in the page: the first `viewportEngines.perf` assignment is captured. */
function captureAccessObject() {
	const w = window as any;
	Object.defineProperty(Object.prototype, "perf", {
		configurable: true,
		set(this: any, value: unknown) {
			Object.defineProperty(this, "perf", {
				value,
				writable: true,
				configurable: true,
				enumerable: true,
			});
			if (
				value &&
				typeof (value as any).updateInSlices === "function" &&
				!w.__access
			)
				w.__access = value;
			// the rendering engine itself: `show` set on it (as the
			// visibility modes do) runs no update, unlike the viewport API
			if (
				value &&
				(value as any).sceneTreeManager &&
				typeof (value as any).updateInSlices === "function"
			)
				w.__engine = value;
		},
	});
}

/** Runs in the page: `__snapshot(viewport)` reads the converted scene. */
function installSnapshot() {
	(window as any).__snapshot = (viewport: any): Snapshot => {
		const SDV = (window as any).SDV;
		const {scene, renderer, camera} = viewport.threeJsCoreObjects;
		let meshes = 0;
		let visibleMeshes = 0;
		let instancedMeshes = 0;
		let batchedMeshes = 0;
		let instances = 0;
		let hash = 0x811c9dc5;
		const feed = (value: number) => {
			const rounded = Math.round(value * 1e6);
			hash ^= rounded & 0xffff;
			hash = Math.imul(hash, 0x01000193) >>> 0;
			hash ^= (rounded >>> 16) & 0xffff;
			hash = Math.imul(hash, 0x01000193) >>> 0;
		};
		const feedText = (text: string) => {
			for (let i = 0; i < text.length; i++) feed(text.charCodeAt(i));
		};
		scene.traverse((object: any) => {
			if (!object.isMesh) return;
			meshes++;
			let visible = true;
			for (let o = object; o; o = o.parent)
				if (!o.visible) visible = false;
			if (visible) visibleMeshes++;
			const material = Array.isArray(object.material)
				? object.material[0]
				: object.material;
			feedText(`${object.type}:${material?.type}:${visible}`);
			if (object.isBatchedMesh) {
				batchedMeshes++;
				// every member: geometry, visibility, matrix, colour
				const matrix = new (object.matrixWorld.constructor as any)();
				const colour = new (material.color.constructor as any)();
				for (let i = 0; i < object.instanceCount; i++) {
					const geometryId = object.getGeometryIdAt(i);
					if (geometryId < 0) continue;
					feed(geometryId);
					feed(object.getVisibleAt(i) ? 1 : 0);
					for (const value of object.getMatrixAt(i, matrix).elements)
						feed(value);
					object.getColorAt(i, colour);
					feed(colour.r);
					feed(colour.g);
					feed(colour.b);
				}
			}
			if (object.isInstancedMesh) {
				instancedMeshes++;
				instances += object.count;
				// The slots are not in a fixed order: the viewer keeps the
				// default mesh nearest first (`updateDepthOrder`, every frame
				// of a shown viewport). Hash each instance, then the sorted
				// hashes.
				const matrices = object.instanceMatrix.array;
				const colours = object.instanceColor?.array;
				const hashes: number[] = [];
				for (let i = 0; i < object.count; i++) {
					let h = 0x811c9dc5;
					const mix = (value: number) => {
						h ^= Math.round(value * 1e6) | 0;
						h = Math.imul(h, 0x01000193) >>> 0;
					};
					for (let k = 0; k < 16; k++) mix(matrices[i * 16 + k]);
					if (colours)
						for (let k = 0; k < 3; k++) mix(colours[i * 3 + k]);
					hashes.push(h);
				}
				hashes.sort((a, b) => a - b);
				hashes.forEach(feed);
			} else {
				for (const value of object.matrix.elements) feed(value);
			}
		});
		// one frame of the scene, the draw calls of the renderer
		// a pending shadow-map redraw would add its own draw calls
		const shadowUpdate = renderer.shadowMap.needsUpdate;
		renderer.shadowMap.needsUpdate = false;
		renderer.render(scene, camera);
		renderer.shadowMap.needsUpdate = shadowUpdate;
		const drawCalls = renderer.info.render.calls;
		const box = SDV.sceneTree.root.boundingBoxViewport[viewport.id];
		return {
			meshes,
			visibleMeshes,
			instancedMeshes,
			batchedMeshes,
			instances,
			drawCalls,
			hash: hash.toString(16),
			rootBounds: [...box.min, ...box.max],
		};
	};
}

/** Throttles the CPU of the page four times while `work` runs. */
async function throttled<T>(page: Page, work: () => Promise<T>): Promise<T> {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Emulation.setCPUThrottlingRate", {rate: 4});
	try {
		return await work();
	} finally {
		await cdp.send("Emulation.setCPUThrottlingRate", {rate: 1});
		await cdp.detach();
	}
}

async function prepare(page: Page) {
	await openViewer(page, "/index.html");
	await page.evaluate(captureAccessObject);
	await page.evaluate(installSnapshot);
}

/** Creates the viewport, hidden, with its default settings. */
async function createViewport(page: Page) {
	await page.evaluate(async () => {
		const w = window as any;
		try {
			// The viewport settings (shadows and so on) are not touched:
			// setting one updates the scene.
			const viewport = await w.SDV.createViewport({
				canvas: document.getElementById("canvas"),
				id: "perf",
				visibility: w.SDV.VISIBILITY_MODE.MANUAL,
			});
			// The engine values stay as they are, except the contact shadow:
			// its plane is drawn in the one-go run but not yet in the
			// sliced one, so the snapshots differ. Switching it off creates
			// nothing.
			viewport.contactShadowVisibility = false;
			w.__viewport = viewport;
		} finally {
			delete (Object.prototype as any).perf;
		}
		if (!w.__access)
			throw new Error(
				"the viewport access object was not captured: the state engine does not store it under the viewport id",
			);
	});
}

async function convert(page: Page, mode: Mode): Promise<Run> {
	const body = sceneGlb(OCCURRENCES);
	await page.route(`${ASSET_HOST}/**`, (route) =>
		route.fulfill({status: 200, contentType: "model/gltf-binary", body}),
	);
	await prepare(page);
	await createViewport(page);
	// The parse and the tree build are not part of the call.
	await page.evaluate(async (href) => {
		const w = window as any;
		w.__root = await w.SDV.DataEngine.instance.loadContent({
			format: "glb",
			href,
		});
	}, `${ASSET_HOST}/model.glb`);

	return throttled(page, () =>
		page.evaluate(async (mode: Mode) => {
			const w = window as any;
			const SDV = w.SDV;
			const viewport = w.__viewport;
			const viewportId: string = viewport.id;
			const root = w.__root;
			let updatedEvents = 0;
			SDV.addListener(
				SDV.EVENTTYPE.VIEWPORT.VIEWPORT_UPDATED,
				(e: any) => {
					if (e.viewportId === viewportId) updatedEvents++;
				},
			);
			let convertedAtVisible: number | undefined;
			SDV.addListener(
				SDV.EVENTTYPE.VIEWPORT.VIEWPORT_VISIBLE,
				(e: any) => {
					if (e.viewportId !== viewportId) return;
					let count = 0;
					SDV.sceneTree.root.traverse((node: any) => {
						if (node.convertedObject[viewportId]) count++;
					});
					convertedAtVisible = count;
				},
			);
			const nextFrame = () =>
				new Promise<void>((resolve) =>
					requestAnimationFrame(() => resolve()),
				);
			let frames = 0;
			let stop = false;
			const loop = () => {
				if (stop) return;
				frames++;
				requestAnimationFrame(loop);
			};
			requestAnimationFrame(loop);
			// Let the loop run once, so a frame in the window is a real one.
			await nextFrame();

			if (mode === "shown") viewport.show = true;
			if (mode === "hiddenAgain") {
				// the viewport was visible once: the first pass is then not sliced
				viewport.show = true;
				for (
					let i = 0;
					i < 900 && convertedAtVisible === undefined;
					i++
				)
					await nextFrame();
				if (convertedAtVisible === undefined)
					throw new Error("the viewport did not become visible");
				viewport.show = false;
			}
			const showAtStart: boolean = viewport.show;
			SDV.sceneTree.addNode(root);
			SDV.sceneTree.root.updateVersion();
			let nodes = 0;
			SDV.sceneTree.root.traverse(() => nodes++);

			const progress: [number, number][] = [];
			const renderConverted: number[] = [];
			const renderUpdated: number[] = [];
			let restoreRender = () => {};
			let inside: Run["inside"];
			const converted = () => {
				let count = 0;
				SDV.sceneTree.root.traverse((node: any) => {
					if (node.convertedObject[viewportId]) count++;
				});
				return count;
			};
			const onProgress = (done: number, total: number) => {
				progress.push([done, total]);
				if (progress.length > 1) return;
				if (mode === "inside") {
					const convertedBefore = converted();
					viewport.update();
					inside = {
						convertedBefore,
						convertedAfter: converted(),
						doneAtCall: done,
					};
				}
				if (mode === "showInProgress") {
					// not `viewport.show`: that one runs an update itself
					if (!w.__engine)
						throw new Error(
							"the rendering engine was not captured",
						);
					w.__engine.show = true;
					// what each frame draws: the scene must be converted by then
					const renderer = viewport.threeJsCoreObjects.renderer;
					const original = renderer.render;
					restoreRender = () => {
						renderer.render = original;
					};
					renderer.render = function (this: unknown, ...args: any[]) {
						renderConverted.push(converted());
						renderUpdated.push(updatedEvents);
						return original.apply(this, args);
					};
				}
				if (mode === "closeInProgress") viewport.close();
				if (mode === "throws") throw new Error("boom");
			};

			frames = 0;
			updatedEvents = 0;
			let rejected: string | undefined;
			if (mode === "sync") viewport.update();
			else {
				try {
					await w.__access.updateInSlices("SS-10804", onProgress);
				} catch (e) {
					rejected = (e as Error).message;
				}
			}
			// before the test's own update below
			const convertedAfterReject = converted();
			const pendingAfterReject: boolean | undefined =
				w.__engine?.sceneTreeManager.slicedPassPending;
			const framesInCall = frames;
			if (mode === "throws") viewport.update();
			if (mode === "showInProgress" || mode === "closeInProgress") {
				await nextFrame();
				await nextFrame();
				// the first visible frame can wait for programs to compile
				if (mode === "showInProgress")
					for (
						let i = 0;
						i < 900 && convertedAtVisible === undefined;
						i++
					)
						await nextFrame();
			}
			restoreRender();
			const updatedAfter = updatedEvents;
			stop = true;

			return {
				nodes,
				progress,
				frames: framesInCall,
				updatedEvents: updatedAfter,
				showAtStart,
				converted: converted(),
				convertedAtVisible,
				rejected,
				convertedAfterReject,
				pendingAfterReject,
				renderConverted,
				renderUpdated,
				inside,
				conversionTotal:
					w.__engine?.loadingProgressManager._tracker._phases
						.conversion.total,
				snapshot:
					mode === "closeInProgress"
						? undefined
						: w.__snapshot(viewport),
			};
		}, mode),
	);
}

async function fresh(browser: Browser, mode: Mode): Promise<Run> {
	const page = await browser.newPage();
	try {
		return await convert(page, mode);
	} finally {
		await page.close();
	}
}

/** The one-go conversion, the same for every test. */
let reference: Promise<Run> | undefined;
function oneGo(browser: Browser): Promise<Run> {
	reference ??= fresh(browser, "sync");
	return reference;
}

/** The sliced conversion, the same for the tests that look at it. */
let slicedReference: Promise<Run> | undefined;
function slicedRun(browser: Browser): Promise<Run> {
	slicedReference ??= fresh(browser, "sliced");
	return slicedReference;
}

/** `[done, total]` reports of a walk over `nodes` nodes. */
function expectedProgress(nodes: number): [number, number][] {
	const slices = Math.floor(nodes / NODES_PER_SLICE);
	return [
		...Array.from({length: slices}, (_, k): [number, number] => [
			(k + 1) * NODES_PER_SLICE - 1,
			nodes,
		]),
		[nodes, nodes],
	];
}

const BACKEND = "https://fake-slices-backend.viewertests.invalid";
const FILES = "https://fake-slices-files.viewertests.invalid";

/** Routes the fake backend of a session with one glb output. */
async function fakeBackend(page: Page, holdFiles?: Promise<void>) {
	const glb = sceneGlb(OCCURRENCES);
	await page.route(`${FILES}/**`, async (route) => {
		// the files wait until the test lets them through
		await holdFiles;
		await route.fulfill({
			status: 200,
			headers: {"access-control-allow-origin": "*"},
			contentType: "model/gltf-binary",
			body: glb,
		});
	});
	const response = () => ({
		version: "2.0",
		sessionId: "fake-session",
		model: {id: "fake-model", name: "fake", stat: "confirmed"},
		parameters: {},
		outputs: {
			output0: {
				id: "output0",
				name: "output0",
				version: "output0-v0",
				dependency: [],
				hidden: false,
				order: 0,
				content: [
					{
						format: "glb",
						contentType: "model/gltf-binary",
						href: `${FILES}/output0.glb`,
					},
				],
			},
		},
		actions: [{name: "customize"}, {name: "export"}],
		exports: {},
		viewer: {config: {}},
	});
	await page.route(`${BACKEND}/api/v2/ticket/**`, (route) =>
		route.fulfill({json: response()}),
	);
	await page.route(`${BACKEND}/api/v2/session/*/output`, (route) =>
		route.fulfill({json: response()}),
	);
	await page.route(`${BACKEND}/api/v2/session/*/close`, (route) =>
		route.fulfill({json: {version: "2.0"}}),
	);
}

type SessionMode = "sliced" | "reference" | "settingFirst" | "waitFalse";

interface SessionRun {
	nodes: number;
	/** The `updateInSlices` calls of the first load, with their reports. */
	calls: {
		progress: [number, number][];
		framesAtProgress: number[];
		/** The tracker's conversion phase at each report. */
		conversion: {done: number; total: number}[];
	}[];
	frames: number;
	/** `VIEWPORT_UPDATED` events of the viewport during the load. */
	updatedEvents: number;
	converted: number;
	snapshot: Snapshot;
}

/**
 * The first load through `SDV.createSession`. `reference` makes the access
 * object convert in one go (`update`) instead of `updateInSlices`.
 * `settingFirst` changes a viewport setting before the session.
 * `waitFalse` creates the session with `waitForOutputs: false`: the first
 * load then runs after `createSession` resolved, from the session's own
 * `then`, and the test waits for its calls.
 */
async function loadSession(
	browser: Browser,
	mode: SessionMode,
): Promise<SessionRun> {
	const page = await browser.newPage();
	try {
		// `waitFalse`: the glb is held back until `createSession` resolved, so
		// the empty-scene pass of the creation comes first
		let releaseFiles: () => void = () => {};
		const holdFiles =
			mode === "waitFalse"
				? new Promise<void>((resolve) => {
						releaseFiles = resolve;
					})
				: undefined;
		await fakeBackend(page, holdFiles);
		if (holdFiles)
			await page.exposeFunction("__releaseFiles", releaseFiles);
		await prepare(page);
		await createViewport(page);
		return await throttled(page, () =>
			page.evaluate(
				async ({mode, backend}) => {
					const w = window as any;
					const SDV = w.SDV;
					const viewport = w.__viewport;
					const access = w.__access;
					let frames = 0;
					let stop = false;
					const loop = () => {
						if (stop) return;
						frames++;
						requestAnimationFrame(loop);
					};
					requestAnimationFrame(loop);
					let updatedEvents = 0;
					SDV.addListener(
						SDV.EVENTTYPE.VIEWPORT.VIEWPORT_UPDATED,
						(e: any) => {
							if (e.viewportId === viewport.id) updatedEvents++;
						},
					);
					const calls: SessionRun["calls"] = [];
					const original = access.updateInSlices.bind(access);
					const pending: Promise<void>[] = [];
					let outputsLoaded: () => void = () => {};
					const outputsLoadedEvent = new Promise<void>((resolve) => {
						outputsLoaded = resolve;
					});
					SDV.addListener(
						SDV.EVENTTYPE.SESSION.SESSION_INITIAL_OUTPUTS_LOADED,
						() => outputsLoaded(),
					);
					access.updateInSlices = (
						id: string,
						onProgress?: (done: number, total: number) => void,
					) => {
						const call: SessionRun["calls"][number] = {
							progress: [],
							framesAtProgress: [],
							conversion: [],
						};
						calls.push(call);
						if (mode === "reference") {
							access.update(id);
							return Promise.resolve();
						}
						const result: Promise<void> = original(
							id,
							(done: number, total: number) => {
								call.progress.push([done, total]);
								call.conversion.push({
									...w.__engine.loadingProgressManager
										._tracker._phases.conversion,
								});
								call.framesAtProgress.push(frames);
								onProgress?.(done, total);
							},
						);
						pending.push(result);
						return result;
					};
					// a setting of the empty viewport updates its scene
					if (mode === "settingFirst") viewport.shadows = false;
					frames = 0;
					updatedEvents = 0;
					await SDV.createSession({
						id: "fake",
						ticket: "fake-ticket",
						modelViewUrl: backend,
						loadSdtf: false,
						waitForOutputs:
							mode === "waitFalse" ? false : undefined,
					});
					if (mode === "waitFalse") {
						await w.__releaseFiles();
						// the first load starts in the `then` that emits the
						// event; its call is in `pending` when this resumes
						await outputsLoadedEvent;
						await Promise.all(pending);
					}
					const framesInCreate = frames;
					stop = true;
					let nodes = 0;
					let converted = 0;
					SDV.sceneTree.root.traverse((node: any) => {
						nodes++;
						if (node.convertedObject[viewport.id]) converted++;
					});
					// no update before the snapshot: the load is compared as it is
					return {
						nodes,
						calls,
						frames: framesInCreate,
						updatedEvents,
						converted,
						snapshot: w.__snapshot(viewport),
					};
				},
				{mode, backend: BACKEND},
			),
		);
	} finally {
		await page.close();
	}
}

/** The session load in one go, the same for every test. */
let sessionReference: Promise<SessionRun> | undefined;
function sessionOneGo(browser: Browser): Promise<SessionRun> {
	sessionReference ??= loadSession(browser, "reference");
	return sessionReference;
}

/** The `updateInSlices` call that converted the scene (not an empty one). */
function scenePass(run: SessionRun) {
	return run.calls.find(
		(c) => (c.progress[0]?.[1] ?? 0) > 10 * NODES_PER_SLICE,
	);
}

/** The scene of the synthetic glb is a real one, not an empty comparison. */
function expectRealScene(snapshot: Snapshot, context: string) {
	expect(snapshot.instances, context).toBe(OCCURRENCES);
	expect(snapshot.instancedMeshes, context).toBeGreaterThan(0);
	expect(snapshot.batchedMeshes, context).toBeGreaterThan(0);
	expect(snapshot.visibleMeshes, context).toBeGreaterThan(0);
	expect(snapshot.drawCalls, context).toBeGreaterThan(0);
	const expected = expectedBounds();
	expect(snapshot.rootBounds.length, context).toBe(6);
	snapshot.rootBounds.forEach((value, i) => {
		expect(Number.isFinite(value), context).toBe(true);
		expect(value, context).toBeCloseTo(expected[i], 3);
	});
}

test("SS-10804 sliced conversion reports each slice and lets frames through", async ({
	browser,
}) => {
	const run = await slicedRun(browser);
	const context = JSON.stringify({
		nodes: run.nodes,
		progress: run.progress,
		frames: run.frames,
	});
	// SS10804_LOG=1 prints the counts
	if (process.env.SS10804_LOG) console.log(context);
	expect(run.showAtStart, context).toBe(false);
	expect(run.nodes, context).toBeGreaterThan(10 * NODES_PER_SLICE);
	// the walk yields on visit 200, 400, ...; then the final report
	expect(run.progress, context).toEqual(expectedProgress(run.nodes));
	expect(run.converted, context).toBe(run.nodes);
	// the browser got to run frames while the conversion went on
	expect(run.frames, context).toBeGreaterThan(0);
	expect(run.updatedEvents, context).toBe(1);
});

test("SS-10804 sliced conversion equals the one-go conversion", async ({
	browser,
}) => {
	const run = await slicedRun(browser);
	const sync = await oneGo(browser);
	const context = JSON.stringify({
		sliced: run.snapshot,
		sync: sync.snapshot,
	});
	expect(sync.showAtStart, context).toBe(false);
	expect(sync.converted, context).toBe(sync.nodes);
	expect(sync.updatedEvents, context).toBe(1);
	expect(run.updatedEvents, context).toBe(1);
	expect(run.nodes, context).toBe(sync.nodes);
	expectRealScene(sync.snapshot!, context);
	expect(run.snapshot, context).toEqual(sync.snapshot);
});

test("SS-10804 a synchronous update inside a slice finishes the pass at once", async ({
	browser,
}) => {
	const run = await fresh(browser, "inside");
	const sync = await oneGo(browser);
	const context = JSON.stringify({
		inside: run.inside,
		progress: run.progress,
		events: run.updatedEvents,
		sliced: run.snapshot,
		sync: sync.snapshot,
	});
	expect(run.inside, context).toBeDefined();
	// at the first yield only the first slice is converted
	expect(run.inside!.doneAtCall, context).toBe(NODES_PER_SLICE - 1);
	expect(run.inside!.convertedBefore, context).toBeLessThanOrEqual(
		NODES_PER_SLICE,
	);
	// the synchronous call converted every node at once
	expect(run.inside!.convertedAfter, context).toBe(run.nodes);
	// the sliced pass converts no more, but its call still ends the display
	expect(run.progress, context).toEqual([
		[NODES_PER_SLICE - 1, run.nodes],
		[run.nodes, run.nodes],
	]);
	// the synchronous update sent the event, the sliced call no second one
	expect(run.updatedEvents, context).toBe(1);
	expect(run.snapshot, context).toEqual(sync.snapshot);
});

test("SS-10804 a shown viewport converts in one go", async ({browser}) => {
	const run = await fresh(browser, "shown");
	const sync = await oneGo(browser);
	const context = JSON.stringify({
		progress: run.progress,
		frames: run.frames,
		shown: run.snapshot,
		sync: sync.snapshot,
	});
	expect(run.showAtStart, context).toBe(true);
	expect(run.progress, context).toEqual([]);
	expect(run.conversionTotal, context).toBe(0);
	expect(run.snapshot, context).toEqual(sync.snapshot);
});

test("SS-10804 a viewport that was visible once converts in one go", async ({
	browser,
}) => {
	const run = await fresh(browser, "hiddenAgain");
	const sync = await oneGo(browser);
	const context = JSON.stringify({
		showAtStart: run.showAtStart,
		progress: run.progress,
		converted: run.converted,
		nodes: run.nodes,
		events: run.updatedEvents,
		again: run.snapshot,
		sync: sync.snapshot,
	});
	expect(run.rejected, context).toBeUndefined();
	expect(run.showAtStart, context).toBe(false);
	expect(run.progress, context).toEqual([]);
	expect(run.conversionTotal, context).toBe(0);
	expect(run.converted, context).toBe(run.nodes);
	expect(run.updatedEvents, context).toBe(1);
	expect(run.snapshot, context).toEqual(sync.snapshot);
});

test("SS-10804 showing the viewport inside a slice finishes the pass in one frame", async ({
	browser,
}) => {
	const run = await fresh(browser, "showInProgress");
	const sync = await oneGo(browser);
	const context = JSON.stringify({
		progress: run.progress,
		converted: run.converted,
		convertedAtVisible: run.convertedAtVisible,
		renderConverted: run.renderConverted,
		renderUpdated: run.renderUpdated,
		nodes: run.nodes,
		events: run.updatedEvents,
		shown: run.snapshot,
		sync: sync.snapshot,
	});
	if (process.env.SS10804_LOG) console.log(context);
	expect(run.rejected, context).toBeUndefined();
	// the pass stopped after the first slice: fewer reports than a full walk,
	// then the end of the display
	expect(run.progress.length, context).toBeGreaterThan(0);
	expect(run.progress.length, context).toBeLessThan(
		expectedProgress(run.nodes).length,
	);
	expect(run.progress.at(-1), context).toEqual([run.nodes, run.nodes]);
	// every frame drawn once shown draws the finished scene
	expect(run.renderConverted!.length, context).toBeGreaterThan(0);
	for (const count of run.renderConverted!)
		expect(count, context).toBe(run.nodes);
	// the frame took the changes and sent the event before it drew: without
	// the drain, an update in the frame finishes the pass but the sliced call
	// sends the event only after the frame
	for (const count of run.renderUpdated!) expect(count, context).toBe(1);
	expect(run.converted, context).toBe(run.nodes);
	// the first visible frame is drawn from the finished scene: without the
	// drain in the frame, the pass would still be suspended at that moment
	expect(run.convertedAtVisible, context).toBe(run.nodes);
	// the frame that drained the pass, or the call, sent the one event
	expect(run.updatedEvents, context).toBe(1);
	expect(run.snapshot, context).toEqual(sync.snapshot);
});

test("SS-10804 suspended scene updates hold the pass until they are released", async ({
	browser,
}) => {
	const page = await browser.newPage();
	let run: {
		nodes: number;
		doneAtSuspend: number;
		convertedAtSuspend: number;
		hidden: Record<string, unknown>;
		shown: Record<string, unknown>;
		released: Record<string, unknown>;
		progress: [number, number][];
		renderConverted: number[];
		snapshot: Snapshot;
	};
	try {
		const body = sceneGlb(OCCURRENCES);
		await page.route(`${ASSET_HOST}/**`, (route) =>
			route.fulfill({
				status: 200,
				contentType: "model/gltf-binary",
				body,
			}),
		);
		await prepare(page);
		await createViewport(page);
		await page.evaluate(async (href) => {
			const w = window as any;
			w.__root = await w.SDV.DataEngine.instance.loadContent({
				format: "glb",
				href,
			});
		}, `${ASSET_HOST}/model.glb`);
		run = await page.evaluate(async () => {
			const w = window as any;
			const SDV = w.SDV;
			const viewport = w.__viewport;
			const viewportId: string = viewport.id;
			if (!w.__engine)
				throw new Error("the rendering engine was not captured");
			const engine = w.__engine;
			let updatedEvents = 0;
			SDV.addListener(
				SDV.EVENTTYPE.VIEWPORT.VIEWPORT_UPDATED,
				(e: any) => {
					if (e.viewportId === viewportId) updatedEvents++;
				},
			);
			const nextFrame = () =>
				new Promise<void>((resolve) =>
					requestAnimationFrame(() => resolve()),
				);
			const converted = () => {
				let count = 0;
				SDV.sceneTree.root.traverse((node: any) => {
					if (node.convertedObject[viewportId]) count++;
				});
				return count;
			};
			const renderConverted: number[] = [];
			const renderer = viewport.threeJsCoreObjects.renderer;
			const original = renderer.render;
			renderer.render = function (this: unknown, ...args: any[]) {
				renderConverted.push(converted());
				return original.apply(this, args);
			};
			await nextFrame();

			SDV.sceneTree.addNode(w.__root);
			SDV.sceneTree.root.updateVersion();
			let nodes = 0;
			SDV.sceneTree.root.traverse(() => nodes++);

			const progress: [number, number][] = [];
			let token: string | undefined;
			let doneAtSuspend = -1;
			let convertedAtSuspend = -1;
			const onProgress = (done: number, total: number) => {
				progress.push([done, total]);
				if (token !== undefined) return;
				token = viewport.addFlag(SDV.FLAG_TYPE.SUSPEND_SCENE_UPDATES);
				// what the next frame does first
				engine.evaluateFlagState();
				doneAtSuspend = done;
				convertedAtSuspend = converted();
			};
			let settled = false;
			let rejected: string | undefined;
			const call = w.__access.updateInSlices("SS-10804", onProgress).then(
				() => (settled = true),
				(e: Error) => {
					settled = true;
					rejected = e.message;
				},
			);
			const state = () => ({
				reports: progress.length,
				converted: converted(),
				pending: engine.sceneTreeManager.slicedPassPending,
				settled,
				updatedEvents,
				renders: renderConverted.length,
				suspended: engine.suspendSceneUpdates,
			});
			for (let i = 0; i < 10; i++) await nextFrame();
			const hidden = state();
			// not `viewport.show`: that one runs an update itself
			engine.show = true;
			for (let i = 0; i < 10; i++) await nextFrame();
			const shown = state();
			viewport.removeFlag(token);
			for (let i = 0; i < 900 && !settled; i++) await nextFrame();
			await call;
			await nextFrame();
			await nextFrame();
			const released = {...state(), rejected};
			renderer.render = original;
			return {
				nodes,
				doneAtSuspend,
				convertedAtSuspend,
				hidden,
				shown,
				released,
				progress,
				renderConverted,
				snapshot: w.__snapshot(viewport),
			};
		});
	} finally {
		await page.close();
	}
	const sync = await oneGo(browser);
	const context = JSON.stringify({...run, snapshot: undefined});
	if (process.env.SS10804_LOG) console.log(context);
	// suspended inside the first slice: the pass is not finished yet
	expect(run.doneAtSuspend, context).toBeGreaterThan(0);
	expect(run.doneAtSuspend, context).toBeLessThan(run.nodes);
	expect(run.convertedAtSuspend, context).toBeLessThan(run.nodes);
	// hidden and suspended: no slice runs, no event, nothing drawn
	// (the pass and the call wait)
	for (const [name, state] of Object.entries({
		hidden: run.hidden,
		shown: run.shown,
	})) {
		expect(state.suspended, `${name}: ${context}`).toBe(true);
		expect(state.reports, `${name}: ${context}`).toBe(1);
		expect(state.converted, `${name}: ${context}`).toBe(
			run.convertedAtSuspend,
		);
		expect(state.pending, `${name}: ${context}`).toBe(true);
		expect(state.settled, `${name}: ${context}`).toBe(false);
		expect(state.updatedEvents, `${name}: ${context}`).toBe(0);
		// shown while suspended: the frames neither finish the pass nor
		// draw the half-converted scene
		expect(state.renders, `${name}: ${context}`).toBe(0);
	}
	// the release finishes the pass at once, with one event
	expect(run.released.rejected, context).toBeUndefined();
	expect(run.released.suspended, context).toBe(false);
	expect(run.released.settled, context).toBe(true);
	expect(run.released.pending, context).toBe(false);
	expect(run.released.converted, context).toBe(run.nodes);
	expect(run.released.updatedEvents, context).toBe(1);
	expect(run.progress.at(-1), context).toEqual([run.nodes, run.nodes]);
	// every frame drawn draws the finished scene
	expect(run.renderConverted.length, context).toBeGreaterThan(0);
	for (const count of run.renderConverted)
		expect(count, context).toBe(run.nodes);
	expect(run.snapshot, context).toEqual(sync.snapshot);
});

test("SS-10804 closing the viewport inside a slice ends the call quietly", async ({
	browser,
}) => {
	const run = await fresh(browser, "closeInProgress");
	const context = JSON.stringify({
		progress: run.progress,
		rejected: run.rejected,
		events: run.updatedEvents,
	});
	expect(run.rejected, context).toBeUndefined();
	expect(run.progress, context).toEqual([[NODES_PER_SLICE - 1, run.nodes]]);
	expect(run.updatedEvents, context).toBe(0);
});

test("SS-10804 an onProgress that throws leaves no pass open", async ({
	browser,
}) => {
	const run = await fresh(browser, "throws");
	const sync = await oneGo(browser);
	const context = JSON.stringify({
		rejected: run.rejected,
		progress: run.progress,
		converted: run.converted,
		nodes: run.nodes,
		events: run.updatedEvents,
		afterReject: run.convertedAfterReject,
		sliced: run.snapshot,
		sync: sync.snapshot,
	});
	expect(run.rejected, context).toBe("boom");
	expect(run.progress, context).toEqual([[NODES_PER_SLICE - 1, run.nodes]]);
	// the pass was finished at once, before the test's own update: every
	// node is converted
	expect(run.convertedAfterReject, context).toBe(run.nodes);
	expect(run.pendingAfterReject, context).toBe(false);
	expect(run.converted, context).toBe(run.nodes);
	// the synchronous update afterwards sends its event and the same scene
	expect(run.updatedEvents, context).toBe(1);
	expect(run.snapshot, context).toEqual(sync.snapshot);
});

test("SS-10804 the first load of a session is sliced and equals the one-go scene", async ({
	browser,
}) => {
	const sliced = await loadSession(browser, "sliced");
	const sync = await sessionOneGo(browser);
	const context = JSON.stringify({
		nodes: sliced.nodes,
		frames: sliced.frames,
		calls: sliced.calls,
		sliced: sliced.snapshot,
		sync: sync.snapshot,
	});
	if (process.env.SS10804_LOG) console.log(context);
	const call = scenePass(sliced);
	expect(call, context).toBeDefined();
	const total = call!.progress[0][1];
	expect(total, context).toBeGreaterThan(10 * NODES_PER_SLICE);
	expect(total, context).toBe(sliced.nodes);
	expect(call!.progress, context).toEqual(expectedProgress(total));
	// the loading progress counts the conversion at every report
	expect(
		call!.conversion.map((c) => [c.done, c.total]),
		context,
	).toEqual(call!.progress);
	expect(sliced.updatedEvents, context).toBe(sync.updatedEvents);
	// the browser got to run frames between the first and the last report
	expect(call!.framesAtProgress.at(-1)!, context).toBeGreaterThan(
		call!.framesAtProgress[0],
	);
	expect(sliced.converted, context).toBe(sliced.nodes);
	// the reference went through the access object, in one go
	expect(sync.calls.length, context).toBeGreaterThan(0);
	expect(sliced.nodes, context).toBe(sync.nodes);
	expectRealScene(sync.snapshot, context);
	expect(sliced.snapshot, context).toEqual(sync.snapshot);
});

test("SS-10804 a viewport setting before the session does not stop the slicing", async ({
	browser,
}) => {
	const sliced = await loadSession(browser, "settingFirst");
	const sync = await sessionOneGo(browser);
	const context = JSON.stringify({
		nodes: sliced.nodes,
		frames: sliced.frames,
		calls: sliced.calls,
		sliced: sliced.snapshot,
		sync: sync.snapshot,
	});
	const call = scenePass(sliced);
	expect(call, context).toBeDefined();
	const total = call!.progress[0][1];
	expect(total, context).toBeGreaterThan(10 * NODES_PER_SLICE);
	expect(total, context).toBe(sliced.nodes);
	expect(call!.progress, context).toEqual(expectedProgress(total));
	expect(sliced.updatedEvents, context).toBe(sync.updatedEvents);
	expect(sliced.converted, context).toBe(sliced.nodes);
	expect(sliced.nodes, context).toBe(sync.nodes);
	// the setting changes no object of the scene
	expectRealScene(sliced.snapshot, context);
	expect(sliced.snapshot, context).toEqual(sync.snapshot);
});

test("SS-10804 a session that does not wait for its outputs loads sliced too", async ({
	browser,
}) => {
	const sliced = await loadSession(browser, "waitFalse");
	const sync = await sessionOneGo(browser);
	const context = JSON.stringify({
		nodes: sliced.nodes,
		calls: sliced.calls,
		sliced: sliced.snapshot,
		sync: sync.snapshot,
	});
	// `createSession` resolved on an empty scene (one tiny pass); the load
	// of the outputs came later, from the session's own `then`
	expect(sliced.calls.length, context).toBe(2);
	expect(sliced.calls[0].progress[0]?.[1] ?? 0, context).toBeLessThanOrEqual(
		10 * NODES_PER_SLICE,
	);
	// a pass of one slice does not count as conversion work
	expect(sliced.calls[0].conversion.length, context).toBeGreaterThan(0);
	for (const c of sliced.calls[0].conversion)
		expect(c.total, context).toBe(0);
	const call = sliced.calls[1];
	expect(call, context).toBeDefined();
	expect(call.progress[0]?.[1] ?? 0, context).toBeGreaterThan(
		10 * NODES_PER_SLICE,
	);
	const total = call!.progress[0][1];
	expect(total, context).toBe(sliced.nodes);
	expect(call!.progress, context).toEqual(expectedProgress(total));
	// the empty scene and the outputs each sent one event
	expect(sliced.calls.length, context).toBe(2);
	expect(sliced.updatedEvents, context).toBe(sliced.calls.length);
	expect(sliced.converted, context).toBe(sliced.nodes);
	expect(sliced.nodes, context).toBe(sync.nodes);
	expect(sliced.snapshot, context).toEqual(sync.snapshot);
});
