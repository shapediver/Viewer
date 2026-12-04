import {expect, test, type CDPSession, type Page} from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import {installCountHarness} from "../bench/count/context";
import {openViewer} from "../fixtures/probe";
import {packageOf, sourceOwners} from "../fixtures/sourceMapOwners";

/**
 * SS-10782: the scene conversion of GPU-instanced occurrences. Converting
 * the `instances` model (5,000 nodes that place one mesh) ran 3.06M
 * JavaScript calls in this window, 611 per occurrence (the ticket's harness
 * counted 3.53M, with `viewport.show` included): the world matrix was
 * rebuilt from the parents four times per occurrence, the instance colour
 * went through a colour string (3 TinyColor objects), each occurrence was
 * registered and then refreshed again in the same pass, and its box was
 * transformed twice (the group bounds and the node's viewport box).
 *
 * Counted with V8 precise coverage (calls per function, from the bundle's
 * source map), with timers held and `performance.now` frozen. The window is
 * `viewport.update()` only, the conversion: the parse and the tree build run
 * before it.
 *
 * The call limits come from the ticket. `BEFORE` holds what `development` counted
 * (build `ec5880f85`), and the instance slots, colours and bounds of that
 * build, which the change must keep.
 */

/**
 * The served bundle, for its source map. `SS10782_BUNDLE` names another
 * build's `bundle.js`.
 */
const BUNDLE =
	process.env.SS10782_BUNDLE ??
	path.join(__dirname, "../../../examples/test-cdn/dist/bundle.js");
const ASSET_HOST = "https://ss10782.viewertests.invalid";
const owners = sourceOwners(BUNDLE);
const bundle = fs.readFileSync(BUNDLE, "utf8");

interface Scene {
	/** Tree nodes below the loaded root, the root included. */
	nodes: number;
	/** Instanced occurrences (slots over all groups). */
	occurrences: number;
	groups: number;
	/** Distinct instance colours. */
	colours: number;
	/** Hash over all instance colours (slot order), rounded to 1e-6. */
	slots: string;
	/**
	 * Largest difference of a slot matrix value to its node's
	 * `worldMatrix`. The pass multiplies the same float32 matrices in
	 * another order, so values differ in the last digits.
	 */
	matrixError: number;
	/** Multiplies inside the nodes' `nodeMatrix` (own T, R, S). */
	ownMultiplies: number;
	/** Bounding boxes of the groups' meshes (min, max) and their spheres. */
	groupBounds: number[];
	/** The root's `boundingBoxViewport` of this viewport (min, max). */
	rootBounds: number[];
}

interface Counts {
	calls: number;
	/** gl-matrix `mat4.multiply`. */
	mat4Multiply: number;
	/** TinyColor constructions. */
	tinyColor: number;
	/**
	 * three.js `Box3.applyMatrix4`, the viewer's `Box.applyMatrix` and the
	 * instance groups' `transformBox`.
	 */
	boxTransforms: number;
	top: string[];
}

/** A translation of the loaded root after the conversion. */
interface Move {
	/** Through `updateNodeTransformation` or a full `update()`. */
	how: "transformation" | "update";
	counts: Counts;
	/** Largest difference of a slot matrix to its node's `worldMatrix`. */
	matrixError: number;
	/** Largest difference of a box value to its value before plus the move. */
	boxError: number;
}

interface Run {
	scene: Scene;
	first: Counts;
	second: Counts;
	moves: Move[];
}

/**
 * What `development` (build `ec5880f85`, 3 Dec 2026) counted, and the slots
 * and bounds it converted. Calls vary by a few hundred between runs.
 */
const BEFORE: Record<
	string,
	{
		/** The scene as converted; the matrix checks are this build's own. */
		scene: Omit<Scene, "matrixError" | "ownMultiplies">;
		calls: number;
		mat4Multiply: number;
		tinyColor: number;
		boxTransforms: number;
		/** Calls of the second update, without changes. */
		secondCalls: number;
	}
> = {
	instances: {
		scene: {
			nodes: 5003,
			occurrences: 5000,
			groups: 1,
			colours: 1,
			slots: "b858d425",
			groupBounds: [
				0, -1, 0, 141, 0, 141, 69.63999098098189, -0.5,
				36.13412732632905, 126.05617570238883,
			],
			rootBounds: [0, -1, 0, 141, 0, 141],
		},
		calls: 3055054,
		mat4Multiply: 130001,
		tinyColor: 15042,
		boxTransforms: 10000,
		secondCalls: 125271,
	},
	"facade-shared": {
		scene: {
			nodes: 11623,
			occurrences: 3840,
			groups: 4,
			colours: 3,
			slots: "86e0dfc5",
			groupBounds: [
				-35.900001525878906, -71.90000152759033, 0.20000000298023224,
				35.900001525878906, -0.10000061243772507, 70.09999704360962,
				-1.0110706592368666, -37.04000483857365, 18.680324700682974,
				63.372021156328174, -34.400001525878906, -70.40000153272462,
				0.20000000298023224, 34.400001525878906, -1.6000005006790161,
				70.19999694824219, -1.0102631584653028, -37.021213874490336,
				19.031647770938847, 62.53287798650837, -34.599998474121094,
				-70.59999839155984, 0.20000000298023224, 34.599998474121094,
				-1.4000035226345062, 66.7999969497323, -0.12179646297653551,
				-35.92413666258216, 17.36835242200026, 60.69709463448106,
				-35.999998450279236, -71.99999836854415, 0.20000000298023224,
				35.999998450279236, -0.000003659725187787899, 68.3999969959259,
				0.8959402205779986, -35.01323813816235, 17.780898933821152,
				62.70125899769873,
			],
			rootBounds: [
				-36, -72, 0.20000000298023224, 36, -0.0000036597252801584546,
				70.19999694824219,
			],
		},
		calls: 4465348,
		mat4Multiply: 261321,
		tinyColor: 11586,
		boxTransforms: 7680,
		secondCalls: 248024,
	},
};

/**
 * gl-matrix's `mat4.multiply` in the minified bundle: 16 values read from
 * the second argument, then the first column of the third.
 */
const MAT4_MULTIPLY =
	/=\w\[15\],\w=\w\[0\],\w=\w\[1\],\w=\w\[2\],\w=\w\[3\];return \w\[0\]=\w\*\w\+/;

interface MeshSpec {
	/** Edge lengths of the box primitive. */
	size: [number, number, number];
	material?: number;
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
		const primitive: Record<string, unknown> = {
			attributes: {POSITION: accessors.length - 2},
			indices: accessors.length - 1,
			mode: 4,
		};
		if (mesh.material !== undefined) primitive.material = mesh.material;
		return {primitives: [primitive]};
	});
	const bin = Buffer.concat(parts);
	const json: Record<string, unknown> = {
		asset: {version: "2.0"},
		scene: 0,
		scenes: [{nodes: [0]}],
		nodes,
		meshes: gltfMeshes,
		accessors,
		bufferViews,
		buffers: [{byteLength: bin.length}],
	};
	if (materials.length)
		json.materials = materials.map((color) => ({
			pbrMetallicRoughness: {baseColorFactor: color},
		}));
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

/** The `instances` model: one mesh placed by `count` nodes in a grid. */
function instancesGlb(count: number): Buffer {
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
	return glb([{size: [1, 1, 1]}], [], nodes);
}

/**
 * A facade-like model: 4 shared meshes with 3 materials on 20 floors, 4
 * sides (rotated) and 48 bays per side, each mesh three nodes below its
 * floor's side (bay, part, mesh), 3,840 occurrences.
 */
function facadeGlb(): Buffer {
	const floors = 20;
	const sides = 4;
	const bays = 48;
	const nodes: object[] = [];
	const add = (node: Record<string, unknown>) => {
		nodes.push(node);
		return nodes.length - 1;
	};
	const rootChildren: number[] = [];
	add({name: "facade", children: rootChildren});
	for (let f = 0; f < floors; f++) {
		const floorChildren: number[] = [];
		rootChildren.push(
			add({
				name: `floor${f}`,
				translation: [0, f * 3.5, 0],
				children: floorChildren,
			}),
		);
		for (let s = 0; s < sides; s++) {
			const angle = (s * Math.PI) / 2;
			const sideChildren: number[] = [];
			floorChildren.push(
				add({
					name: `side${f}.${s}`,
					rotation: [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)],
					translation: [0, 0, 36],
					children: sideChildren,
				}),
			);
			for (let b = 0; b < bays; b++) {
				const mesh = add({
					name: `m${f}.${s}.${b}`,
					mesh: b % 4,
					translation: [0.1, 0.2, 0],
				});
				const part = add({name: `p${f}.${s}.${b}`, children: [mesh]});
				sideChildren.push(
					add({
						name: `b${f}.${s}.${b}`,
						translation: [b * 1.5 - 36, 0, 0],
						children: [part],
					}),
				);
			}
		}
	}
	return glb(
		[
			{size: [1.4, 3.4, 0.05], material: 0},
			{size: [0.1, 3.5, 0.2], material: 1},
			{size: [1.5, 0.1, 0.2], material: 2},
			{size: [1.4, 1.7, 0.05], material: 0},
		],
		[
			[0.6, 0.8, 0.9, 1],
			[0.5, 0.5, 0.55, 1],
			[0.8, 0.3, 0.2, 1],
		],
		nodes,
	);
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
	let mat4Multiply = 0;
	let tinyColor = 0;
	let boxTransforms = 0;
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
			if (
				pkg === "nm:gl-matrix" &&
				/mat4\.js$/.test(source) &&
				MAT4_MULTIPLY.test(
					bundle.slice(first.startOffset, first.startOffset + 400),
				)
			)
				mat4Multiply += first.count;
			if (/tinycolor/i.test(source) && fn.functionName === "TinyColor")
				tinyColor += first.count;
			if (
				fn.functionName === "applyMatrix4" &&
				pkg === "nm:three" &&
				bundle
					.slice(first.startOffset, first.endOffset)
					.includes("setFromPoints")
			)
				boxTransforms += first.count;
			if (
				fn.functionName === "applyMatrix" &&
				pkg === "shared/math" &&
				/\/Box\.js$/.test(source)
			)
				boxTransforms += first.count;
			if (
				// an export assigned as `t.transformBox = function`
				/(^|\.)transformBox$/.test(fn.functionName) &&
				/InstanceGroupUtils\.(js|ts)$/.test(source)
			)
				boxTransforms += first.count;
			const key = `${pkg} ${path.basename(source)} ${fn.functionName || "(anon)"}@${first.startOffset}`;
			byFunction.set(key, (byFunction.get(key) ?? 0) + first.count);
		}
	}
	const top = [...byFunction.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 30)
		.map(([key, count]) => `${count} ${key}`);
	return {calls, mat4Multiply, tinyColor, boxTransforms, top};
}

/**
 * In the page: the viewport boxes of the instanced nodes, the groups' mesh
 * boxes and the root's box (min, max each), and the largest difference of a
 * slot matrix to its node's `worldMatrix`.
 */
function snapshotBoxes(): {
	nodes: number[];
	groups: number[];
	root: number[];
	matrixError: number;
} {
	const root = (window as any).__ss10782;
	const viewportId = (window as any).__probe.viewport.id;
	const meshes: any[] = [];
	root.traverse((node: any) => {
		for (const data of node.data) {
			const converted = data.convertedObject?.[viewportId];
			if (converted?.isInstancedMesh && !meshes.includes(converted))
				meshes.push(converted);
		}
	});
	const nodes: number[] = [];
	const groups: number[] = [];
	let matrixError = 0;
	for (const mesh of meshes) {
		mesh.computeBoundingBox();
		groups.push(
			...mesh.boundingBox.min.toArray(),
			...mesh.boundingBox.max.toArray(),
		);
		const matrices = mesh.instanceMatrix.array;
		for (let i = 0; i < mesh.count; i++) {
			const node = mesh.userData.instanceNodes[i];
			const box = node.boundingBoxViewport[viewportId];
			nodes.push(...box.min, ...box.max);
			const world = node.worldMatrix;
			for (let j = 0; j < 16; j++)
				matrixError = Math.max(
					matrixError,
					Math.abs(matrices[i * 16 + j] - world[j]),
				);
		}
	}
	const rootBox = root.boundingBoxViewport[viewportId];
	return {
		nodes,
		groups,
		root: [...rootBox.min, ...rootBox.max],
		matrixError,
	};
}

async function convert(page: Page, body: Buffer): Promise<Run> {
	await page.route(`${ASSET_HOST}/**`, (route) =>
		route.fulfill({status: 200, contentType: "model/gltf-binary", body}),
	);
	await page.addInitScript(installCountHarness);
	await openViewer(page, "/index.html");
	const origin = new URL(page.url()).origin;
	const cdp: CDPSession = await page.context().newCDPSession(page);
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

	await page.evaluate(() => (window as any).__count.hold());
	try {
		// The parse and the tree build, outside the window.
		const nodes = await page.evaluate(async (href) => {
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
				(window as any).__ss10782 = root;
				return nodes;
			} finally {
				performance.now = now;
			}
		}, `${ASSET_HOST}/model.glb`);

		const update = () =>
			page.evaluate(() => {
				const now = performance.now;
				const frozen = now.call(performance);
				performance.now = () => frozen;
				try {
					(window as any).__probe.viewport.update();
				} finally {
					performance.now = now;
				}
			});
		await cdp.send("Profiler.takePreciseCoverage");
		await update();
		const first = countsOf(
			(await cdp.send("Profiler.takePreciseCoverage")).result,
			origin,
		);
		// The work the first update left for later (the camera search and
		// the node index over its nodes) runs now, outside both windows.
		await page.evaluate(async () => {
			(window as any).__count.release();
			await new Promise((resolve) => setTimeout(resolve, 0));
			(window as any).__count.hold();
		});
		await cdp.send("Profiler.takePreciseCoverage");
		await update();
		const second = countsOf(
			(await cdp.send("Profiler.takePreciseCoverage")).result,
			origin,
		);

		const scene = await page.evaluate((nodes) => {
			const root = (window as any).__ss10782;
			const viewport = (window as any).__probe.viewport;
			const viewportId = viewport.id;
			const meshes: any[] = [];
			root.traverse((node: any) => {
				for (const data of node.data) {
					const converted = data.convertedObject?.[viewportId];
					if (
						converted?.isInstancedMesh &&
						!meshes.includes(converted)
					)
						meshes.push(converted);
				}
			});
			// FNV-1a over the values rounded to 1e-6.
			let hash = 0x811c9dc5;
			const feed = (value: number) => {
				const rounded = Math.round(value * 1e6);
				hash ^= rounded & 0xffff;
				hash = Math.imul(hash, 0x01000193) >>> 0;
				hash ^= (rounded >>> 16) & 0xffff;
				hash = Math.imul(hash, 0x01000193) >>> 0;
			};
			let occurrences = 0;
			let matrixError = 0;
			let ownMultiplies = 0;
			const colours = new Set<string>();
			const groupBounds: number[] = [];
			// The multiplies inside `nodeMatrix`: one per own transformation
			// after the first (the glTF loader stores T, R and S apart).
			root.traverse((node: any) => {
				const own = node.transformations.filter(
					(t: any) => t.id !== "sdtf",
				).length;
				ownMultiplies += Math.max(0, own - 1);
			});
			for (const mesh of meshes) {
				occurrences += mesh.count;
				const matrices = mesh.instanceMatrix.array;
				// Each slot against its node's world matrix, made the
				// node tree's way (no baked offsets in these scenes).
				for (let i = 0; i < mesh.count; i++) {
					const world = mesh.userData.instanceNodes[i].worldMatrix;
					for (let j = 0; j < 16; j++)
						matrixError = Math.max(
							matrixError,
							Math.abs(matrices[i * 16 + j] - world[j]),
						);
				}
				const colourArray = mesh.instanceColor?.array;
				if (colourArray)
					for (let i = 0; i < mesh.count; i++) {
						const rgb = [0, 1, 2].map(
							(c) => colourArray[i * 3 + c],
						);
						rgb.forEach(feed);
						colours.add(rgb.map((v) => v.toFixed(6)).join(","));
					}
				const box = mesh.boundingBox;
				const sphere = mesh.boundingSphere;
				groupBounds.push(
					...box.min.toArray(),
					...box.max.toArray(),
					...sphere.center.toArray(),
					sphere.radius,
				);
			}
			const rootBox = root.boundingBoxViewport[viewportId];
			return {
				nodes,
				occurrences,
				groups: meshes.length,
				colours: colours.size,
				slots: hash.toString(16),
				matrixError,
				ownMultiplies,
				groupBounds,
				rootBounds: [...rootBox.min, ...rootBox.max],
			};
		}, nodes);
		// Moves: the loaded root gets a translation, once through
		// `updateNodeTransformation` and once through a full update. Both
		// passes must move every slot and every box, with one box transform
		// per occurrence.
		const moves: Move[] = [];
		for (const [i, how] of (
			["transformation", "update"] as const
		).entries()) {
			const offset: [number, number, number] = [3 * (i + 1), -2, 1.5];
			const boxesBefore = await page.evaluate(snapshotBoxes);
			await cdp.send("Profiler.takePreciseCoverage");
			await page.evaluate(
				({how, offset}) => {
					const root = (window as any).__ss10782;
					const viewport = (window as any).__probe.viewport;
					const matrix = new Float32Array(16);
					matrix[0] = matrix[5] = matrix[10] = matrix[15] = 1;
					matrix.set(offset, 12);
					const now = performance.now;
					const frozen = now.call(performance);
					performance.now = () => frozen;
					try {
						root.addTransformation({
							id: `ss10782-move-${how}`,
							matrix,
						});
						if (how === "transformation")
							viewport.updateNodeTransformation(root);
						else {
							root.updateVersion();
							viewport.update();
						}
					} finally {
						performance.now = now;
					}
				},
				{how, offset},
			);
			const counts = countsOf(
				(await cdp.send("Profiler.takePreciseCoverage")).result,
				origin,
			);
			const boxesAfter = await page.evaluate(snapshotBoxes);
			let boxError = 0;
			const shift = (values: number[], j: number) =>
				values[j] + offset[j % 3];
			const compare = (before: number[], after: number[]) => {
				if (before.length !== after.length) boxError = Infinity;
				else
					after.forEach((value, j) => {
						boxError = Math.max(
							boxError,
							Math.abs(value - shift(before, j)),
						);
					});
			};
			compare(boxesBefore.nodes, boxesAfter.nodes);
			compare(boxesBefore.groups, boxesAfter.groups);
			compare(boxesBefore.root, boxesAfter.root);
			moves.push({
				how,
				counts,
				matrixError: boxesAfter.matrixError,
				boxError,
			});
		}
		return {scene, first, second, moves};
	} finally {
		await page.evaluate(() => (window as any).__count.release());
	}
}

test("SS-10782 conversion of instanced occurrences", async ({browser}) => {
	const runs: Record<string, Run> = {};
	const scenes: [string, Buffer][] = [
		["instances", instancesGlb(5000)],
		["facade-shared", facadeGlb()],
	];
	for (const [name, body] of scenes) {
		const page = await browser.newPage();
		runs[name] = await convert(page, body);
		await page.close();
	}
	// SS10782_TOP=1 prints the counts and the most-called functions.
	if (process.env.SS10782_TOP) console.log(JSON.stringify(runs, null, 1));
	const context = JSON.stringify(runs, (key, value) =>
		key === "top" || key === "groupBounds" ? undefined : value,
	);

	for (const [name, run] of Object.entries(runs)) {
		const before = BEFORE[name];
		expect(before, `${name}: no BEFORE record`).toBeDefined();
		const {scene, first, second, moves} = run;
		// A moved parent moves every slot, node box and group box, and
		// transforms each occurrence's box once (no second refresh).
		for (const move of moves) {
			const moveContext = `${name} ${move.how}: ${context}`;
			expect(move.matrixError, moveContext).toBeLessThanOrEqual(1e-4);
			expect(move.boxError, moveContext).toBeLessThanOrEqual(1e-4);
			expect(move.counts.boxTransforms, moveContext).toBe(
				scene.occurrences,
			);
			expect(move.counts.tinyColor, moveContext).toBe(0);
		}
		// The same scene as counted, converted to the same slots.
		expect(scene.nodes, context).toBe(before.scene.nodes);
		expect(scene.groups, context).toBe(before.scene.groups);
		expect(scene.occurrences, context).toBe(before.scene.occurrences);
		expect(scene.colours, context).toBe(before.scene.colours);
		expect(scene.slots, context).toBe(before.scene.slots);
		// Float32 values up to about 140: a few units in the last place.
		expect(scene.matrixError, context).toBeLessThanOrEqual(1e-4);
		scene.groupBounds.forEach((value, i) =>
			expect(
				Math.abs(value - before.scene.groupBounds[i]),
				context,
			).toBeLessThanOrEqual(1e-5),
		);
		scene.rootBounds.forEach((value, i) =>
			expect(
				Math.abs(value - before.scene.rootBounds[i]),
				context,
			).toBeLessThanOrEqual(1e-5),
		);

		// The ticket's limits as ratios of its harness counts: instances
		// at most 2.0M of 3.53M calls (57%), facade-shared at most 2.6M of
		// 4.22M (62%). Applied to this window's `BEFORE`.
		expect(first.calls, context).toBeLessThanOrEqual(
			before.calls * (name === "instances" ? 0.57 : 0.62),
		);
		// Each world matrix once: one multiply per tree node (the scene
		// tree's own root and the loaded root's parent included), plus the
		// node tree's own `nodeMatrix` product of its T, R and S, which the
		// pass reads once per node.
		expect(first.mat4Multiply, context).toBeLessThanOrEqual(
			scene.nodes + 2 + scene.ownMultiplies,
		);
		// ...and the counter still sees them (the pattern matches the bundle).
		expect(first.mat4Multiply, context).toBeGreaterThanOrEqual(scene.nodes);
		// One colour conversion (3 TinyColor objects) per distinct colour.
		// The rest is the material loading's own, the same as before
		// (BEFORE minus 3 per occurrence).
		expect(first.tinyColor, context).toBeLessThanOrEqual(
			before.tinyColor - 3 * scene.occurrences + 3 * scene.colours,
		);
		expect(first.tinyColor, context).toBeGreaterThanOrEqual(
			3 * scene.colours,
		);
		// One box transform per occurrence (the slot's, which the node's
		// viewport box reuses).
		expect(first.boxTransforms, context).toBe(scene.occurrences);
		// A second update without changes converts nothing: it stays at
		// the walk it was (the skip-unchanged path, SS-10564). A getter that
		// V8 inlines is not counted, and that differs between builds, so
		// the walk may count a few reads per node more or less. A conversion
		// would be far above: the first update is 200 to 350 per node.
		expect(second.calls, context).toBeLessThanOrEqual(
			before.secondCalls + 5 * scene.nodes,
		);
		expect(
			second.tinyColor + second.boxTransforms + second.mat4Multiply,
			context,
		).toBe(0);
	}
});
