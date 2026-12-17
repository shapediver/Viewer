import {expect, test} from "@playwright/test";
import {IntersectionEngine} from "@shapediver/viewer.rendering-engine.intersection-engine";
import {
	GeometryData,
	MaterialBasicLineData,
	Tree,
	TreeNode,
} from "@shapediver/viewer.shared.node-tree";
import {EventEngine, EVENTTYPE} from "@shapediver/viewer.shared.services";
import * as THREE from "three";
import {LineMaterial} from "three/examples/jsm/lines/LineMaterial.js";
import {LineSegments2} from "three/examples/jsm/lines/LineSegments2.js";
import {LineSegmentsGeometry} from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import {InteractionData} from "../../features/interaction/src/implementation/InteractionData";
import {IntersectionManager} from "../../features/interaction/src/implementation/IntersectionManager";

/**
 * Picking a node with many line geometry data (SS-10844): the lines are
 * counted by how often their `raycast` runs, not by time. Every scenario
 * stands at its own x, and a ray along z at that x only meets that scenario.
 */

const VIEWPORT = "viewport";
const LINES = 100;
const VISIBLE_LINES = 10;

const raycasts = new Map<THREE.Object3D, number>();
const addedNodes: TreeNode[] = [];

type Scenario = {
	node: TreeNode;
	data: GeometryData[];
	objects: THREE.Object3D[];
};

/** A node whose geometry data each convert to one object below the node. */
function addNode(
	name: string,
	objects: THREE.Object3D[],
	interactive = false,
	/** objects in the converted group that belong to none of the data */
	unowned: THREE.Object3D[] = [],
): Scenario {
	const node = new TreeNode(name, Tree.instance.root);
	addedNodes.push(node);
	const group = new THREE.Group();
	for (const object of unowned) group.add(object);
	const data: GeometryData[] = [];
	for (const object of objects) {
		// the engines only read the converted object, so the primitive is a stub
		const primitive = {boundingBox: {clone: () => ({})}};
		const geometryData = new GeometryData(primitive as never);
		const holder = new THREE.Group() as THREE.Group & {
			SDid?: string;
			SDversion?: string;
		};
		holder.SDid = geometryData.id;
		holder.SDversion = geometryData.version;
		holder.add(object);
		group.add(holder);
		geometryData.convertedObject[VIEWPORT] = holder;
		node.addData(geometryData);
		data.push(geometryData);
	}
	if (interactive) node.addData(new InteractionData({}));
	node.convertedObject[VIEWPORT] = group;
	group.updateMatrixWorld(true);
	return {node, data, objects};
}

/** Counts the calls of `raycast` of the object. */
function counted<T extends THREE.Object3D>(object: T): T {
	const raycast = object.raycast.bind(object);
	object.raycast = (raycaster, intersects) => {
		raycasts.set(object, (raycasts.get(object) ?? 0) + 1);
		raycast(raycaster, intersects);
	};
	return object;
}

const lineGeometry = (x: number, z: number) =>
	new THREE.BufferGeometry().setFromPoints([
		new THREE.Vector3(x - 0.5, 0, z),
		new THREE.Vector3(x + 0.5, 0, z),
	]);

/** A line through the ray at (x, 0) at the given depth. */
function line(x: number, z: number, opacity: number): THREE.Line {
	return counted(
		new THREE.Line(
			lineGeometry(x, z),
			new THREE.LineBasicMaterial({transparent: true, opacity}),
		),
	);
}

/** Cases of the skip rule: one node at its own x for each. */
const THRESHOLD = 0.01;
const edgeCases: {
	name: string;
	x: number;
	make: (x: number) => THREE.Object3D;
	/** opacity of the material of the geometry data, if it has one */
	dataOpacity?: number;
	raycast: boolean;
}[] = [
	{
		name: "opacity at the threshold is skipped",
		x: 60,
		make: (x) => line(x, 0, THRESHOLD),
		raycast: false,
	},
	{
		name: "opacity above the threshold is raycast",
		x: 70,
		make: (x) => line(x, 0, 0.02),
		raycast: true,
	},
	{
		name: "a material array with every entry at or below is skipped",
		x: 80,
		make: (x) => {
			const object = line(x, 0, 0);
			object.material = [
				new THREE.LineBasicMaterial({transparent: true, opacity: 0}),
				new THREE.LineBasicMaterial({
					transparent: true,
					opacity: THRESHOLD,
				}),
			];
			return object;
		},
		raycast: false,
	},
	{
		name: "a material array with one entry above is raycast",
		x: 90,
		make: (x) => {
			const object = line(x, 0, 0);
			object.material = [
				new THREE.LineBasicMaterial({transparent: true, opacity: 0}),
				new THREE.LineBasicMaterial({transparent: true, opacity: 1}),
			];
			return object;
		},
		raycast: true,
	},
	{
		name: "invisible points are skipped",
		x: 100,
		make: (x) =>
			counted(
				new THREE.Points(
					new THREE.BufferGeometry().setFromPoints([
						new THREE.Vector3(x, 0, 0),
					]),
					new THREE.PointsMaterial({transparent: true, opacity: 0}),
				),
			),
		raycast: false,
	},
	{
		// an effect (hover color, pulse) replaces the three.js material only
		name: "a line whose geometry data is invisible is skipped, whatever its three.js material shows",
		x: 170,
		make: (x) => line(x, 0, 1),
		dataOpacity: 0,
		raycast: false,
	},
	{
		name: "a line whose geometry data is visible is raycast, whatever its three.js material shows",
		x: 180,
		make: (x) => line(x, 0, 0),
		dataOpacity: 1,
		raycast: true,
	},
	{
		name: "invisible fat line segments are skipped",
		x: 190,
		make: (x) => {
			const geometry = new LineSegmentsGeometry();
			geometry.setPositions([x - 0.5, 0, 0, x + 0.5, 0, 0]);
			const object = new LineSegments2(
				geometry,
				new LineMaterial({transparent: true, opacity: 0}),
			);
			// the real raycast needs the camera of the raycaster: count only
			object.raycast = () => {
				raycasts.set(object, (raycasts.get(object) ?? 0) + 1);
			};
			return object;
		},
		raycast: false,
	},
	{
		name: "invisible line segments are skipped",
		x: 110,
		make: (x) =>
			counted(
				new THREE.LineSegments(
					lineGeometry(x, 0),
					new THREE.LineBasicMaterial({
						transparent: true,
						opacity: 0,
					}),
				),
			),
		raycast: false,
	},
];
const edgeScenarios = new Map<string, Scenario>();

function plane(x: number, z: number, opacity: number): THREE.Mesh {
	const object = new THREE.Mesh(
		new THREE.PlaneGeometry(2, 2),
		new THREE.MeshBasicMaterial({
			transparent: true,
			opacity,
			side: THREE.DoubleSide,
		}),
	);
	object.position.set(x, 0, z);
	return object;
}

function rayAt(x: number) {
	return {
		origin: [x, 0, -100] as [number, number, number],
		direction: [0, 0, 1] as [number, number, number],
	};
}

function lineRaycasts(objects: THREE.Object3D[]): number {
	return objects.reduce((sum, o) => sum + (raycasts.get(o) ?? 0), 0);
}

/**
 * A plane of a node (non-interactive by default) that is drawn through a
 * static `THREE.BatchedMesh`, filled the way `MaterialBatchManager` does: the
 * hidden source mesh points to the batch, the batch maps instances to node and
 * data. `asLineSegments` sets the flags of `BatchedLines` on the batch.
 */
function batchedPlane(
	x: number,
	z: number,
	opacity: number,
	interactive = false,
	asLineSegments = false,
	asSmoothLines = false,
): Scenario {
	const source = plane(x, 0, opacity);
	source.visible = false;
	const scenario = addNode(`batched plane ${x}`, [source], interactive);
	const batch = new THREE.BatchedMesh(
		1,
		4,
		6,
		new THREE.MeshBasicMaterial({
			transparent: true,
			opacity,
			side: THREE.DoubleSide,
		}),
	);
	// flags of `BatchedLines`; the plane geometry keeps the ray hit simple
	if (asLineSegments)
		Object.assign(batch, {isLine: true, isLineSegments: true});
	// a smooth batch (SS-10875) is a mesh and a line, and not `isLineSegments`
	if (asSmoothLines)
		Object.assign(batch, {
			isMesh: true,
			isLine: true,
			isLineSegments: false,
		});
	const geometryId = batch.addGeometry(new THREE.PlaneGeometry(2, 2));
	const instanceId = batch.addInstance(geometryId);
	batch.setMatrixAt(instanceId, new THREE.Matrix4().makeTranslation(x, 0, z));
	batch.updateMatrixWorld(true);
	const geometry = scenario.data[0];
	batch.userData.batchNodes = [scenario.node];
	batch.userData.batchKeys = [`${scenario.node.id}:${geometry.id}`];
	batch.userData.batchGeometries = [geometry];
	source.userData.batchedMesh = batch;
	source.userData.batchId = instanceId;
	return scenario;
}

// The engines read the tree when they are first asked, so it is built once.
let invisibleLines: Scenario;
let visibleLines: Scenario;
let unmatched: Scenario;
let unownedLine: THREE.Line;
let ownInvisibleLine: Scenario;
let invisibleSmoothBatch: Scenario;
let visibleSmoothBatch: Scenario;

test.beforeAll(() => {
	invisibleLines = addNode(
		"invisible lines",
		Array.from({length: LINES}, (_, i) => line(0, i, 0)),
	);
	visibleLines = addNode(
		"visible lines",
		Array.from({length: VISIBLE_LINES}, (_, i) => line(10, i, 1)),
	);
	addNode("opaque mesh", [plane(20, 0, 1)]);
	addNode("lines behind the mesh", [line(20, 10, 1)], true);
	addNode("invisible mesh", [plane(30, 0, 0)], true);
	addNode("plain invisible mesh", [plane(40, 0, 0)]);
	unownedLine = line(50, 20, 1);
	unmatched = addNode(
		"unmatched",
		Array.from({length: 3}, (_, i) => line(50, i, 1)),
		false,
		[unownedLine],
	);
	for (const c of edgeCases) {
		const scenario = addNode(c.name, [c.make(c.x)]);
		if (c.dataOpacity !== undefined) {
			scenario.data[0].material = new MaterialBasicLineData({
				opacity: c.dataOpacity,
			});
			// the rendering engine writes the id to the object it makes
			scenario.objects[0].userData.SDid = scenario.data[0].id;
			scenario.objects[0].userData.SDversion = scenario.data[0].version;
		}
		edgeScenarios.set(c.name, scenario);
	}
	// an interactive opaque mesh at z = 0 behind a batched plane at z = -10
	addNode("behind invisible batched plane", [plane(120, 0, 1)], true);
	batchedPlane(120, -10, 0);
	addNode("behind opaque batched plane", [plane(130, 0, 1)], true);
	batchedPlane(130, -10, 1);
	addNode("behind invisible batched lines", [plane(140, 0, 1)], true);
	batchedPlane(140, -10, 0, true, true);
	addNode("behind visible batched lines", [plane(150, 0, 1)], true);
	batchedPlane(150, -10, 1, true, true);
	addNode("behind invisible smooth batched lines", [plane(200, 0, 1)], true);
	invisibleSmoothBatch = batchedPlane(200, -10, 0, true, false, true);
	addNode("behind visible smooth batched lines", [plane(210, 0, 1)], true);
	visibleSmoothBatch = batchedPlane(210, -10, 1, true, false, true);
	// an interactive node with an invisible line in front of its own plane
	ownInvisibleLine = addNode(
		"own invisible line",
		[line(160, 0, 0), plane(160, 10, 1)],
		true,
	);
	refreshEngines();
});

test.afterAll(() => {
	for (const node of addedNodes) Tree.instance.root.removeChild(node);
	addedNodes.length = 0;
	refreshEngines();
});

/** What the viewport does after the scene changed: the engines read the tree again. */
function refreshEngines() {
	Tree.instance.root.updateVersion();
	EventEngine.instance.emitEvent(EVENTTYPE.VIEWPORT.VIEWPORT_UPDATED, {
		id: "refresh",
		viewportId: VIEWPORT,
	} as never);
}

/** Every recorded object is a line: meshes are not judged. */
function expectOnlyLines(states: Map<GeometryData | THREE.Object3D, boolean>) {
	for (const key of states.keys())
		if (!(key instanceof GeometryData)) expect(key.type).toBe("Line");
}

test.describe("raycasts of lines and points (SS-10844)", () => {
	test("invisible lines are not raycast by closestSceneGeometryDistance", () => {
		raycasts.clear();
		const distance =
			IntersectionManager.instance.closestSceneGeometryDistance(
				rayAt(0),
				VIEWPORT,
			);
		const count = lineRaycasts(invisibleLines.objects);
		console.log(`invisible lines raycast: ${count}`);
		expect(count).toBe(0);
		expect(distance).toBe(Infinity);
		// positive control: without the option the lines are candidates and raycast
		raycasts.clear();
		const all = IntersectionEngine.instance.intersect(rayAt(0), VIEWPORT);
		expect(lineRaycasts(invisibleLines.objects)).toBe(LINES);
		expect(all.length).toBe(LINES);
	});

	test("visible lines are still raycast by the engine but do not occlude (SS-10915)", () => {
		raycasts.clear();
		const hits = IntersectionEngine.instance.intersect(
			rayAt(10),
			VIEWPORT,
			undefined,
			{skipInvisibleLinesAndPointsBelow: THRESHOLD},
		);
		expect(hits.length).toBe(VISIBLE_LINES);
		expect(lineRaycasts(visibleLines.objects)).toBe(VISIBLE_LINES);
		raycasts.clear();
		expect(
			IntersectionManager.instance.closestSceneGeometryDistance(
				rayAt(10),
				VIEWPORT,
			),
		).toBe(Infinity);
		// lines never occlude, so they are not raycast for the check
		expect(lineRaycasts(visibleLines.objects)).toBe(0);
	});

	test("visible batched lines in front of an interactive mesh do not occlude", () => {
		// the interactive plane at z = 0 is the closest occluder, not the
		// batched visible lines at z = -10
		expect(
			IntersectionManager.instance.closestSceneGeometryDistance(
				rayAt(150),
				VIEWPORT,
			),
		).toBeCloseTo(100);
	});

	test("visible smooth batched lines in front of an interactive mesh do not occlude", () => {
		expect(
			IntersectionManager.instance.closestSceneGeometryDistance(
				rayAt(210),
				VIEWPORT,
			),
		).toBeCloseTo(100);
	});

	test("the hits of the interaction managers leave out invisible lines of an interactive node", () => {
		const options = {skipInvisibleLinesAndPointsBelow: THRESHOLD};
		const distances = (skip: boolean) =>
			IntersectionManager.instance
				.intersect(
					rayAt(160),
					VIEWPORT,
					[() => true],
					skip ? options : undefined,
				)
				.map((hit) =>
					hit.type === "RayTracingIntersection" ? hit.distance : NaN,
				);
		// without the option the invisible line at z = 0 is the closest hit
		expect(Math.min(...distances(false))).toBeCloseTo(100);
		// with it only the plane at z = 10 is left
		const kept = distances(true);
		expect(kept.length).toBeGreaterThan(0);
		kept.forEach((distance) => expect(distance).toBeCloseTo(110));
	});

	test("the hits of the interaction managers leave out invisible batched lines", () => {
		const distances = (skip: boolean) =>
			IntersectionManager.instance
				.intersect(
					rayAt(140),
					VIEWPORT,
					[() => true],
					skip
						? {skipInvisibleLinesAndPointsBelow: THRESHOLD}
						: undefined,
				)
				.map((hit) =>
					hit.type === "RayTracingIntersection" ? hit.distance : NaN,
				);
		// the invisible batched lines at z = -10 are hits without the option
		expect(Math.min(...distances(false))).toBeCloseTo(90);
		// with it only the interactive plane at z = 0 is left
		const kept = distances(true);
		expect(kept.length).toBeGreaterThan(0);
		kept.forEach((distance) => expect(distance).toBeCloseTo(100));
	});

	for (const c of edgeCases)
		test(`skip rule: ${c.name}`, () => {
			raycasts.clear();
			IntersectionEngine.instance.intersect(
				rayAt(c.x),
				VIEWPORT,
				undefined,
				{
					skipInvisibleLinesAndPointsBelow: THRESHOLD,
				},
			);
			const count = lineRaycasts(edgeScenarios.get(c.name)!.objects);
			expect(count).toBe(c.raycast ? 1 : 0);
		});

	test("the lines judged by their geometry data are recorded with their state", () => {
		// the nodes of these lines are not interactive: the engine records
		const states = new Map<GeometryData | THREE.Object3D, boolean>();
		for (const x of [60, 70, 170, 180])
			IntersectionEngine.instance.intersect(
				rayAt(x),
				VIEWPORT,
				undefined,
				{
					skipInvisibleLinesAndPointsBelow: THRESHOLD,
					lineStates: states,
				},
			);
		const invisible = edgeScenarios.get(
			"a line whose geometry data is invisible is skipped, whatever its three.js material shows",
		)!.data[0];
		const visible = edgeScenarios.get(
			"a line whose geometry data is visible is raycast, whatever its three.js material shows",
		)!.data[0];
		expect(states.get(invisible)).toBe(true);
		expect(states.get(visible)).toBe(false);
		// a line without geometry data is recorded by the object, judged by
		// its three.js material
		const fallbackInvisible = edgeScenarios.get(
			"opacity at the threshold is skipped",
		)!.objects[0];
		const fallbackVisible = edgeScenarios.get(
			"opacity above the threshold is raycast",
		)!.objects[0];
		expect(states.get(fallbackInvisible)).toBe(true);
		expect(states.get(fallbackVisible)).toBe(false);
		// without the option nothing is recorded
		const none = new Map<GeometryData | THREE.Object3D, boolean>();
		IntersectionEngine.instance.intersect(rayAt(170), VIEWPORT, undefined, {
			lineStates: none,
		});
		expect(none.size).toBe(0);
	});

	test("the interaction manager records the state of the lines of its interactive nodes", () => {
		const states = new Map<GeometryData | THREE.Object3D, boolean>();
		IntersectionManager.instance.intersect(
			rayAt(160),
			VIEWPORT,
			[() => true],
			{skipInvisibleLinesAndPointsBelow: THRESHOLD, lineStates: states},
		);
		// the invisible line of the interactive node has no geometry data
		// material: it is judged by its three.js material and recorded
		// by the object
		expect(states.get(ownInvisibleLine.objects[0])).toBe(true);
		// only lines are recorded, no mesh (the other interactive lines the
		// ray can reach are judged too)
		expectOnlyLines(states);
		states.clear();
		// give it one: the state is recorded by the geometry data
		const data = ownInvisibleLine.data[0];
		data.material = new MaterialBasicLineData({opacity: 0});
		ownInvisibleLine.objects[0].userData.SDid = data.id;
		try {
			IntersectionManager.instance.intersect(
				rayAt(160),
				VIEWPORT,
				[() => true],
				{
					skipInvisibleLinesAndPointsBelow: THRESHOLD,
					lineStates: states,
				},
			);
			expect(states.get(data)).toBe(true);
			expectOnlyLines(states);
			expect(states.has(ownInvisibleLine.objects[0])).toBe(false);
		} finally {
			data.material = null;
			delete ownInvisibleLine.objects[0].userData.SDid;
		}
	});

	test("a batch of lines is recorded by the batch and the geometry data of the members hit", () => {
		// a lone line is a batch of its own (SS-10875): an opacity change of
		// its material must reach the query cache of the interaction engine
		const batchOf = (scenario: Scenario) =>
			scenario.objects[0].userData.batchedMesh as THREE.BatchedMesh;
		const data = visibleSmoothBatch.data[0];
		data.material = new MaterialBasicLineData({opacity: 1});
		try {
			const states = new Map<GeometryData | THREE.Object3D, boolean>();
			for (const x of [200, 210])
				IntersectionEngine.instance.intersect(
					rayAt(x),
					VIEWPORT,
					undefined,
					{
						skipInvisibleLinesAndPointsBelow: THRESHOLD,
						lineStates: states,
					},
				);
			expect(states.get(batchOf(invisibleSmoothBatch))).toBe(true);
			expect(states.get(batchOf(visibleSmoothBatch))).toBe(false);
			// the member with a material is recorded by its geometry data
			expect(states.get(data)).toBe(false);
			// the member without one is recorded by the batch only
			expect(states.has(invisibleSmoothBatch.data[0])).toBe(false);
			// the material of the geometry data counts, as for a line object:
			// made invisible in place, the member is no hit although the batch
			// material is still opaque
			const hitsBatch = () =>
				IntersectionEngine.instance
					.intersect(rayAt(210), VIEWPORT, undefined, {
						skipInvisibleLinesAndPointsBelow: THRESHOLD,
					})
					.some(
						(hit) =>
							hit.type === "RayTracingIntersection" &&
							hit.node === visibleSmoothBatch.node,
					);
			expect(hitsBatch()).toBe(true);
			data.material.opacity = 0;
			expect(hitsBatch()).toBe(false);
			const after = new Map<GeometryData | THREE.Object3D, boolean>();
			IntersectionEngine.instance.intersect(
				rayAt(210),
				VIEWPORT,
				undefined,
				{
					skipInvisibleLinesAndPointsBelow: THRESHOLD,
					lineStates: after,
				},
			);
			expect(after.get(data)).toBe(true);
			expect(after.get(batchOf(visibleSmoothBatch))).toBe(false);
			// a batch of meshes is not recorded
			const meshes = new Map<GeometryData | THREE.Object3D, boolean>();
			IntersectionEngine.instance.intersect(
				rayAt(130),
				VIEWPORT,
				undefined,
				{
					skipInvisibleLinesAndPointsBelow: THRESHOLD,
					lineStates: meshes,
				},
			);
			expect(
				[...meshes.keys()].some((k) => k instanceof THREE.BatchedMesh),
			).toBe(false);
		} finally {
			data.material = null;
		}
	});

	test("every visible line is raycast once and hit once", () => {
		raycasts.clear();
		const hits = IntersectionEngine.instance.intersect(rayAt(10), VIEWPORT);
		const count = lineRaycasts(visibleLines.objects);
		console.log(`visible lines raycast: ${count}, hits: ${hits.length}`);
		expect(count).toBe(VISIBLE_LINES);
		expect(hits.length).toBe(VISIBLE_LINES);
		hits.forEach((hit, i) => {
			expect(hit.type).toBe("RayTracingIntersection");
			if (hit.type !== "RayTracingIntersection") return;
			expect(hit.node === visibleLines.node).toBe(true);
			expect(hit.geometryData).toBe(visibleLines.data[i]);
			expect(hit.distance).toBeCloseTo(100 + i);
		});
	});

	test("the option leaves out invisible lines and keeps invisible meshes", () => {
		raycasts.clear();
		const lines = IntersectionEngine.instance.intersect(
			rayAt(0),
			VIEWPORT,
			undefined,
			{skipInvisibleLinesAndPointsBelow: 0.01},
		);
		expect(lines.length).toBe(0);
		expect(lineRaycasts(invisibleLines.objects)).toBe(0);
		const meshes = IntersectionEngine.instance.intersect(
			rayAt(40),
			VIEWPORT,
			undefined,
			{skipInvisibleLinesAndPointsBelow: 0.01},
		);
		// the ray runs along the diagonal of the plane: one hit per triangle
		expect(meshes.length).toBeGreaterThan(0);
		// without the option the invisible lines are raycast and hit
		const all = IntersectionEngine.instance.intersect(rayAt(0), VIEWPORT);
		expect(all.length).toBe(LINES);
	});

	test("a hit that belongs to none of the geometry data is returned once", () => {
		raycasts.clear();
		const hits = IntersectionEngine.instance.intersect(rayAt(50), VIEWPORT);
		expect(lineRaycasts([...unmatched.objects, unownedLine])).toBe(4);
		expect(hits.length).toBe(4);
		hits.forEach((hit) => {
			expect(hit.type).toBe("RayTracingIntersection");
			if (hit.type !== "RayTracingIntersection") return;
			expect(hit.node === unmatched.node).toBe(true);
		});
		// sorted by distance: the three owned lines (100..102), then the
		// line that belongs to no geometry data (120)
		const labelled = hits.map((h) =>
			h.type === "RayTracingIntersection" ? h.geometryData : null,
		);
		unmatched.data.forEach((d, i) => expect(labelled[i] === d).toBe(true));
		expect(labelled[3]).toBeUndefined();
		expect(hits[3].distance).toBeCloseTo(120);
	});

	test("an opaque mesh in front still occludes", () => {
		const distance =
			IntersectionManager.instance.closestSceneGeometryDistance(
				rayAt(20),
				VIEWPORT,
			);
		expect(distance).toBeCloseTo(100);
	});

	test("an invisible mesh of an interactive node still counts", () => {
		const distance =
			IntersectionManager.instance.closestSceneGeometryDistance(
				rayAt(30),
				VIEWPORT,
			);
		expect(distance).toBeCloseTo(100);
		// a plain invisible mesh does not
		expect(
			IntersectionManager.instance.closestSceneGeometryDistance(
				rayAt(40),
				VIEWPORT,
			),
		).toBe(Infinity);
	});

	test("an invisible batched mesh does not hide an interactive mesh behind it", () => {
		expect(
			IntersectionManager.instance.closestSceneGeometryDistance(
				rayAt(120),
				VIEWPORT,
			),
		).toBeCloseTo(100);
	});

	test("invisible batched lines of an interactive node do not occlude", () => {
		expect(
			IntersectionManager.instance.closestSceneGeometryDistance(
				rayAt(140),
				VIEWPORT,
			),
		).toBeCloseTo(100);
	});

	test("invisible smooth batched lines of an interactive node do not occlude", () => {
		expect(
			IntersectionManager.instance.closestSceneGeometryDistance(
				rayAt(200),
				VIEWPORT,
			),
		).toBeCloseTo(100);
	});

	test("an opaque batched mesh in front still occludes", () => {
		expect(
			IntersectionManager.instance.closestSceneGeometryDistance(
				rayAt(130),
				VIEWPORT,
			),
		).toBeCloseTo(90);
	});
});
