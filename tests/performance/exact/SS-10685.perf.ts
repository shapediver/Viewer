import {expect, type CDPSession, type Page} from "@playwright/test";
import {ASSET_HOST, open, test} from "./harness";

/**
 * SS-10685: two walks over every vertex that the glTF data makes needless.
 *
 * 1. Point and line objects got no bounds from the glTF data (only triangle
 *    meshes did). three.js then computed the bounding sphere of every one at
 *    the first frame's culling, walking each vertex twice (`getX`). The
 *    Viewer already has the box from the POSITION accessor's min/max.
 * 2. Instancing detection walked every vertex of large meshes of equal
 *    vertex count (`computeCentroid`, `computeAcceptInvariants`) only to
 *    derive an upper bound for the accept tolerance. The accessor min/max
 *    give a bound that is at least as large.
 *
 * Counted with V8 precise coverage over the load and the first frame that
 * draws, by function name (class method names survive the bundle).
 */

type Primitive = {
	name: string;
	mode: number;
	positions: Float32Array;
	indices?: Uint32Array;
	translation: number[];
};

/** One node and one mesh per primitive; POSITION has min/max as glTF requires. */
function glb(primitives: Primitive[]): Buffer {
	const chunks: Buffer[] = [];
	let offset = 0;
	const bufferViews: object[] = [];
	const accessors: object[] = [];
	const meshes: object[] = [];
	const nodes: object[] = [{name: "root", children: [] as number[]}];
	for (const primitive of primitives) {
		const min = [Infinity, Infinity, Infinity];
		const max = [-Infinity, -Infinity, -Infinity];
		for (let i = 0; i < primitive.positions.length; i++) {
			min[i % 3] = Math.min(min[i % 3], primitive.positions[i]);
			max[i % 3] = Math.max(max[i % 3], primitive.positions[i]);
		}
		const attributes: Record<string, number> = {POSITION: accessors.length};
		const data = Buffer.from(primitive.positions.buffer);
		bufferViews.push({
			buffer: 0,
			byteOffset: offset,
			byteLength: data.length,
		});
		accessors.push({
			bufferView: bufferViews.length - 1,
			componentType: 5126,
			count: primitive.positions.length / 3,
			type: "VEC3",
			min,
			max,
		});
		chunks.push(data);
		offset += data.length;
		let indices: number | undefined;
		if (primitive.indices) {
			const indexData = Buffer.from(primitive.indices.buffer);
			bufferViews.push({
				buffer: 0,
				byteOffset: offset,
				byteLength: indexData.length,
			});
			indices = accessors.length;
			accessors.push({
				bufferView: bufferViews.length - 1,
				componentType: 5125,
				count: primitive.indices.length,
				type: "SCALAR",
			});
			chunks.push(indexData);
			offset += indexData.length;
		}
		meshes.push({
			primitives: [{attributes, indices, mode: primitive.mode}],
		});
		(nodes[0] as {children: number[]}).children.push(nodes.length);
		nodes.push({
			name: primitive.name,
			mesh: meshes.length - 1,
			translation: primitive.translation,
		});
	}
	const bin = Buffer.concat(chunks);
	let text = JSON.stringify({
		asset: {version: "2.0"},
		scene: 0,
		scenes: [{nodes: [0]}],
		nodes,
		meshes,
		accessors,
		bufferViews,
		buffers: [{byteLength: bin.length}],
	});
	while (text.length % 4) text += " ";
	const json = Buffer.from(text, "utf8");
	const header = Buffer.alloc(12);
	header.writeUInt32LE(0x46546c67, 0);
	header.writeUInt32LE(2, 4);
	header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
	const chunk = (type: number, data: Buffer) => {
		const head = Buffer.alloc(8);
		head.writeUInt32LE(data.length, 0);
		head.writeUInt32LE(type, 4);
		return Buffer.concat([head, data]);
	};
	return Buffer.concat([
		header,
		chunk(0x4e4f534a, json),
		chunk(0x004e4942, bin),
	]);
}

/** mulberry32, so the fixture is the same on every run */
function random(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const POINT_OBJECTS = 10;
const POINTS_EACH = 20_000;
const LINE_OBJECTS = 200;
const SEGMENTS_EACH = 24;

/** Points on a unit sphere shell (Fibonacci): the tight sphere is the box's inscribed one. */
function shell(count: number): Float32Array {
	const positions = new Float32Array(count * 3);
	const golden = Math.PI * (3 - Math.sqrt(5));
	for (let i = 0; i < count; i++) {
		const y = 1 - (2 * (i + 0.5)) / count;
		const radius = Math.sqrt(1 - y * y);
		const angle = golden * i;
		positions[i * 3] = Math.cos(angle) * radius;
		positions[i * 3 + 1] = y;
		positions[i * 3 + 2] = Math.sin(angle) * radius;
	}
	return positions;
}

function pointsAndLines(): Buffer {
	const primitives: Primitive[] = [];
	for (let i = 0; i < POINT_OBJECTS; i++)
		primitives.push({
			name: `p${i}`,
			mode: 0,
			positions: shell(POINTS_EACH),
			translation: [i * 5, 0, 0],
		});
	const rnd = random(7);
	for (let i = 0; i < LINE_OBJECTS; i++) {
		const positions = new Float32Array(SEGMENTS_EACH * 2 * 3);
		for (let s = 0; s < SEGMENTS_EACH; s++) {
			// line list: segment s from vertex 2s to 2s+1, all in the plane z = 0
			positions.set(
				s === 0 ? [0.25, 0.25, 0] : [rnd() * 0.5, rnd() * 0.5, 0],
				s * 6,
			);
			positions.set([rnd() * 0.5, rnd() * 0.5, 0], s * 6 + 3);
		}
		primitives.push({
			name: `l${i}`,
			mode: 1,
			positions,
			translation: [(i % 20) * 3, -4 - Math.floor(i / 20) * 3, 0],
		});
	}
	return glb(primitives);
}

const GRID = 200;

/** Four equally sized grids with different heights: no two are copies. */
function grids(): Buffer {
	const primitives: Primitive[] = [];
	const indices = new Uint32Array((GRID - 1) * (GRID - 1) * 6);
	let k = 0;
	for (let y = 0; y < GRID - 1; y++)
		for (let x = 0; x < GRID - 1; x++) {
			const a = y * GRID + x;
			indices.set([a, a + GRID, a + 1, a + 1, a + GRID, a + GRID + 1], k);
			k += 6;
		}
	for (let g = 0; g < 4; g++) {
		const positions = new Float32Array(GRID * GRID * 3);
		for (let y = 0; y < GRID; y++)
			for (let x = 0; x < GRID; x++) {
				const i = (y * GRID + x) * 3;
				positions[i] = x * 0.1;
				positions[i + 1] = y * 0.1;
				positions[i + 2] =
					Math.sin((x + g * 3) * 0.13 * (g + 1)) *
					Math.cos(y * 0.07 * (g + 2)) *
					(1 + g);
			}
		primitives.push({
			name: `g${g}`,
			mode: 4,
			positions,
			indices,
			translation: [g * 25, 0, 0],
		});
	}
	return glb(primitives);
}

type Counts = Record<string, number>;

/** Calls (`calls`) or executed blocks (`blocks`) per function name, viewer bundle only. */
async function takeCoverage(
	cdp: CDPSession,
	origin: string,
): Promise<{calls: Counts; blocks: Counts}> {
	const {result} = await cdp.send("Profiler.takePreciseCoverage");
	const calls: Counts = {};
	const blocks: Counts = {};
	for (const script of result) {
		if (!script.url.startsWith(origin)) continue;
		for (const fn of script.functions) {
			const first = fn.ranges[0];
			if (!first || first.count === 0 || !fn.functionName) continue;
			calls[fn.functionName] =
				(calls[fn.functionName] ?? 0) + first.count;
			for (const range of fn.ranges)
				blocks[fn.functionName] =
					(blocks[fn.functionName] ?? 0) + range.count;
		}
	}
	return {calls, blocks};
}

async function start(page: Page, name: string, body: Buffer) {
	await page.route(`${ASSET_HOST}/${name}`, (route) =>
		route.fulfill({status: 200, contentType: "model/gltf-binary", body}),
	);
	await open(page);
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Profiler.enable");
	await cdp.send("Profiler.startPreciseCoverage", {
		callCount: true,
		detailed: true,
	});
	await page.evaluate(async () => {
		await (window as any).__perf.create({shadows: false});
	});
	return cdp;
}

/**
 * Loads the file, adds it, and waits for the first frame that draws. The
 * counted window starts before the load. `performance.now` stands still in
 * it, so progress events and time slices do not make the counts depend on
 * the speed of the machine.
 */
async function load(page: Page, cdp: CDPSession, name: string) {
	const origin = new URL(page.url()).origin;
	await cdp.send("Profiler.takePreciseCoverage");
	const info = await page.evaluate(async (href) => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const now = performance.now;
		const frozen = now.call(performance);
		performance.now = () => frozen;
		let root: any;
		try {
			root = await SDV.DataEngine.instance.loadContent({
				format: "glb",
				href,
			});
		} finally {
			performance.now = now;
		}
		SDV.sceneTree.addNode(root);
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		perf.viewport.show = true;

		const viewportId = perf.viewport.id;
		const nodes: any[] = [];
		root.traverse((node: any) => {
			if (node.data?.length) nodes.push(node);
		});
		const objects = (predicate: (o: any) => boolean) => {
			const found: any[] = [];
			for (const node of nodes)
				node.convertedObject[viewportId]?.traverse((o: any) => {
					if (predicate(o)) found.push(o);
				});
			return found;
		};
		const isPointOrLine = (o: any) => o.isPoints || o.isLine;
		// before the first frame
		const withoutSphere = objects(isPointOrLine).filter(
			(o) => !o.geometry.boundingSphere,
		).length;

		await perf.viewport.camera.zoomTo(undefined, {duration: 0});
		await perf.nextFrame();
		return {
			withoutSphere,
			pointOrLine: objects(isPointOrLine).length,
			instanced: objects((o) => o.userData.isInstanced).length,
			meshes: perf.renders[perf.renders.length - 1].meshes,
			draws: perf.renders[perf.renders.length - 1].calls,
			radii: objects((o) => o.isPoints).map((o: any) => {
				// box of the vertices, read from the array (no getX call)
				const array: Float32Array =
					o.geometry.attributes.position.array;
				const min = [Infinity, Infinity, Infinity];
				const max = [-Infinity, -Infinity, -Infinity];
				for (let i = 0; i < array.length; i++) {
					min[i % 3] = Math.min(min[i % 3], array[i]);
					max[i % 3] = Math.max(max[i % 3], array[i]);
				}
				const half =
					Math.hypot(
						max[0] - min[0],
						max[1] - min[1],
						max[2] - min[2],
					) / 2;
				return o.geometry.boundingSphere
					? o.geometry.boundingSphere.radius / half
					: -1;
			}),
		};
	}, `${ASSET_HOST}/${name}`);
	return {...info, ...(await takeCoverage(cdp, origin))};
}

test("SS-10685 point and line objects take their bounds from the glTF data", async ({
	page,
}) => {
	const cdp = await start(page, "ss10685-points.glb", pointsAndLines());
	const run = await load(page, cdp, "ss10685-points.glb");
	const picked = await page.evaluate(() => {
		const perf = (window as any).__perf;
		const hit = (origin: number[]) => {
			const result = perf.viewport.raytraceScene(origin, [0, 0, -1]);
			return result[0]?.node.name ?? "-";
		};
		// p3 has a vertex at the top of its shell (x = 15, y = 1). Lines are
		// not hit by raytraceScene (on development either), so only points.
		return [hit([15, 1, 10])];
	});
	const context = JSON.stringify({
		picked,
		withoutSphere: run.withoutSphere,
		pointOrLine: run.pointOrLine,
		draws: run.draws,
		getX: run.calls.getX,
		computeBoundingSphere: run.calls.computeBoundingSphere,
		radii: run.radii,
	});

	// The fixture: 10 point objects and 200 line objects, all drawn.
	expect(run.pointOrLine, context).toBe(POINT_OBJECTS + LINE_OBJECTS);
	// The 200 line objects share a material: one batch draws them (SS-10561).
	expect(run.draws, context).toBeGreaterThanOrEqual(POINT_OBJECTS + 1);

	// Every geometry has a sphere before the first frame.
	expect(run.withoutSphere, context).toBe(0);
	// Nothing walks the vertices for a bounding sphere (two passes over
	// 10 x 20,000 points and 200 x 48 vertices before).
	expect(run.calls.getX ?? 0, context).toBeLessThan(1000);
	// The sphere is the box's sphere, not the tight one.
	expect(run.radii.length, context).toBe(POINT_OBJECTS);
	for (const ratio of run.radii)
		expect(Math.abs(ratio - 1), context).toBeLessThan(1e-6);

	// Picking is unchanged: a ray at one point hits that object.
	expect(picked[0], context).toBe("p3");
});

test("SS-10685 instancing detection does not walk the vertices of large meshes", async ({
	page,
}) => {
	const cdp = await start(page, "ss10685-grids.glb", grids());
	const run = await load(page, cdp, "ss10685-grids.glb");
	const walked =
		(run.blocks.computeCentroid ?? 0) +
		(run.blocks.computeAcceptInvariants ?? 0);
	const context = JSON.stringify({
		walked,
		instanced: run.instanced,
		meshes: run.meshes,
		draws: run.draws,
	});

	// No two grids are copies: nothing is instanced, all four are drawn.
	expect(run.instanced, context).toBe(0);
	expect(run.draws, context).toBeGreaterThanOrEqual(1);
	// About 4 x 2 x 40,000 blocks before.
	expect(walked, context).toBeLessThan(1000);
});
