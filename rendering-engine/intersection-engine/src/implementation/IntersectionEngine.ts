import {
	GeometryData,
	type ITree,
	type ITreeNode,
	Tree,
	TreeNodeIndex,
} from "@shapediver/viewer.shared.node-tree";
import {EventEngine, EVENTTYPE} from "@shapediver/viewer.shared.services";
import {
	type IIntersectionDefinition,
	type IIntersectionFilter,
	type IRay,
	type IRayTracingIntersection,
	type IViewportUpdatedEvent,
} from "@shapediver/viewer.shared.types";
import * as THREE from "three";
import {type IIntersectionEngine} from "../interfaces/IIntersectionEngine";
import {GeometryIndex} from "./GeometryIndex";
import {
	type IInstanceSlot,
	type IRayThresholds,
	NodeBoundsHierarchy,
} from "./NodeBoundsHierarchy";
import {installRaycastWorkCounters} from "./RaycastWorkCounters";
import {SelectionBox} from "./SelectionBox";

/**
 * The hits of single instances of one ray, per instanced mesh: whether the
 * ray enters the bounding sphere of the mesh, and the hits of each slot
 * tested so far.
 */
export type InstanceSlotCache = Map<
	THREE.InstancedMesh,
	{entersMesh: boolean; slots: Map<number, THREE.Intersection[]>}
>;

/**
 * The hits of the standard raycast of one object for one ray. A hit that
 * belongs to none of the geometry data of a node is returned by the first
 * entry of the node only (`unmatchedTaken`). The hits are grouped by the key
 * of their geometry data once, and the batched meshes the ray can hit are
 * found once, so the entries of a node only look up their own.
 */
export interface IObjectIntersections {
	hits: THREE.Intersection[];
	/** the hits of the geometry data of the index, by key */
	byKey: Map<string, THREE.Intersection[]>;
	/** the hits of no geometry data of the index */
	unmatched: THREE.Intersection[];
	unmatchedTaken: boolean;
	batchedMeshes: Set<THREE.BatchedMesh>;
}

export type ObjectIntersectionCache = Map<THREE.Object3D, IObjectIntersections>;

const LINE_OR_POINT_TYPES = new Set([
	"Line",
	"LineLoop",
	"LineSegments",
	"Line2",
	"LineSegments2",
	"Points",
]);

/**
 * Whether the object is a line or points object whose material opacity is at
 * or below the threshold. The material of the geometry data of the object
 * counts (found by the id the rendering engine writes to `userData.SDid`),
 * which interaction effects (hover, selection) and the pulse effect never
 * replace; they only change the three.js material. Only without a geometry
 * data (a custom three.js object) or without a material on it, the three.js
 * material counts (every entry of an array).
 */
function isInvisibleLineOrPoints(
	object: THREE.Object3D,
	threshold: number,
	geometryDataOf: (id: string) => GeometryData | undefined,
	/**
	 * Called with what the decision rests on (the geometry data, or the object
	 * if its three.js material counts) and the decision.
	 */
	judged?: (key: GeometryData | THREE.Object3D, invisible: boolean) => void,
): boolean {
	if (!LINE_OR_POINT_TYPES.has(object.type)) return false;
	const id = object.userData.SDid as string | undefined;
	const data = id === undefined ? undefined : geometryDataOf(id);
	const baseOpacity = data?.material?.opacity;
	if (data && typeof baseOpacity === "number") {
		const invisible = baseOpacity <= threshold;
		judged?.(data, invisible);
		return invisible;
	}
	const material = (object as THREE.Line).material as
		| THREE.Material
		| THREE.Material[]
		| undefined;
	const invisible = material
		? Array.isArray(material)
			? material.every((entry) => entry.opacity <= threshold)
			: material.opacity <= threshold
		: false;
	judged?.(object, invisible);
	return invisible;
}

/** The three.js type of the objects a batch draws, for the occlusion check. */
function batchObjectType(batch: THREE.BatchedMesh): string {
	const flags = batch as {
		isLine?: boolean;
		isLineSegments?: boolean;
		isLineLoop?: boolean;
	};
	if (!flags.isLine) return "Mesh";
	return flags.isLineSegments
		? "LineSegments"
		: flags.isLineLoop
			? "LineLoop"
			: "Line";
}

export class IntersectionEngine implements IIntersectionEngine {
	// #region Properties (9)

	private readonly _candidateDirection: THREE.Vector3 = new THREE.Vector3();
	private readonly _candidateOrigin: THREE.Vector3 = new THREE.Vector3();
	private readonly _candidateRay: THREE.Ray = new THREE.Ray();
	private readonly _eventEngine: EventEngine = EventEngine.instance;
	private readonly _geometryIndex: GeometryIndex = new GeometryIndex();
	private readonly _hierarchies: Map<string, NodeBoundsHierarchy> = new Map();
	private readonly _memberSphere: THREE.Sphere = new THREE.Sphere();
	private readonly _unitRay: THREE.Ray = new THREE.Ray();
	private readonly _instanceMatrix: THREE.Matrix4 = new THREE.Matrix4();
	private readonly _instanceWorldMatrix: THREE.Matrix4 = new THREE.Matrix4();
	// The mesh that stands in for one instance, as in `InstancedMesh.raycast`.
	private readonly _instanceProbe: THREE.Mesh = new THREE.Mesh();
	private readonly _emptyGeometry: THREE.BufferGeometry =
		new THREE.BufferGeometry();
	private readonly _instanceSphere: THREE.Sphere = new THREE.Sphere();
	private readonly _normalMatrix: THREE.Matrix3 = new THREE.Matrix3();
	private readonly _raycaster: THREE.Raycaster = new THREE.Raycaster();
	private readonly _tree: ITree = Tree.instance;
	private readonly _worldNormal: THREE.Vector3 = new THREE.Vector3();

	private static _instance: IntersectionEngine;

	// The geometry data of every visible node that takes part in picking,
	// kept up to date from the nodes of a scene update. A value holds the
	// version of each geometry data it was made for.
	private readonly _index = new TreeNodeIndex<
		{data: GeometryData; key: string}[]
	>(
		(node) => {
			if (node.visible === false) return;
			if (node.intersectionTest === false) return;
			const own: {data: GeometryData; key: string}[] = [];
			for (let i = 0; i < node.data.length; i++) {
				const data = node.data[i];
				if (data instanceof GeometryData)
					own.push({data, key: `${data.id}_${data.version}`});
			}
			return own.length > 0 ? own : undefined;
		},
		(a, b) =>
			a.length === b.length &&
			a.every(
				(entry, i) =>
					entry.data === b[i].data && entry.key === b[i].key,
			),
	);
	// The index is read from the tree when it is needed for the first time.
	private _indexBuilt = false;
	// The nodes of the index, one entry for each geometry data, in tree
	// order, for the version of the index in `_listVersion`.
	private _list: {
		node: ITreeNode;
		geometryData: {[key: string]: GeometryData};
	}[] = [];
	private _listVersion = -1;
	// The geometry data of the list by id, for the version of the list in
	// `_byIdVersion`.
	private readonly _byId = new Map<string, GeometryData>();
	private _byIdVersion = -2;

	// #endregion Properties (9)

	// #region Constructors (1)

	private constructor() {
		this._eventEngine.addListener(
			EVENTTYPE.VIEWPORT.VIEWPORT_UPDATED,
			(e) => {
				// Nothing to keep up to date before the first pick.
				if (!this._indexBuilt) return;
				const changes = (<IViewportUpdatedEvent>e).sceneChanges;
				// Without the nodes a scene update went through, the
				// whole tree is read, unless no node got a new version.
				if (changes) this._index.apply(changes, this._tree.root);
				else this._index.refresh(this._tree.root);
			},
		);
	}

	// #endregion Constructors (1)

	// #region Public Static Getters And Setters (1)

	public static get instance() {
		return this._instance || (this._instance = new this());
	}

	// #endregion Public Static Getters And Setters (1)

	// #region Public Methods (2)

	public intersect(
		ray: IRay,
		viewportId: string,
		filterCriteria?: IIntersectionFilter[],
		options?: {
			rayCasterParams?: THREE.RaycasterParameters;
			selectionBox?: SelectionBox;
			/**
			 * Lines and points whose material opacity is at or below this
			 * value are not raycast. The material of the geometry data of
			 * the object counts (interaction effects replace only the
			 * three.js material); the three.js material counts only if no
			 * geometry data is found. Meshes are always raycast.
			 */
			skipInvisibleLinesAndPointsBelow?: number;
			/**
			 * Filled with what the skip rule judged lines and points by
			 * (their geometry data, or the object if its three.js material
			 * counted) and whether each was invisible. A batch of lines is
			 * recorded by the batch and, for the members the ray hits, by
			 * their geometry data.
			 */
			lineStates?: Map<GeometryData | THREE.Object3D, boolean>;
		},
	): IIntersectionDefinition[] {
		if (options?.selectionBox) {
			const selectionBox = options.selectionBox;
			return selectionBox.intersectObjects(
				this.intersectNodes.map((n) => n.node),
				filterCriteria || [],
			);
		} else {
			const instancedIntersectionCache = new Map<
				THREE.InstancedMesh,
				THREE.Intersection[]
			>();
			const batchedIntersectionCache = new Map<
				THREE.BatchedMesh,
				THREE.Intersection[]
			>();
			const instanceSlotCache: InstanceSlotCache = new Map();
			// The objects of one ray are raycast once, not once for each
			// geometry data of the node.
			const objectIntersectionCache: ObjectIntersectionCache = new Map();
			let intersections: IRayTracingIntersection[] = [];
			// Only the nodes a ray can hit are tested, in list order, and of
			// their instances only those the ray can hit.
			const nodes = this.intersectNodes;
			const hierarchy = this.hierarchyFor(viewportId);
			const candidates = hierarchy.candidates(
				this.toThreeRay(ray),
				this.rayThresholds(options?.rayCasterParams),
			);
			candidates.forEach((index) => {
				const i = nodes[index];
				const currentIntersections = this.intersectNode(
					ray,
					i.node,
					i.geometryData,
					viewportId,
					filterCriteria,
					options?.rayCasterParams,
					instancedIntersectionCache,
					batchedIntersectionCache,
					hierarchy.instanceSlots(index),
					instanceSlotCache,
					objectIntersectionCache,
					options?.skipInvisibleLinesAndPointsBelow,
					options?.lineStates,
				);
				if (currentIntersections)
					intersections = intersections.concat(currentIntersections);
			});
			intersections.sort((a, b) => {
				const distanceDiff = a.distance - b.distance;
				if (distanceDiff !== 0) return distanceDiff;

				// if the distance is the same, sort by the closest InteractionData within the sceneTree
				let depthA = Infinity;
				let depthB = Infinity;

				const computeDepth = (
					targetNode: ITreeNode,
					node: ITreeNode,
					depth: number = 0,
				): number => {
					if (targetNode === node) return depth;
					if (node.parent)
						return computeDepth(targetNode, node.parent, depth + 1);
					return Infinity;
				};

				if (a.geometryData) {
					a.node.traverse((node) => {
						if (
							a.geometryData &&
							node.data.includes(a.geometryData)
						)
							depthA = computeDepth(a.node, node);
					});
				}

				if (b.geometryData) {
					b.node.traverse((node) => {
						if (
							b.geometryData &&
							node.data.includes(b.geometryData)
						)
							depthB = computeDepth(b.node, node);
					});
				}

				return depthA - depthB;
			});
			return intersections;
		}
	}

	/**
	 * Intersect the ray with one node.
	 *
	 * @param instanceSlots the only instances of the instanced meshes of the
	 * node that the ray can hit (from `NodeBoundsHierarchy.instanceSlots`).
	 * Without them every instance is tested.
	 * @param instanceSlotCache the hits of single instances of this ray, so
	 * nodes that share an instance test it once.
	 * @param objectIntersectionCache only for the entries of this engine's own
	 * list (`intersect`): the hits are split by the keys of its index.
	 */
	public intersectNode(
		ray: IRay,
		node: ITreeNode,
		geometryData: {[key: string]: GeometryData},
		viewportId: string,
		filterCriteria?: IIntersectionFilter[],
		rayCasterParams?: THREE.RaycasterParameters,
		instancedIntersectionCache: Map<
			THREE.InstancedMesh,
			THREE.Intersection[]
		> = new Map(),
		batchedIntersectionCache: Map<
			THREE.BatchedMesh,
			THREE.Intersection[]
		> = new Map(),
		instanceSlots?: readonly IInstanceSlot[],
		instanceSlotCache: InstanceSlotCache = new Map(),
		objectIntersectionCache?: ObjectIntersectionCache,
		skipInvisibleBelow?: number,
		lineStates?: Map<GeometryData | THREE.Object3D, boolean>,
	): IRayTracingIntersection[] | undefined {
		if (node.visible === false) return;

		if (viewportId !== undefined) {
			if (node.excludeViewports.includes(viewportId)) return;
			if (
				node.restrictViewports.length > 0 &&
				!node.restrictViewports.includes(viewportId)
			)
				return;
		}

		if (filterCriteria) {
			for (let i = 0; i < filterCriteria.length; i++) {
				// if the filter criteria returns false, skip the intersection test
				// the filter criteria per geometryData is then evaluated in the intersectionTest method
				if (filterCriteria[i](node))
					return this.intersectionTest(
						ray,
						node,
						geometryData,
						viewportId,
						rayCasterParams,
						filterCriteria,
						instancedIntersectionCache,
						batchedIntersectionCache,
						instanceSlots,
						instanceSlotCache,
						objectIntersectionCache,
						skipInvisibleBelow,
						lineStates,
					);
			}
		} else {
			return this.intersectionTest(
				ray,
				node,
				geometryData,
				viewportId,
				rayCasterParams,
				undefined,
				instancedIntersectionCache,
				batchedIntersectionCache,
				instanceSlots,
				instanceSlotCache,
				objectIntersectionCache,
				skipInvisibleBelow,
				lineStates,
			);
		}
	}

	/**
	 * The line and points thresholds a test with these raycaster parameters
	 * runs with. Without parameters, the raycaster keeps those of the last
	 * test that had some.
	 */
	public rayThresholds(
		rayCasterParams?: THREE.RaycasterParameters,
	): IRayThresholds {
		const params = rayCasterParams ?? this._raycaster.params;
		return {
			line: params.Line?.threshold ?? Infinity,
			points: params.Points?.threshold ?? Infinity,
		};
	}

	// #endregion Public Methods (2)

	// #region Private Methods (5)

	private hierarchyFor(viewportId: string): NodeBoundsHierarchy {
		const key = viewportId ?? "";
		let hierarchy = this._hierarchies.get(key);
		if (!hierarchy) {
			hierarchy = new NodeBoundsHierarchy(viewportId);
			hierarchy.setNodes(this.intersectNodes);
			this._hierarchies.set(key, hierarchy);
		}
		return hierarchy;
	}

	private toThreeRay(ray: IRay): THREE.Ray {
		return this._candidateRay.set(
			this._candidateOrigin.set(
				ray.origin[0],
				ray.origin[1],
				ray.origin[2],
			),
			this._candidateDirection.set(
				ray.direction[0],
				ray.direction[1],
				ray.direction[2],
			),
		);
	}

	/**
	 * Raycast the object and its children like `intersectObject`, but leave
	 * out the hidden source meshes of batched members: the BatchedMesh
	 * returns those hits, and three r184 raycasts `visible === false`.
	 * `raycast` of the other objects is still called, so a silenced one
	 * stays silent.
	 */
	private intersectSkippingBatchedSources(
		object: THREE.Object3D,
		output: THREE.Intersection[] = [],
		skipInvisibleBelow?: number,
		lineStates?: Map<GeometryData | THREE.Object3D, boolean>,
	): THREE.Intersection[] {
		// The raycast of `Object3D` (groups, the placeholders of instances)
		// finds nothing: it is not called.
		if (
			object.userData.batchedMesh == null &&
			object.raycast !== THREE.Object3D.prototype.raycast &&
			!(
				skipInvisibleBelow !== undefined &&
				isInvisibleLineOrPoints(
					object,
					skipInvisibleBelow,
					(id) => this.geometryDataById.get(id),
					lineStates &&
						((key, invisible) => lineStates.set(key, invisible)),
				)
			)
		)
			this.raycastObject(object, output);
		for (let i = 0; i < object.children.length; i++)
			this.intersectSkippingBatchedSources(
				object.children[i],
				output,
				skipInvisibleBelow,
				lineStates,
			);
		return output;
	}

	/**
	 * Like `intersectObject(object, false, output)`, but a mesh or a points
	 * object with a geometry index (SS-10640) is tested through the index. Only
	 * the stock raycast of `Mesh` and `Points` is replaced; any other one
	 * runs as it is.
	 */
	private raycastObject(
		object: THREE.Object3D,
		output: THREE.Intersection[],
	): void {
		const raycaster = this._raycaster;
		if (object.layers.test(raycaster.layers)) {
			if (
				object.raycast === THREE.Mesh.prototype.raycast &&
				(object as THREE.Mesh).isMesh === true &&
				!(object as THREE.SkinnedMesh).isSkinnedMesh &&
				Object.keys((object as THREE.Mesh).geometry.morphAttributes)
					.length === 0 &&
				this._geometryIndex.raycastMesh(
					object as THREE.Mesh,
					raycaster,
					output,
				)
			) {
				output.sort((a, b) => a.distance - b.distance);
				return;
			}
			if (
				object.raycast === THREE.Points.prototype.raycast &&
				(object as THREE.Points).isPoints === true &&
				this._geometryIndex.raycastPoints(
					object as THREE.Points,
					raycaster,
					output,
				)
			) {
				output.sort((a, b) => a.distance - b.distance);
				return;
			}
		}
		raycaster.intersectObject(object, false, output);
	}

	/**
	 * Whether the ray can hit the member of the batch that the hidden source
	 * mesh stands for. The sphere is the one `BatchedMesh.raycast` tests for
	 * that instance: the bounds of the batch geometry under the world matrix
	 * of the instance. `intersectsSphere` needs a ray of unit length, and
	 * the ray of a pick may not have one.
	 */
	private rayHitsMemberBounds(
		ray: THREE.Ray,
		member: THREE.Object3D,
		batch: THREE.BatchedMesh,
	): boolean {
		const batchId = member.userData.batchId as number | undefined;
		if (batchId === undefined) return true;
		let sphere: THREE.Sphere | null;
		try {
			// These throw for an instance that is inactive or out of range.
			// Then the batch is tested, as it was before this check.
			sphere = batch.getBoundingSphereAt(
				batch.getGeometryIdAt(batchId),
				this._memberSphere,
			);
			if (!sphere) return true;
			batch.getMatrixAt(batchId, this._instanceMatrix);
		} catch {
			return true;
		}
		this._instanceWorldMatrix.multiplyMatrices(
			batch.matrixWorld,
			this._instanceMatrix,
		);
		sphere.applyMatrix4(this._instanceWorldMatrix);
		sphere.radius += Math.max(1e-6, 1e-6 * sphere.radius);
		// `Line.raycast` inflates its sphere by the line threshold.
		if ((batch as {isLine?: boolean}).isLine === true)
			sphere.radius += this._raycaster.params.Line?.threshold ?? 0;
		this._unitRay.copy(ray);
		this._unitRay.direction.normalize();
		return this._unitRay.intersectsSphere(sphere);
	}

	/**
	 * The hits of the given instances of an instanced mesh, as
	 * `intersectObject(mesh, false)` returns them for those instances: in
	 * slot order, then sorted by distance. Each instance is raycast once per
	 * ray (`cache`), as `InstancedMesh.raycast` would test it, but no other
	 * instance of the mesh is read.
	 */
	private raycastInstances(
		mesh: THREE.InstancedMesh,
		instanceSlots: readonly IInstanceSlot[],
		cache: InstanceSlotCache,
	): THREE.Intersection[] {
		const own: number[] = [];
		for (const instance of instanceSlots)
			if (instance.mesh === mesh) own.push(instance.slot);
		if (own.length === 0) return [];
		own.sort((a, b) => a - b);
		let tested = cache.get(mesh);
		if (!tested) {
			tested = {
				entersMesh: this.rayEntersInstancedMesh(mesh),
				slots: new Map(),
			};
			cache.set(mesh, tested);
		}
		if (!tested.entersMesh) return [];
		const output: THREE.Intersection[] = [];
		const probe = this._instanceProbe;
		const probeMaterial = probe.material;
		let previous = -1;
		for (const slot of own) {
			if (slot === previous) continue;
			previous = slot;
			let hits = tested.slots.get(slot);
			if (!hits) {
				// The mesh stands in for this one instance, as in
				// `InstancedMesh.raycast`.
				hits = [];
				probe.geometry = mesh.geometry;
				probe.material = mesh.material;
				mesh.getMatrixAt(slot, this._instanceMatrix);
				probe.matrixWorld.multiplyMatrices(
					mesh.matrixWorld,
					this._instanceMatrix,
				);
				if (
					Object.keys(mesh.geometry.morphAttributes).length > 0 ||
					!this._geometryIndex.raycastMesh(
						probe,
						this._raycaster,
						hits,
					)
				)
					probe.raycast(this._raycaster, hits);
				for (const hit of hits) {
					hit.instanceId = slot;
					hit.object = mesh;
				}
				tested.slots.set(slot, hits);
			}
			for (const hit of hits) output.push(hit);
		}
		// Do not keep the geometry and material of the scene alive.
		probe.geometry = this._emptyGeometry;
		probe.material = probeMaterial;
		output.sort((a, b) => a.distance - b.distance);
		return output;
	}

	/**
	 * Whether `intersectObject` would test the instances of the mesh at all:
	 * its layers match those of the raycaster, it has a material, and the
	 * ray enters its bounding sphere (as `InstancedMesh.raycast` tests first;
	 * it is computed if the mesh has none, as three.js does).
	 */
	private rayEntersInstancedMesh(mesh: THREE.InstancedMesh): boolean {
		if (!mesh.layers.test(this._raycaster.layers)) return false;
		if (mesh.material === undefined) return false;
		if (mesh.boundingSphere === null) mesh.computeBoundingSphere();
		this._instanceSphere
			.copy(mesh.boundingSphere!)
			.applyMatrix4(mesh.matrixWorld);
		return this._raycaster.ray.intersectsSphere(this._instanceSphere);
	}

	/**
	 * Every geometry data of the index by its id (not its version: a data that
	 * gets a new version keeps its id, and the id on a scene object can lag).
	 */
	private get geometryDataById(): Map<string, GeometryData> {
		const nodes = this.intersectNodes;
		if (this._byIdVersion !== this._listVersion) {
			this._byIdVersion = this._listVersion;
			this._byId.clear();
			for (const entry of nodes)
				for (const data of Object.values(entry.geometryData))
					this._byId.set(data.id, data);
		}
		return this._byId;
	}

	/**
	 * The nodes that contain geometry data, in tree order, one entry for each
	 * geometry data. Made again only when a node entered or left the index or
	 * a geometry data changed; the bounds hierarchies are made again with it.
	 */
	private get intersectNodes(): {
		node: ITreeNode;
		geometryData: {[key: string]: GeometryData};
	}[] {
		if (!this._indexBuilt) {
			this._index.rebuild(this._tree.root);
			this._indexBuilt = true;
		}
		if (this._listVersion !== this._index.version) {
			this._listVersion = this._index.version;
			this._list = this._index.entries(this._tree.root).flatMap((entry) =>
				entry.value.map((value) => ({
					node: entry.node,
					geometryData: {[value.key]: value.data},
				})),
			);
			this._hierarchies.clear();
			// do not keep removed geometry data until the next read
			this._byId.clear();
		}
		return this._list;
	}

	/**
	 * Do the intersection test with the ray and the node.
	 *
	 * @param ray the ray to test
	 * @param node the node to test
	 * @param geometryData the geometry data of the node
	 * @param viewportId the viewport id
	 * @returns
	 */
	private intersectionTest(
		ray: IRay,
		node: ITreeNode,
		geometryData: {[key: string]: GeometryData},
		viewportId: string,
		rayCasterParams?: THREE.RaycasterParameters,
		filterCriteria?: IIntersectionFilter[],
		instancedIntersectionCache: Map<
			THREE.InstancedMesh,
			THREE.Intersection[]
		> = new Map(),
		batchedIntersectionCache: Map<
			THREE.BatchedMesh,
			THREE.Intersection[]
		> = new Map(),
		instanceSlots?: readonly IInstanceSlot[],
		instanceSlotCache: InstanceSlotCache = new Map(),
		objectIntersectionCache?: ObjectIntersectionCache,
		skipInvisibleBelow?: number,
		lineStates?: Map<GeometryData | THREE.Object3D, boolean>,
	): IRayTracingIntersection[] | undefined {
		installRaycastWorkCounters();
		if (rayCasterParams) this._raycaster.params = rayCasterParams;

		this._raycaster.ray.direction.set(
			ray.direction[0],
			ray.direction[1],
			ray.direction[2],
		);
		this._raycaster.ray.origin.set(
			ray.origin[0],
			ray.origin[1],
			ray.origin[2],
		);

		const geometryValues = Object.values(geometryData);
		const instancedMeshes = new Set<THREE.InstancedMesh>();
		// With an empty list of instances to test, no instance can be hit.
		if (!instanceSlots || instanceSlots.length > 0)
			geometryValues.forEach((geometry) => {
				const convertedObject = geometry.convertedObject[viewportId];
				if (!(convertedObject instanceof THREE.InstancedMesh)) return;

				const instanceHash = convertedObject.userData.instanceHash as
					| string
					| undefined;
				const groupMeshes = convertedObject.parent?.children.filter(
					(child): child is THREE.InstancedMesh =>
						child instanceof THREE.InstancedMesh &&
						child.userData.instanceHash === instanceHash,
				) ?? [convertedObject];
				groupMeshes.forEach((mesh) => instancedMeshes.add(mesh));
			});

		let intersections: IRayTracingIntersection[] = [];
		instancedMeshes.forEach((mesh) => {
			let meshIntersections: THREE.Intersection[] | undefined;
			// Only the instances the hierarchy found near the ray are tested,
			// if the mesh raycasts as three.js does.
			if (
				instanceSlots &&
				mesh.raycast === THREE.InstancedMesh.prototype.raycast
			)
				meshIntersections = this.raycastInstances(
					mesh,
					instanceSlots,
					instanceSlotCache,
				);
			else {
				meshIntersections = instancedIntersectionCache.get(mesh);
				if (!meshIntersections) {
					meshIntersections = this._raycaster.intersectObject(
						mesh,
						false,
					);
					instancedIntersectionCache.set(mesh, meshIntersections);
				}
			}

			const instanceHash = mesh.userData.instanceHash as
				| string
				| undefined;
			const instanceNodes = mesh.userData.instanceNodes as
				| (ITreeNode | undefined)[]
				| undefined;
			meshIntersections.forEach((intersection) => {
				const hitNode =
					intersection.instanceId !== undefined && instanceNodes
						? instanceNodes[intersection.instanceId]
						: undefined;
				if (!hitNode || !this.isNodeWithinOwner(hitNode, node)) return;
				if (
					hitNode.intersectionTest === false ||
					hitNode.visible === false
				)
					return;
				if (
					viewportId &&
					hitNode.excludeViewports?.includes(viewportId)
				)
					return;
				if (
					viewportId &&
					hitNode.restrictViewports?.length &&
					!hitNode.restrictViewports.includes(viewportId)
				)
					return;

				const hitGeometry = this.resolveInstancedGeometry(
					hitNode,
					mesh,
					intersection.instanceId,
					instanceHash,
					geometryValues.find(
						(geometry) =>
							(
								geometry as GeometryData & {
									instanceHash?: string;
								}
							).instanceHash === instanceHash,
					),
				);
				if (!hitGeometry || !geometryValues.includes(hitGeometry))
					return;

				intersections.push({
					distance: intersection.distance,
					point: [
						intersection.point.x,
						intersection.point.y,
						intersection.point.z,
					],
					normal: this.worldFaceNormal(intersection),
					node,
					geometryData: hitGeometry,
					type: "RayTracingIntersection",
				});
			});
		});

		const convertedNode = node.convertedObject[viewportId!] as
			| THREE.Object3D
			| undefined;
		const objectIntersections = convertedNode
			? this.objectIntersections(
					node,
					convertedNode,
					skipInvisibleBelow,
					lineStates,
					objectIntersectionCache,
				)
			: undefined;
		const batchedMeshes =
			objectIntersections?.batchedMeshes ?? new Set<THREE.BatchedMesh>();
		batchedMeshes.forEach((mesh) => {
			// The members of a batch share its material: invisible batched
			// lines are skipped like invisible line objects. A member hit by
			// the ray is also judged by the material of its geometry data,
			// like a line object: that material can change in place without a
			// rebuild of the batch, and a lone line is a batch of its own
			// (SS-10875). Not noticed until the batch is rebuilt: a member of
			// an invisible batch made visible in place.
			const judgeLines =
				skipInvisibleBelow !== undefined &&
				batchObjectType(mesh) !== "Mesh";
			if (judgeLines) {
				const invisible =
					(mesh.material as THREE.Material).opacity <=
					skipInvisibleBelow!;
				lineStates?.set(mesh, invisible);
				if (invisible) return;
			}
			let meshIntersections = batchedIntersectionCache.get(mesh);
			if (!meshIntersections) {
				meshIntersections = this._raycaster.intersectObject(
					mesh,
					false,
				);
				batchedIntersectionCache.set(mesh, meshIntersections);
			}
			const batchNodes = mesh.userData.batchNodes as
				| (ITreeNode | undefined)[]
				| undefined;
			const batchKeys = mesh.userData.batchKeys as
				| (string | undefined)[]
				| undefined;
			const batchGeometries = mesh.userData.batchGeometries as
				| (GeometryData | undefined)[]
				| undefined;
			meshIntersections.forEach((intersection) => {
				const batchId = intersection.batchId;
				const hitNode =
					batchId !== undefined ? batchNodes?.[batchId] : undefined;
				if (!hitNode || !this.isNodeWithinOwner(hitNode, node)) return;
				if (
					hitNode.intersectionTest === false ||
					hitNode.visible === false
				)
					return;
				if (
					viewportId &&
					hitNode.excludeViewports?.includes(viewportId)
				)
					return;
				if (
					viewportId &&
					hitNode.restrictViewports?.length &&
					!hitNode.restrictViewports.includes(viewportId)
				)
					return;
				const hitGeometry = this.resolveBatchedGeometry(
					hitNode,
					batchId,
					batchKeys,
					batchGeometries,
				);
				if (!hitGeometry || !geometryValues.includes(hitGeometry))
					return;
				const opacity = hitGeometry.material?.opacity;
				if (judgeLines && typeof opacity === "number") {
					const invisible = opacity <= skipInvisibleBelow!;
					lineStates?.set(hitGeometry, invisible);
					if (invisible) return;
				}
				intersections.push({
					distance: intersection.distance,
					point: [
						intersection.point.x,
						intersection.point.y,
						intersection.point.z,
					],
					normal: this.worldFaceNormal(intersection),
					node,
					geometryData: hitGeometry,
					type: "RayTracingIntersection",
					// The members of a batch share its material (aside from
					// color), so an invisible member does not occlude either.
					occludePrimitive: {
						objectType: batchObjectType(mesh),
						materialOpacity: (mesh.material as THREE.Material)
							.opacity,
					},
				} as IRayTracingIntersection);
			});
		});

		// Standard (non-instanced) path
		if (objectIntersections) {
			const cached = objectIntersections;
			// The hits of the object are the same for every geometry data of
			// the node: each one is returned by the geometry data it belongs to.
			// Hits that belong to none of them are returned once.
			let intersectionThree = cached.hits;
			if (objectIntersectionCache && cached.hits.length > 0) {
				intersectionThree = [];
				for (const key in geometryData) {
					const own = cached.byKey.get(key);
					if (own) intersectionThree = intersectionThree.concat(own);
				}
				if (!cached.unmatchedTaken)
					intersectionThree = intersectionThree.concat(
						cached.unmatched,
					);
			}
			if (objectIntersectionCache) cached.unmatchedTaken = true;
			intersections = intersections.concat(
				intersectionThree.map((i) => {
					const parent = i.object.parent as {
						SDid?: string;
						SDversion?: string;
					} | null;
					const material = (i.object as THREE.Mesh).material;
					const materialOpacity = Array.isArray(material)
						? material.map((entry) => entry.opacity)
						: material?.opacity;
					const intersectionDefinition: IRayTracingIntersection & {
						occludePrimitive?: {
							objectType: string;
							materialOpacity?: number | number[];
						};
					} = {
						distance: i.distance,
						point: [i.point.x, i.point.y, i.point.z],
						node: node,
						geometryData:
							geometryData[
								`${parent?.SDid}_${parent?.SDversion}`
							],
						normal: this.worldFaceNormal(i),
						type: "RayTracingIntersection",
						occludePrimitive: {
							objectType: i.object.type,
							materialOpacity,
						},
					};
					return intersectionDefinition;
				}),
			);
		}

		if (filterCriteria) {
			intersections = intersections.filter((intersection) =>
				filterCriteria.some((filter) =>
					filter(node, intersection.geometryData),
				),
			);
		}
		intersections.sort((a, b) => a.distance - b.distance);
		return intersections.length > 0 ? intersections : undefined;
	}

	/**
	 * The standard hits of the converted object of the node and the batched
	 * meshes the ray can hit, from the cache of the ray if there is one. A
	 * batched member is already returned from the BatchedMesh, so its hidden
	 * source mesh is not raycast at all. A hit is of the geometry data of the
	 * index entries of the node with its key, or of none of them.
	 */
	private objectIntersections(
		node: ITreeNode,
		object: THREE.Object3D,
		skipInvisibleBelow: number | undefined,
		lineStates: Map<GeometryData | THREE.Object3D, boolean> | undefined,
		cache?: ObjectIntersectionCache,
	): IObjectIntersections {
		const cached = cache?.get(object);
		if (cached) return cached;

		const hits = this.intersectSkippingBatchedSources(
			object,
			[],
			skipInvisibleBelow,
			lineStates,
		).sort((a, b) => a.distance - b.distance);
		const byKey = new Map<string, THREE.Intersection[]>();
		const unmatched: THREE.Intersection[] = [];
		if (cache && hits.length > 0) {
			// The keys the entries of the node have, which can differ from the
			// versions of its data until the index is refreshed.
			const ownKeys = new Set<string>();
			this._index.get(node.id)?.value.forEach((v) => ownKeys.add(v.key));
			for (const hit of hits) {
				const parent = hit.object.parent as {
					SDid?: string;
					SDversion?: string;
				} | null;
				const key = `${parent?.SDid}_${parent?.SDversion}`;
				if (!ownKeys.has(key)) unmatched.push(hit);
				else {
					const list = byKey.get(key);
					if (list) list.push(hit);
					else byKey.set(key, [hit]);
				}
			}
		}

		const batchedMeshes = new Set<THREE.BatchedMesh>();
		object.traverse((child) => {
			const batch = child.userData.batchedMesh as
				| THREE.BatchedMesh
				| undefined;
			// A batch is only tested if the ray can hit one of its members
			// of this node (the batch raycast visits every instance).
			if (
				batch &&
				!batchedMeshes.has(batch) &&
				this.rayHitsMemberBounds(this._raycaster.ray, child, batch)
			)
				batchedMeshes.add(batch);
		});

		const result = {
			hits,
			byKey,
			unmatched,
			unmatchedTaken: false,
			batchedMeshes,
		};
		cache?.set(object, result);
		return result;
	}

	/**
	 * Geometric face normal in world space.
	 * Three.js keeps `face.normal` in the mesh's local space. An instanced
	 * hit also needs that instance's matrix.
	 */
	private worldFaceNormal(
		intersection: THREE.Intersection,
	): [number, number, number] | undefined {
		const local = intersection.face?.normal;
		if (!local) return undefined;
		const object = intersection.object;
		let worldMatrix = object.matrixWorld;
		const batchedId =
			object instanceof THREE.BatchedMesh
				? intersection.batchId
				: undefined;
		const instancedId =
			object instanceof THREE.InstancedMesh
				? intersection.instanceId
				: undefined;
		const perObjectId = batchedId ?? instancedId;
		if (
			perObjectId !== undefined &&
			(object instanceof THREE.BatchedMesh ||
				object instanceof THREE.InstancedMesh)
		) {
			object.getMatrixAt(perObjectId, this._instanceMatrix);
			this._instanceWorldMatrix.multiplyMatrices(
				object.matrixWorld,
				this._instanceMatrix,
			);
			worldMatrix = this._instanceWorldMatrix;
		}
		this._normalMatrix.getNormalMatrix(worldMatrix);
		this._worldNormal.copy(local).applyMatrix3(this._normalMatrix);
		if (this._worldNormal.lengthSq() < 1e-20) return undefined;
		this._worldNormal.normalize();
		return [this._worldNormal.x, this._worldNormal.y, this._worldNormal.z];
	}

	private isNodeWithinOwner(node: ITreeNode, owner: ITreeNode): boolean {
		let currentNode: ITreeNode | undefined = node;
		while (currentNode) {
			if (currentNode === owner) return true;
			currentNode = currentNode.parent;
		}
		return false;
	}

	/**
	 * Map an InstancedMesh hit to the GeometryData for that slot. The slot key
	 * is `${node.id}:${geometry.id}`; falling back to the first matching hash
	 * would pick the wrong primitive when one node has several identical ones.
	 */
	private resolveBatchedGeometry(
		hitNode: ITreeNode,
		batchId: number | undefined,
		batchKeys: (string | undefined)[] | undefined,
		batchGeometries: (GeometryData | undefined)[] | undefined,
	): GeometryData | undefined {
		if (batchId === undefined) return undefined;
		const stored = batchGeometries?.[batchId];
		if (stored && hitNode.data.includes(stored)) return stored;
		const nodeKey = batchKeys?.[batchId];
		const prefix = hitNode.id + ":";
		const geometryId = nodeKey?.startsWith(prefix)
			? nodeKey.slice(prefix.length)
			: undefined;
		if (!geometryId) return stored;
		return (
			(hitNode.data.find(
				(data) =>
					data instanceof GeometryData && data.id === geometryId,
			) as GeometryData | undefined) ?? stored
		);
	}

	private resolveInstancedGeometry(
		hitNode: ITreeNode,
		mesh: THREE.InstancedMesh,
		instanceId: number | undefined,
		instanceHash: string | undefined,
		fallback: GeometryData | undefined,
	): GeometryData | undefined {
		const instanceKeys = mesh.userData.instanceKeys as
			| (string | undefined)[]
			| undefined;
		const nodeKey =
			instanceId !== undefined ? instanceKeys?.[instanceId] : undefined;
		const prefix = hitNode.id + ":";
		const geometryId = nodeKey?.startsWith(prefix)
			? nodeKey.slice(prefix.length)
			: undefined;
		if (geometryId) {
			const byId = hitNode.data.find(
				(d) => d instanceof GeometryData && d.id === geometryId,
			) as GeometryData | undefined;
			if (byId) return byId;
		}
		return (
			(hitNode.data.find(
				(d) =>
					d instanceof GeometryData &&
					(
						d as GeometryData & {
							instanceHash?: string;
						}
					).instanceHash === instanceHash,
			) as GeometryData | undefined) ?? fallback
		);
	}

	// #endregion Private Methods (5)
}
