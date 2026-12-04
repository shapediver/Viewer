import {GeometryData, ITreeNode} from "@shapediver/viewer.shared.node-tree";
import * as THREE from "three";
import {InstanceGroupManager} from "../src/managers/InstanceGroupManager";
import {RenderingEngine} from "../src/RenderingEngine";

/** The parts of the engine the instance group manager calls. */
const engine = {
	type: "standard",
	createThreeJsColor: (color: number[]) =>
		new THREE.Color().setRGB(
			color[0] / 255,
			color[1] / 255,
			color[2] / 255,
		),
	renderingManager: {requestCompile: () => {}, noteMaterialSwap: () => {}},
	sceneTreeManager: {
		recordChannel: () => {},
		passActive: false,
		worldMatrixOf: (node: ITreeNode) => node.worldMatrix,
	},
	materialLoader: {
		trackMaterial: () => {},
		removeFromMaterialCache: () => {},
	},
	geometryLoader: {removeFromPrimitiveCache: () => {}},
} as unknown as RenderingEngine;

interface Instance {
	node: ITreeNode;
	key: string;
	x: number;
	color: number;
}

/**
 * `count` unit boxes in one group, on the x axis at -5, -3, ..., in
 * that slot order. The red channel of each colour is the slot it started in.
 */
function createGroup(
	count = 6,
	material: THREE.Material = new THREE.MeshBasicMaterial(),
): {
	manager: InstanceGroupManager;
	mesh: THREE.InstancedMesh;
	instances: Instance[];
} {
	const manager = new InstanceGroupManager(engine);
	const box = new THREE.BoxGeometry(1, 1, 1);
	const instances: Instance[] = [];
	let mesh: THREE.InstancedMesh | undefined;
	manager.beginBoundsUpdate();
	for (let i = 0; i < count; i++) {
		const x = i * 2 - 5;
		const node = {
			id: `node${i}`,
			worldMatrix: new THREE.Matrix4().makeTranslation(x, 0, 0).elements,
		} as unknown as ITreeNode;
		const geometry = {
			id: `geometry${i}`,
			instanceHash: "hash",
			renderOrder: 0,
			castShadow: true,
			receiveShadow: true,
			instanceColors: [],
			material: {id: "material", color: [i, 100, 200, 255]},
			primitive: {id: "primitive", version: "1"},
		} as unknown as GeometryData;
		mesh = manager.addNode(node, geometry, box, material);
		instances.push({node, key: `node${i}:geometry${i}`, x, color: i});
	}
	manager.endBoundsUpdate();
	return {manager, mesh: mesh!, instances};
}

function cameraAt(x: number, y: number, z: number): THREE.PerspectiveCamera {
	const camera = new THREE.PerspectiveCamera();
	camera.position.set(x, y, z);
	camera.lookAt(0, 0, 0);
	camera.updateMatrixWorld();
	return camera;
}

/** Camera at `distance` from the origin, `degrees` around the y axis from +x. */
function cameraAround(
	degrees: number,
	distance = 100,
): THREE.PerspectiveCamera {
	const a = (degrees * Math.PI) / 180;
	return cameraAt(Math.cos(a) * distance, 0, -Math.sin(a) * distance);
}

/** x of the instance in each drawn slot. */
function slotXs(mesh: THREE.InstancedMesh): number[] {
	const matrix = new THREE.Matrix4();
	const position = new THREE.Vector3();
	const xs: number[] = [];
	for (let slot = 0; slot < mesh.count; slot++) {
		mesh.getMatrixAt(slot, matrix);
		xs.push(Math.round(position.setFromMatrixPosition(matrix).x));
	}
	return xs;
}

/** Every slot holds the matrix, colour, node and key of one instance. */
function expectConsistent(
	manager: InstanceGroupManager,
	mesh: THREE.InstancedMesh,
	instances: Instance[],
): void {
	const group = (
		manager as unknown as {
			_groups: Map<
				string,
				{
					nodeToIndex: Map<string, number>;
					indexToNode: Map<number, ITreeNode>;
					indexToKey: Map<number, string>;
				}
			>;
		}
	)._groups
		.values()
		.next().value!;
	const xs = slotXs(mesh);
	const color = new THREE.Color();
	for (const instance of instances) {
		const slot = group.nodeToIndex.get(instance.key);
		if (slot === undefined) continue;
		expect(xs[slot]).toBe(instance.x);
		mesh.getColorAt(slot, color);
		expect(Math.round(color.r * 255)).toBe(instance.color);
		expect(group.indexToNode.get(slot)).toBe(instance.node);
		expect(group.indexToKey.get(slot)).toBe(instance.key);
		expect(mesh.userData.instanceNodes[slot]).toBe(instance.node);
		expect(mesh.userData.instanceKeys[slot]).toBe(instance.key);
		expect(manager.findNodeByMeshAndIndex(mesh, slot)).toBe(instance.node);
	}
}

describe("InstanceGroupManager.updateDepthOrder", () => {
	it("draws the instances nearest first and keeps each slot's data together", () => {
		const {manager, mesh, instances} = createGroup();
		expect(slotXs(mesh)).toEqual([-5, -3, -1, 1, 3, 5]);

		manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(slotXs(mesh)).toEqual([5, 3, 1, -1, -3, -5]);
		expectConsistent(manager, mesh, instances);

		manager.updateDepthOrder(cameraAt(-100, 0, 0));
		expect(slotXs(mesh)).toEqual([-5, -3, -1, 1, 3, 5]);
		expectConsistent(manager, mesh, instances);
		expect(manager.depthOrderSorts).toBe(2);
	});

	it("sorts an orthographic camera along its view direction", () => {
		const {manager, mesh, instances} = createGroup();
		const camera = new THREE.OrthographicCamera();
		camera.position.set(100, 0, 0);
		camera.lookAt(0, 0, 0);
		camera.updateMatrixWorld();
		manager.updateDepthOrder(camera);
		expect(slotXs(mesh)).toEqual([5, 3, 1, -1, -3, -5]);
		expectConsistent(manager, mesh, instances);
	});

	it("sorts again only after a turn of more than 30 degrees or a slot change", () => {
		const {manager, instances} = createGroup();
		manager.updateDepthOrder(cameraAround(0));
		expect(manager.depthOrderSorts).toBe(1);

		manager.updateDepthOrder(cameraAround(20));
		expect(manager.depthOrderSorts).toBe(1);
		// zoom in along the same direction
		manager.updateDepthOrder(cameraAround(0, 50));
		expect(manager.depthOrderSorts).toBe(1);

		manager.updateDepthOrder(cameraAround(35));
		expect(manager.depthOrderSorts).toBe(2);
		manager.updateDepthOrder(cameraAround(35));
		expect(manager.depthOrderSorts).toBe(2);

		manager.setNodeVisible(instances[2].node.id, false);
		manager.updateDepthOrder(cameraAround(35));
		expect(manager.depthOrderSorts).toBe(3);

		manager.setNodeVisible(instances[2].node.id, true);
		manager.updateDepthOrder(cameraAround(35));
		expect(manager.depthOrderSorts).toBe(4);
	});

	it("sorts again after highlights and moves only when more than 1 in 16 changed", () => {
		const {manager, mesh, instances} = createGroup(32);
		manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(manager.depthOrderSorts).toBe(1);
		// one hover in 32: no sort and full upload
		manager.addToEffect(instances[4].node, "hover");
		manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(manager.depthOrderSorts).toBe(1);
		manager.removeFromEffect(instances[4].node, "hover");
		manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(manager.depthOrderSorts).toBe(1);
		// refreshing unmoved instances (a scene pass) does not count
		for (const instance of instances) manager.updateNode(instance.node);
		manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(manager.depthOrderSorts).toBe(1);
		// a move (a drag moves in every frame) counts like a hover:
		// the third change since the last sort, more than 32 / 16
		const moved = instances[5];
		(moved.node as unknown as {worldMatrix: number[]}).worldMatrix =
			new THREE.Matrix4().makeTranslation(moved.x, 0.5, 0).elements;
		manager.updateNode(moved.node);
		manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(manager.depthOrderSorts).toBe(2);

		// a hide sorts at once
		manager.setNodeVisible(instances[6].node.id, false);
		manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(manager.depthOrderSorts).toBe(3);
		expectConsistent(manager, mesh, instances);
	});

	it("draws the nearest first when its distance is not a 32-bit float", () => {
		const {manager, mesh} = createGroup();
		// distances sqrt(95² + 0.09) and up: rounded when stored as float32
		manager.updateDepthOrder(cameraAt(100, 0.3, 0));
		expect(slotXs(mesh)).toEqual([5, 3, 1, -1, -3, -5]);
	});

	it("keeps every instance when a matrix is not finite", () => {
		const {manager, mesh, instances} = createGroup();
		const matrix = new THREE.Matrix4();
		mesh.getMatrixAt(2, matrix);
		matrix.elements[12] = NaN;
		mesh.setMatrixAt(2, matrix);
		manager.updateDepthOrder(cameraAt(100, 0, 0));
		const xs = slotXs(mesh);
		// the broken instance is drawn last, the others nearest first
		expect(xs.slice(0, 5)).toEqual([5, 3, 1, -3, -5]);
		expect(xs[5]).toBeNaN();
		const colors = new THREE.Color();
		const seen = new Set<number>();
		for (let slot = 0; slot < mesh.count; slot++) {
			mesh.getColorAt(slot, colors);
			seen.add(Math.round(colors.r * 255));
		}
		expect(seen.size).toBe(instances.length);
	});

	it("sorts again after an instance was added", () => {
		const {manager, mesh} = createGroup(5);
		manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(manager.depthOrderSorts).toBe(1);
		const node = {
			id: "added",
			worldMatrix: new THREE.Matrix4().makeTranslation(9, 0, 0).elements,
		} as unknown as ITreeNode;
		manager.addNode(
			node,
			{
				id: "geometryAdded",
				instanceHash: "hash",
				renderOrder: 0,
				castShadow: true,
				receiveShadow: true,
				instanceColors: [],
				material: {id: "material", color: [9, 100, 200, 255]},
				primitive: {id: "primitive", version: "1"},
			} as unknown as GeometryData,
			mesh.geometry,
			mesh.material as THREE.Material,
		);
		manager.commitBounds();
		expect(slotXs(mesh)).toEqual([3, 1, -1, -3, -5, 9]);
		manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(manager.depthOrderSorts).toBe(2);
		expect(slotXs(mesh)).toEqual([9, 3, 1, -1, -3, -5]);
	});

	it("hides and shows the right instance after a sort", () => {
		const {manager, mesh, instances} = createGroup();
		manager.updateDepthOrder(cameraAt(100, 0, 0));
		manager.setNodeVisible(instances[1].node.id, false);
		expect(slotXs(mesh).sort((a, b) => a - b)).toEqual([-5, -1, 1, 3, 5]);
		expectConsistent(manager, mesh, instances);

		manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(slotXs(mesh)).toEqual([5, 3, 1, -1, -5]);
		manager.setNodeVisible(instances[1].node.id, true);
		manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(slotXs(mesh)).toEqual([5, 3, 1, -1, -3, -5]);
		expectConsistent(manager, mesh, instances);
	});

	it("uploads all slots after a sort, also when a slot is written before the upload", () => {
		const {manager, mesh, instances} = createGroup();
		const matrixVersion = mesh.instanceMatrix.version;
		const colorVersion = mesh.instanceColor!.version;
		mesh.instanceMatrix.clearUpdateRanges();
		mesh.instanceColor!.clearUpdateRanges();

		manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(mesh.instanceMatrix.version).toBeGreaterThan(matrixVersion);
		expect(mesh.instanceColor!.version).toBeGreaterThan(colorVersion);
		expect(mesh.instanceMatrix.updateRanges).toEqual([
			{start: 0, count: 6 * 16},
		]);
		expect(mesh.instanceColor!.updateRanges).toEqual([
			{start: 0, count: 6 * 3},
		]);

		// a move of one instance before the next upload
		manager.updateNode(instances[0].node);
		expect(mesh.instanceMatrix.updateRanges[0]).toEqual({
			start: 0,
			count: 6 * 16,
		});
	});

	it("does not upload when the order is already nearest first", () => {
		const {manager, mesh} = createGroup();
		mesh.instanceMatrix.clearUpdateRanges();
		const version = mesh.instanceMatrix.version;
		manager.updateDepthOrder(cameraAt(-100, 0, 0));
		expect(manager.depthOrderSorts).toBe(1);
		expect(mesh.instanceMatrix.version).toBe(version);
		expect(mesh.instanceMatrix.updateRanges).toEqual([]);
	});

	it("never sorts transparent groups, effect meshes or with the switch off", () => {
		const transparent = createGroup(
			6,
			new THREE.MeshBasicMaterial({transparent: true}),
		);
		transparent.manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(transparent.manager.depthOrderSorts).toBe(0);
		expect(slotXs(transparent.mesh)).toEqual([-5, -3, -1, 1, 3, 5]);

		// without a depth test or depth write the last copy drawn wins:
		// the slot order stays as it is
		for (const depthOff of [{depthTest: false}, {depthWrite: false}]) {
			const group = createGroup(6, new THREE.MeshBasicMaterial(depthOff));
			group.manager.updateDepthOrder(cameraAt(100, 0, 0));
			expect(group.manager.depthOrderSorts).toBe(0);
			expect(slotXs(group.mesh)).toEqual([-5, -3, -1, 1, 3, 5]);
		}

		const off = createGroup();
		off.manager.depthOrder = false;
		off.manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(off.manager.depthOrderSorts).toBe(0);
		expect(slotXs(off.mesh)).toEqual([-5, -3, -1, 1, 3, 5]);
		// on again: sorted at the next frame
		off.manager.depthOrder = true;
		off.manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(slotXs(off.mesh)).toEqual([5, 3, 1, -1, -3, -5]);

		const effect = createGroup();
		const [effectMesh] = effect.manager.addToEffect(
			effect.instances[0].node,
			"outline",
		);
		effect.manager.addToEffect(effect.instances[5].node, "outline");
		expect(slotXs(effectMesh)).toEqual([-5, 5]);
		effect.manager.updateDepthOrder(cameraAt(100, 0, 0));
		expect(slotXs(effectMesh)).toEqual([-5, 5]);
		expect(slotXs(effect.mesh)).toEqual([3, 1, -1, -3]);
		expectConsistent(effect.manager, effect.mesh, effect.instances);
	});
});
