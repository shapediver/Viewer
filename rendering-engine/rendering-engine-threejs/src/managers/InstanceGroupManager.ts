import {type IBox} from "@shapediver/viewer.shared.math";
import {GeometryData, ITreeNode} from "@shapediver/viewer.shared.node-tree";
import {RENDERER_TYPE} from "@shapediver/viewer.shared.types";
import * as THREE from "three";
import {GemMaterial} from "../materials/GemMaterial";
import {RenderingEngine} from "../RenderingEngine";
import {
	composeInstanceMatrix,
	InstanceColorCache,
	sameMatrix,
	transformBox,
} from "./instanceGroup/InstanceGroupUtils";

interface InstanceGroup {
	groupKey: string;
	instanceHash: string;
	defaultMesh: THREE.InstancedMesh;
	effectMeshes: Map<string, THREE.InstancedMesh>; // sorted effect-key combination → mesh

	// Default mesh slot tracking
	nodeToIndex: Map<string, number>; // nodeId → slot index in defaultMesh
	indexToNode: Map<number, ITreeNode>; // slot index → node
	indexToKey: Map<number, string>; // slot index → nodeId (node+geometry key)
	count: number; // active instance count in defaultMesh

	// Per-node data for reconstruction after swap
	nodeMatrices: Map<string, Float32Array>; // nodeId → flat column-major mat4
	nodeColors: Map<string, [number, number, number]>; // nodeId → RGB
	nodeVisible: Map<string, boolean>; // nodeId → effective visibility
	nodeRefs: Map<string, ITreeNode>; // nodeId → tree node
	nodeGeometries: Map<string, GeometryData>; // nodeId → source data
	// Offset of a baked-transform occurrence relative to the shared geometry;
	// the rendered instance matrix is worldMatrix * offset.
	nodeOffsets: Map<string, THREE.Matrix4>; // nodeId → offset
	// World matrix of an occurrence with an offset, as its slot was composed
	// from it (without an offset it is the slot matrix itself).
	nodeWorlds: Map<string, Float32Array>; // nodeId → world matrix
	// World box of each occurrence (geometry box times the slot matrix),
	// made each time the slot matrix is set (once per pass) and used for the
	// group bounds and the node's bounding box.
	nodeBoxes: Map<string, THREE.Box3>; // nodeId → box

	// Effects each node participates in.
	nodeEffects: Map<string, Set<string>>; // nodeId → effect keys
	nodeEffectMeshKeys: Map<string, string>; // nodeId → effectMeshes key
	// Per-occurrence material overrides (interaction highlights). An override
	// moves the instance into its own effect batch instead of re-materialing
	// the whole group.
	materialOverrides: Map<string, THREE.Material>; // nodeId → material
	sharedMaterialId?: string;
	sharedMaterialSourceUuid?: string;
	// Material id each occurrence was registered with. Color-only glTF
	// variants keep distinct ids (the tint lives in instanceColor); a later
	// assignment of a different material id is a real per-occurrence override.
	nodeSourceMaterialIds: Map<string, string | undefined>;
	// One primitive-cache retain per group; released in _disposeGroup.
	primitiveCacheKey: string;

	// Nearest-first slot order of defaultMesh (SS-10489). The order is
	// stale after the slots changed, or once the direction from the mesh to
	// the camera turned more than DEPTH_ORDER_TURN since the last sort.
	depthOrderStale: boolean;
	depthOrderChanges: number; // slots added or removed since the last sort
	depthOrderDirection?: THREE.Vector3; // unit vector, mesh centre → camera
	depthOrderOrthographic?: boolean;
}

// Effect-key prefix for per-occurrence material overrides. The suffix is the
// geometry id, so each overridden occurrence gets its own batch.
const MATERIAL_OVERRIDE_PREFIX = "material-override:";

/**
 * Uploads one instance slot of an instance attribute in the next frame,
 * instead of the whole attribute (SS-10564). Slots written one after the
 * other (a group being filled) extend one range.
 */
function uploadSlot(attribute: THREE.BufferAttribute, index: number): void {
	const size = attribute.itemSize;
	const start = index * size;
	const ranges = attribute.updateRanges;
	const last = ranges[ranges.length - 1];
	if (last !== undefined && last.start + last.count === start)
		last.count += size;
	else if (ranges.length >= MAX_UPLOAD_RANGES) {
		// Ranges pile up while the mesh is not drawn (three.js clears them
		// at the upload): one range over everything instead.
		attribute.clearUpdateRanges();
		attribute.addUpdateRange(0, attribute.array.length);
	} else attribute.addUpdateRange(start, size);
	attribute.needsUpdate = true;
}

/** Whether a slot of the mesh already holds `matrix` (as stored, float32). */
function slotMatrixEquals(
	mesh: THREE.InstancedMesh,
	index: number,
	matrix: ArrayLike<number>,
): boolean {
	const array = mesh.instanceMatrix.array as Float32Array;
	const offset = index * 16;
	for (let i = 0; i < 16; i++)
		if (array[offset + i] !== Math.fround(matrix[i])) return false;
	return true;
}

/**
 * Uploads the first `count` slots of an instance attribute in the next
 * frame. A range, not an empty list: three.js uploads only the ranges when
 * there are some, so a slot written by {@link uploadSlot} before the next
 * upload must not shrink the upload to that slot.
 */
function uploadSlots(attribute: THREE.BufferAttribute, count: number): void {
	attribute.clearUpdateRanges();
	attribute.addUpdateRange(0, count * attribute.itemSize);
	attribute.needsUpdate = true;
}

/**
 * A group is sorted again once the direction from its mesh to the camera
 * turned more than this (30 degrees, SS-10489).
 */
const DEPTH_ORDER_TURN = Math.cos(Math.PI / 6);

/**
 * Share of a group's slots that must be added or removed before it is
 * sorted again without a turn.
 */
const DEPTH_ORDER_CHANGES = 1 / 16;

/** Distance buckets of the depth order: an approximate order is enough. */
const DEPTH_ORDER_BUCKETS = 1024;

/** Scratch objects of `updateDepthOrder`. */
const DEPTH_CAMERA = new THREE.Vector3();
const DEPTH_FORWARD = new THREE.Vector3();
const DEPTH_CENTER = new THREE.Vector3();
const DEPTH_DIRECTION = new THREE.Vector3();
let depthKeys = new Float32Array(0);
const depthBuckets = new Uint32Array(DEPTH_ORDER_BUCKETS + 1);
let depthOrder = new Uint32Array(0);
let depthMatrices = new Float32Array(0);
let depthColors = new Float32Array(0);

/** Empty highlight meshes a group keeps for the next highlight. */
const MAX_KEPT_OVERRIDE_MESHES = 4;

/** More slot ranges than this upload the whole attribute. */
const MAX_UPLOAD_RANGES = 64;

/** Scratch objects of `_growBounds`. */
const GROW_BOX = new THREE.Box3();
const GROW_MATRIX = new THREE.Matrix4();
const GROW_SPHERE = new THREE.Sphere();
/** Scratch box of the group box (the union of the occurrence boxes). */
const UNION_BOX = new THREE.Box3();
/** Scratch colour of the slot colours written with `setColorAt`. */
const SLOT_COLOR = new THREE.Color();
/** Relative tolerance of a data box against the drawn geometry's box. */
const BOX_TOLERANCE = 1e-6;

/** The colour cache holds at most this many distinct colours. */
const MAX_CACHED_COLORS = 256;

/**
 * Manages GPU-instanced meshes and their per-instance operations.
 *
 * Each group of primitives sharing the same geometry hash is represented by
 * one or more THREE.InstancedMesh objects:
 *  - defaultMesh: contains all instances that have no active post-processing effect
 *  - effectMeshes: lazily-created meshes partitioned by the complete set of
 *    post-processing effects an instance participates in (outline, bloom, …)
 *
 * All InstancedMeshes are direct children of `instancedRoot`, which must be
 * added to the THREE scene by the owner (RenderingEngine / SceneTreeManager).
 */
export class InstanceGroupManager {
	// #region Properties (3)

	private readonly _groups = new Map<string, InstanceGroup>();
	/**
	 * Groups whose mesh bounds are recomputed at the next commit (over their
	 * instances). A hide keeps the bounds and a show or move grows them by
	 * the one instance (SS-10564): those groups are only loose, made exact
	 * by {@link tightenBounds} at the next full scene update.
	 */
	private readonly _boundsDirtyGroups = new Set<InstanceGroup>();
	/**
	 * Effect meshes whose bounds are recomputed at the next commit, without
	 * the rest of their group (a highlight moves one instance into one mesh).
	 */
	private readonly _boundsDirtyMeshes = new Set<THREE.InstancedMesh>();
	/** Loose groups, with the number of loose updates since exact bounds. */
	private readonly _looseGroups = new Map<InstanceGroup, number>();
	private _suspendBoundsCommit = false;
	// A tree node may contain more than one primitive. Keep those registrations
	// separate: using only node.id makes every primitive after the first look like
	// a reload and drops it from its instanced batch.
	private readonly _nodeToHash = new Map<string, string>(); // node+geometry → instanceHash
	// Scene-tree updates look registrations up per tree node. Without this index
	// every visibility or transform change scans all registered keys.
	private readonly _nodeKeysByTreeNode = new Map<string, Set<string>>(); // treeNodeId → nodeIds
	// Material overrides address registrations by their GeometryData id.
	private readonly _nodeKeysByGeometry = new Map<string, Set<string>>(); // geometryId → nodeIds
	private readonly _geometryIdByNodeKey = new Map<string, string>(); // nodeId → geometryId
	// Occurrences registered or refreshed in the scene pass that runs: the
	// pass does not refresh them a second time (SS-10782).
	private readonly _passKeys = new Set<string>();
	private readonly _colorCache: InstanceColorCache;

	/**
	 * SceneTreeManager batches instantiable geometry here by default. Set to
	 * false to use the regular per-mesh rendering path for this viewport.
	 */
	public enabled = true;

	/** Number of slot sorts of {@link updateDepthOrder}, for tests. */
	public depthOrderSorts = 0;

	readonly instancedRoot: THREE.Group = new THREE.Group();

	private _depthOrder = true;

	// #endregion Properties (3)

	// #region Constructors (1)

	constructor(private readonly _renderingEngine: RenderingEngine) {
		this.instancedRoot.matrixAutoUpdate = false;
		this.instancedRoot.name = "instancedRoot";
		// A miss converts through createThreeJsColor, which also registers
		// the colour for the colour adjustment.
		this._colorCache = new InstanceColorCache(
			(color) => this._renderingEngine.createThreeJsColor(color),
			MAX_CACHED_COLORS,
		);
	}

	// #endregion Constructors (1)

	// #region Public Methods (7)

	/**
	 * Register a node as part of an instanced group.
	 * Creates the InstancedMesh if this is the first node for the given hash.
	 * Returns the defaultMesh so callers can reference it.
	 */
	public addNode(
		node: ITreeNode,
		geometry: GeometryData,
		bufferGeometry: THREE.BufferGeometry,
		material: THREE.Material | undefined,
		groupKey: string = this.getGroupKey(geometry),
	): THREE.InstancedMesh {
		const instanceHash = geometry.instanceHash!;
		let group = this._groups.get(groupKey);

		if (!group) {
			const initialCapacity = Math.max(geometry.instanceColors.length, 4);
			const instancedMesh = new THREE.InstancedMesh(
				bufferGeometry,
				material!,
				initialCapacity,
			);
			instancedMesh.count = 0;
			instancedMesh.frustumCulled = true;
			instancedMesh.matrixAutoUpdate = false;
			instancedMesh.castShadow = geometry.castShadow;
			instancedMesh.receiveShadow = !(material instanceof GemMaterial)
				? geometry.receiveShadow
				: false;
			instancedMesh.renderOrder = geometry.renderOrder;
			instancedMesh.userData.instanceHash = instanceHash;
			// Renderer type the shared material was built for; a switch
			// rebuilds it. Read by the loader for every occurrence.
			instancedMesh.userData.rendererType = this._renderingEngine.type;
			instancedMesh.userData.instanceNodes = [] as (
				| ITreeNode
				| undefined
			)[];
			instancedMesh.userData.instanceKeys = [] as (string | undefined)[];

			group = {
				groupKey,
				instanceHash,
				defaultMesh: instancedMesh,
				effectMeshes: new Map(),
				nodeToIndex: new Map(),
				indexToNode: new Map(),
				indexToKey: new Map(),
				count: 0,
				nodeMatrices: new Map(),
				nodeColors: new Map(),
				nodeVisible: new Map(),
				nodeRefs: new Map(),
				nodeGeometries: new Map(),
				nodeOffsets: new Map(),
				nodeWorlds: new Map(),
				nodeBoxes: new Map(),
				nodeEffects: new Map(),
				nodeEffectMeshKeys: new Map(),
				materialOverrides: new Map(),
				sharedMaterialId: geometry.material?.id,
				sharedMaterialSourceUuid: material?.userData
					.sourceMaterialUuid as string | undefined,
				nodeSourceMaterialIds: new Map(),
				primitiveCacheKey:
					geometry.primitive.id + "_" + geometry.primitive.version,
				depthOrderStale: true,
				depthOrderChanges: 0,
			};
			this._groups.set(groupKey, group);
			this.instancedRoot.add(instancedMesh);
			this._renderingEngine.renderingManager.requestCompile(
				instancedMesh,
			);
		} else if (material && group.defaultMesh.material !== material) {
			// renderer type switch: the loader built a material for the new
			// type and tracks it after this call
			this._setGroupMaterial(group, material, false);
			group.defaultMesh.userData.rendererType =
				this._renderingEngine.type;
			group.sharedMaterialId = geometry.material?.id;
			group.defaultMesh.receiveShadow = !(material instanceof GemMaterial)
				? geometry.receiveShadow
				: false;
		}

		const geometryId = geometry.id;
		const treeNodeId = node.id;
		const nodeId = `${treeNodeId}:${geometryId}`;

		// If already registered, refresh matrix and color (re-load scenario;
		// in attribute mode a re-load carries a new attribute color)
		if (this._nodeToHash.has(nodeId)) {
			this._refreshNodeMatrix(group, node, nodeId);
			this._setNodeColor(group, nodeId, this._computeNodeColor(geometry));
			this._notePass(nodeId);
			return group.defaultMesh;
		}

		this._nodeToHash.set(nodeId, groupKey);
		let treeNodeKeys = this._nodeKeysByTreeNode.get(treeNodeId);
		if (!treeNodeKeys) {
			treeNodeKeys = new Set();
			this._nodeKeysByTreeNode.set(treeNodeId, treeNodeKeys);
		}
		treeNodeKeys.add(nodeId);
		let geometryKeys = this._nodeKeysByGeometry.get(geometryId);
		if (!geometryKeys) {
			geometryKeys = new Set();
			this._nodeKeysByGeometry.set(geometryId, geometryKeys);
		}
		geometryKeys.add(nodeId);
		this._geometryIdByNodeKey.set(nodeId, geometryId);
		const materialData = geometry.material;
		const attributes =
			this._renderingEngine.type === RENDERER_TYPE.ATTRIBUTES;
		group.nodeSourceMaterialIds.set(
			nodeId,
			attributes
				? (geometry.attributeMaterial?.id ?? materialData?.id)
				: materialData?.id,
		);
		group.nodeRefs.set(nodeId, node);
		group.nodeGeometries.set(nodeId, geometry);
		const offsetMatrix = geometry.instanceOffsetMatrix;
		if (offsetMatrix)
			group.nodeOffsets.set(
				nodeId,
				new THREE.Matrix4().fromArray(offsetMatrix),
			);

		const rgb = this._computeNodeColor(geometry, attributes);

		const matrix = this._composeInstanceMatrix(
			group,
			nodeId,
			this._worldMatrixOf(node),
		);
		group.nodeMatrices.set(nodeId, matrix);
		const box = this._storeBox(group, nodeId, matrix);
		group.nodeColors.set(nodeId, rgb);
		group.nodeVisible.set(nodeId, true);

		// Grow buffers if needed
		if (group.count >= group.defaultMesh.instanceMatrix.count) {
			this._growMeshBuffers(group.defaultMesh);
		}

		const idx = group.count;
		this._setSlotMatrix(group.defaultMesh, idx, matrix);
		this._setSlotColor(group.defaultMesh, idx, rgb);

		group.nodeToIndex.set(nodeId, idx);
		group.indexToNode.set(idx, node);
		group.indexToKey.set(idx, nodeId);
		this._writeInstanceSlot(group.defaultMesh, idx, node, nodeId);
		group.count++;
		group.defaultMesh.count = group.count;
		group.depthOrderStale = true;

		uploadSlot(group.defaultMesh.instanceMatrix, idx);
		if (group.defaultMesh.instanceColor)
			uploadSlot(group.defaultMesh.instanceColor, idx);

		this._growBounds(group, group.defaultMesh, matrix, box);
		this._notePass(nodeId);
		return group.defaultMesh;
	}

	/**
	 * Unregister a node from its instance group.
	 * Uses swap-and-pop so the InstancedMesh never has gaps.
	 */
	public removeNode(node: ITreeNode, nodeKey?: string): boolean {
		const nodeId = nodeKey ?? this._getNodeKeys(node.id)[0];
		if (!nodeId) return false;
		const instanceHash = this._nodeToHash.get(nodeId);
		if (!instanceHash) return false;

		const group = this._groups.get(instanceHash);
		if (!group) return false;

		// The override is gone with the node: no other effect may move it
		// into an override mesh while the effects are removed.
		group.materialOverrides.delete(nodeId);
		// Remove from effect first if applicable
		const effectKeys = [...(group.nodeEffects.get(nodeId) ?? [])];
		for (const effectKey of effectKeys)
			this._removeKeyFromEffect(group, node, nodeId, effectKey);

		this._removeFromDefault(group, nodeId);
		group.depthOrderStale = true;
		group.nodeMatrices.delete(nodeId);
		group.nodeColors.delete(nodeId);
		group.nodeVisible.delete(nodeId);
		group.nodeRefs.delete(nodeId);
		group.nodeGeometries.delete(nodeId);
		group.nodeOffsets.delete(nodeId);
		group.nodeWorlds.delete(nodeId);
		group.nodeBoxes.delete(nodeId);
		group.materialOverrides.delete(nodeId);
		group.nodeSourceMaterialIds.delete(nodeId);
		this._nodeToHash.delete(nodeId);
		const treeNodeKeys = this._nodeKeysByTreeNode.get(node.id);
		if (treeNodeKeys) {
			treeNodeKeys.delete(nodeId);
			if (treeNodeKeys.size === 0)
				this._nodeKeysByTreeNode.delete(node.id);
		}
		const geometryId = this._geometryIdByNodeKey.get(nodeId);
		if (geometryId !== undefined) {
			this._geometryIdByNodeKey.delete(nodeId);
			const geometryKeys = this._nodeKeysByGeometry.get(geometryId);
			if (geometryKeys) {
				geometryKeys.delete(nodeId);
				if (geometryKeys.size === 0)
					this._nodeKeysByGeometry.delete(geometryId);
			}
		}

		// Dispose empty groups
		if (group.nodeMatrices.size === 0) {
			this._disposeGroup(group);
			this._groups.delete(instanceHash);
			return true;
		}
		return false;
	}

	/**
	 * Add an effect to all instanced primitives of a node. Each instance is held
	 * by exactly one mesh, keyed by its complete effect set, so combining
	 * effects never renders it twice. Returns the effect meshes now holding the
	 * node's instances.
	 */
	public addToEffect(
		node: ITreeNode,
		effectKey: string,
	): THREE.InstancedMesh[] {
		const meshes: THREE.InstancedMesh[] = [];
		for (const nodeId of this._getNodeKeys(node.id)) {
			const instanceHash = this._nodeToHash.get(nodeId);
			const group = instanceHash
				? this._groups.get(instanceHash)
				: undefined;
			if (!group) continue;

			const nodeEffects = group.nodeEffects.get(nodeId);
			if (!nodeEffects?.has(effectKey)) {
				const effects = nodeEffects ?? new Set<string>();
				effects.add(effectKey);
				group.nodeEffects.set(nodeId, effects);
				this._moveToEffectMesh(group, node, nodeId, effects);
				// The occurrence is in another mesh now: the pick bounds
				// hierarchy reads the slots again after a material change.
				this._renderingEngine.sceneTreeManager.recordChannel(
					"material",
				);
			}
			const effectMesh = this._getEffectMesh(group, nodeId);
			if (effectMesh && !meshes.includes(effectMesh))
				meshes.push(effectMesh);
		}
		this.commitBounds();
		return meshes;
	}

	/**
	 * Remove one effect from all instanced primitives of a node and move them
	 * to the matching remaining batches.
	 */
	public removeFromEffect(node: ITreeNode, effectKey: string): void {
		for (const nodeId of this._getNodeKeys(node.id)) {
			const instanceHash = this._nodeToHash.get(nodeId);
			const group = instanceHash
				? this._groups.get(instanceHash)
				: undefined;
			if (!group) continue;
			this._removeKeyFromEffect(group, node, nodeId, effectKey);
			this._renderingEngine.sceneTreeManager.recordChannel("material");
		}
		this.commitBounds();
	}

	/**
	 * Look up the tree node for a given InstancedMesh + instanceId.
	 * Used by the intersection engine.
	 */
	public findNodeByMeshAndIndex(
		mesh: THREE.InstancedMesh,
		instanceId: number,
	): ITreeNode | undefined {
		const instanceNodes = mesh.userData.instanceNodes as
			| (ITreeNode | undefined)[]
			| undefined;
		return instanceNodes?.[instanceId];
	}

	/** Returns true if the node participates in any instance group. */
	public isInstanced(nodeId: string): boolean {
		return this._getNodeKeys(nodeId).length > 0;
	}

	/**
	 * Refresh the transform of an already registered instance. An occurrence
	 * registered or refreshed in the pass that runs is left as it is.
	 */
	public updateNode(node: ITreeNode): void {
		for (const nodeId of this._nodeKeysByTreeNode.get(node.id) ?? []) {
			if (this._passKeys.has(nodeId)) continue;
			const instanceHash = this._nodeToHash.get(nodeId);
			const group = instanceHash
				? this._groups.get(instanceHash)
				: undefined;
			if (group) this._refreshNodeMatrix(group, node, nodeId);
		}
		this.commitBounds();
	}

	/** Set effective visibility for one registered instance. */
	public setNodeVisible(nodeId: string, visible: boolean): void {
		for (const key of this._getNodeKeys(nodeId)) {
			const instanceHash = this._nodeToHash.get(key);
			const group = instanceHash
				? this._groups.get(instanceHash)
				: undefined;
			if (!group) continue;

			const wasVisible = group.nodeVisible.get(key) !== false;
			if (wasVisible === visible) continue;
			group.nodeVisible.set(key, visible);

			const node = group.nodeRefs.get(key);
			if (!node) continue;

			if (!visible) {
				if (group.nodeToIndex.has(key)) {
					this._removeFromDefault(group, key);
					group.depthOrderStale = true;
				} else if (group.nodeEffectMeshKeys.has(key))
					this._removeFromEffectMesh(group, key);
				continue;
			}

			const effects = group.nodeEffects.get(key);
			if (effects && effects.size > 0)
				this._moveToEffectMesh(group, node, key, effects);
			else {
				this._addBackToDefault(group, key, node);
				group.depthOrderStale = true;
			}
		}
		this.commitBounds();
	}

	/** Replace the shared material used by the non-effect instances in a group. */
	public updateMaterial(
		instanceHash: string | undefined,
		material: THREE.Material,
	): void {
		if (!instanceHash) return;
		const groups = [...this._groups.values()].filter(
			(group) => group.instanceHash === instanceHash,
		);
		groups.forEach((group, index) => {
			this._setGroupMaterial(
				group,
				index === 0 ? material : material.clone(),
			);
		});
	}

	/**
	 * Apply a per-occurrence material override (e.g. an interaction highlight)
	 * to the instances registered for the given GeometryData. The instances
	 * move into their own effect batch carrying the override material, so the
	 * rest of the group keeps its shared material.
	 *
	 * `material` is the loaded source material of the effect. The group
	 * draws a clone of it, made once per (group, source material) and kept
	 * when its batch empties, so the next highlight with the same effect
	 * links no program and uploads no buffer of its own.
	 */
	public setMaterialOverride(
		geometryId: string,
		material: THREE.Material,
		nodeKey?: string,
	): void {
		// one effect per source material: the occurrences with the same
		// effect share one mesh, and a node-less and a per-node call add and
		// remove the same key
		const effectKey = MATERIAL_OVERRIDE_PREFIX + material.uuid;
		for (const nodeId of this._occurrenceKeys(geometryId, nodeKey)) {
			const instanceHash = this._nodeToHash.get(nodeId);
			const group = instanceHash
				? this._groups.get(instanceHash)
				: undefined;
			const node = group?.nodeRefs.get(nodeId);
			if (!group || !node) continue;

			const effects = group.nodeEffects.get(nodeId) ?? new Set<string>();
			// Override replaced while active: leave the old material's mesh.
			const previous = group.materialOverrides.get(nodeId);
			if (previous && previous !== material)
				effects.delete(MATERIAL_OVERRIDE_PREFIX + previous.uuid);
			group.materialOverrides.set(nodeId, material);
			if (!effects.has(effectKey)) {
				effects.add(effectKey);
				group.nodeEffects.set(nodeId, effects);
				this._moveToEffectMesh(group, node, nodeId, effects);
			}
		}
		this.commitBounds();
	}

	/**
	 * Refresh the per-instance color of every registration of a GeometryData
	 * (used by attribute visualization, where each occurrence carries its own
	 * flat attribute color).
	 */
	public updateNodeColor(geometry: GeometryData): void {
		const rgb = this._computeNodeColor(geometry);
		for (const nodeId of this._nodeKeysByGeometry.get(geometry.id) ?? []) {
			const instanceHash = this._nodeToHash.get(nodeId);
			const group = instanceHash
				? this._groups.get(instanceHash)
				: undefined;
			if (group) this._setNodeColor(group, nodeId, rgb);
		}
	}

	/** The occurrences of a GeometryData: one when a node key is given, else all. */
	private _occurrenceKeys(
		geometryId: string,
		nodeKey?: string,
	): Iterable<string> {
		const keys = this._nodeKeysByGeometry.get(geometryId);
		if (nodeKey === undefined) return keys ?? [];
		return keys?.has(nodeKey) ? [nodeKey] : [];
	}

	/** Whether the occurrence of the geometry under the node key is registered. */
	public hasOccurrence(geometryId: string, nodeKey: string): boolean {
		return this._nodeKeysByGeometry.get(geometryId)?.has(nodeKey) ?? false;
	}

	public hasGeometry(geometryId: string): boolean {
		return (this._nodeKeysByGeometry.get(geometryId)?.size ?? 0) > 0;
	}

	public getGeometryColor(geometryId: string): THREE.Color | undefined {
		for (const nodeId of this._nodeKeysByGeometry.get(geometryId) ?? []) {
			const groupKey = this._nodeToHash.get(nodeId);
			const rgb = groupKey
				? this._groups.get(groupKey)?.nodeColors.get(nodeId)
				: undefined;
			if (rgb) return new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2]);
		}
		return;
	}

	public setGeometryColor(geometryId: string, color: THREE.Color): void {
		const rgb: [number, number, number] = [color.r, color.g, color.b];
		for (const nodeId of this._nodeKeysByGeometry.get(geometryId) ?? []) {
			const groupKey = this._nodeToHash.get(nodeId);
			const group = groupKey ? this._groups.get(groupKey) : undefined;
			if (group) this._setNodeColor(group, nodeId, rgb);
		}
	}

	/** Recompute instance colors after global color correction changes. */
	public refreshColors(): void {
		this._groups.forEach((group) =>
			group.nodeGeometries.forEach((geometry, nodeId) =>
				this._setNodeColor(
					group,
					nodeId,
					this._computeNodeColor(geometry),
				),
			),
		);
	}

	/** Remove a per-occurrence material override set via setMaterialOverride. */
	public clearMaterialOverride(geometryId: string, nodeKey?: string): void {
		for (const nodeId of this._occurrenceKeys(geometryId, nodeKey)) {
			const instanceHash = this._nodeToHash.get(nodeId);
			const group = instanceHash
				? this._groups.get(instanceHash)
				: undefined;
			const node = group?.nodeRefs.get(nodeId);
			if (!group || !node) continue;
			const material = group.materialOverrides.get(nodeId);
			if (!material) continue;

			group.materialOverrides.delete(nodeId);
			// The override mesh and its material stay with the group.
			this._removeKeyFromEffect(
				group,
				node,
				nodeId,
				MATERIAL_OVERRIDE_PREFIX + material.uuid,
			);
		}
		this.commitBounds();
	}

	public getDefaultMesh(
		instanceHash: string | undefined,
		geometry?: GeometryData,
		groupKey?: string,
	): THREE.InstancedMesh | undefined {
		if (!instanceHash) return;
		if (geometry)
			return this._groups.get(groupKey ?? this.getGroupKey(geometry))
				?.defaultMesh;
		return [...this._groups.values()].find(
			(group) => group.instanceHash === instanceHash,
		)?.defaultMesh;
	}

	public getSharedMaterialId(
		instanceHash: string | undefined,
	): string | undefined {
		if (!instanceHash) return;
		return [...this._groups.values()].find(
			(group) => group.instanceHash === instanceHash,
		)?.sharedMaterialId;
	}

	public hasSharedMaterialSourceChanged(
		instanceHash: string | undefined,
		sourceMaterialUuid: string,
	): boolean {
		if (!instanceHash) return false;
		return [...this._groups.values()].some(
			(group) =>
				group.instanceHash === instanceHash &&
				group.sharedMaterialSourceUuid !== sourceMaterialUuid,
		);
	}

	/**
	 * True when this geometry's current material is not the one the occurrence
	 * was registered with. Color variants of a batched primitive have unique
	 * material ids by design and must not create override batches.
	 */
	public hasOccurrenceMaterialChanged(
		geometryId: string,
		materialId: string | undefined,
		nodeKey?: string,
	): boolean {
		for (const nodeId of this._occurrenceKeys(geometryId, nodeKey)) {
			const instanceHash = this._nodeToHash.get(nodeId);
			const group = instanceHash
				? this._groups.get(instanceHash)
				: undefined;
			if (!group) continue;
			if (group.nodeSourceMaterialIds.get(nodeId) !== materialId)
				return true;
		}
		return false;
	}

	/** Return the effect meshes currently containing this tree node's instances. */
	public getEffectMeshesForNode(treeNodeId: string): THREE.InstancedMesh[] {
		const meshes: THREE.InstancedMesh[] = [];
		for (const nodeId of this._getNodeKeys(treeNodeId)) {
			const instanceHash = this._nodeToHash.get(nodeId);
			const group = instanceHash
				? this._groups.get(instanceHash)
				: undefined;
			const effectMesh = group
				? this._getEffectMesh(group, nodeId)
				: undefined;
			if (effectMesh && !meshes.includes(effectMesh))
				meshes.push(effectMesh);
		}
		return meshes;
	}

	/** Returns all active InstancedMeshes (default + effect) for a tree node. */
	public getMeshesForNode(treeNodeId: string): THREE.InstancedMesh[] {
		const result: THREE.InstancedMesh[] = [];
		for (const nodeId of this._getNodeKeys(treeNodeId)) {
			const instanceHash = this._nodeToHash.get(nodeId);
			const group = instanceHash
				? this._groups.get(instanceHash)
				: undefined;
			if (!group) continue;
			if (!result.includes(group.defaultMesh))
				result.push(group.defaultMesh);
			group.effectMeshes.forEach((m) => {
				if (!result.includes(m)) result.push(m);
			});
		}
		return result;
	}

	/**
	 * Draw the instances of opaque instanced meshes nearest first
	 * (SS-10489). Off keeps the slots in the order they have.
	 */
	public get depthOrder(): boolean {
		return this._depthOrder;
	}

	public set depthOrder(value: boolean) {
		if (this._depthOrder === value) return;
		this._depthOrder = value;
		// the order may be stale for any camera now
		if (value) this._groups.forEach((g) => (g.depthOrderStale = true));
	}

	/**
	 * Puts the instances of each opaque default mesh in nearest-first slot
	 * order for `camera`, so the depth test discards the hidden surfaces
	 * before they are shaded (SS-10489). A mesh is sorted again only after
	 * its slots changed, or when the direction from it to the camera turned
	 * more than 30 degrees, so most frames cost one dot product per group.
	 * Call once per frame, before the scene is drawn. Each viewport has its
	 * own manager, so the camera is always the one of this viewport.
	 *
	 * Slot indices are not stable: go through the group maps or the slot
	 * arrays of `userData`, never keep a slot index.
	 */
	public updateDepthOrder(camera: THREE.Camera): void {
		if (!this._depthOrder || this._groups.size === 0) return;
		const cameraPosition = camera.parent
			? camera.getWorldPosition(DEPTH_CAMERA)
			: DEPTH_CAMERA.copy(camera.position);
		const orthographic =
			(camera as THREE.OrthographicCamera).isOrthographicCamera === true;
		// An orthographic camera sorts along its view direction.
		const forward = orthographic
			? camera.getWorldDirection(DEPTH_FORWARD)
			: undefined;
		for (const group of this._groups.values()) {
			const mesh = group.defaultMesh;
			const material = mesh.material as THREE.Material;
			// Without a depth test or depth write the last drawn copy wins:
			// the order would decide the picture, so keep the slot order.
			if (
				group.count < 2 ||
				!mesh.visible ||
				!mesh.boundingSphere ||
				material.transparent ||
				!material.depthTest ||
				!material.depthWrite
			)
				continue;
			const direction = forward
				? DEPTH_DIRECTION.copy(forward).negate()
				: DEPTH_DIRECTION.subVectors(
						cameraPosition,
						DEPTH_CENTER.copy(
							mesh.boundingSphere.center,
						).applyMatrix4(mesh.matrixWorld),
					).normalize();
			// a NaN centre, or the camera at the centre: no direction
			if (!(direction.lengthSq() > 0)) continue;
			const last = group.depthOrderDirection;
			if (
				!group.depthOrderStale &&
				last !== undefined &&
				group.depthOrderOrthographic === orthographic &&
				last.dot(direction) >= DEPTH_ORDER_TURN
			)
				continue;
			this._sortSlots(group, cameraPosition, forward);
			group.depthOrderStale = false;
			group.depthOrderChanges = 0;
			group.depthOrderOrthographic = orthographic;
			if (last) last.copy(direction);
			else group.depthOrderDirection = direction.clone();
		}
	}

	/** Release group-owned scene objects and references when the renderer closes. */
	public clear(): void {
		this._groups.forEach((group) => this._disposeGroup(group));
		this._groups.clear();
		this._nodeToHash.clear();
		this._nodeKeysByTreeNode.clear();
		this._nodeKeysByGeometry.clear();
		this._geometryIdByNodeKey.clear();
		this.instancedRoot.clear();
		this._boundsDirtyGroups.clear();
		this._boundsDirtyMeshes.clear();
		this._looseGroups.clear();
		this._passKeys.clear();
		this._colorCache.clear();
	}

	/**
	 * The scene pass ended: the occurrences it registered or refreshed are
	 * refreshed again by the next pass.
	 */
	public endPass(): void {
		this._passKeys.clear();
	}

	/**
	 * The world box of an occurrence, made with its slot. `world` is the node's
	 * world matrix of this pass: when the slot was composed from another one
	 * (the node moved after it was registered), the slot is refreshed now.
	 * Returns undefined for an occurrence without a box. Do not keep the box.
	 */
	public getOccurrenceBox(
		node: ITreeNode,
		nodeKey: string,
		world: ArrayLike<number>,
		localBox: IBox,
	): THREE.Box3 | undefined {
		const instanceHash = this._nodeToHash.get(nodeKey);
		const group = instanceHash ? this._groups.get(instanceHash) : undefined;
		const box = group?.nodeBoxes.get(nodeKey);
		if (!group || !box) return;
		// The slot box is made from the drawn geometry's box. The node's
		// box comes from the data's box (the accessor's min and max), which
		// can differ, for example for quantized positions: then the node
		// keeps its own transform.
		if (!this._sameLocalBox(localBox, group.defaultMesh.geometry)) return;
		const composedFrom = group.nodeOffsets.has(nodeKey)
			? group.nodeWorlds.get(nodeKey)
			: group.nodeMatrices.get(nodeKey);
		if (composedFrom && sameMatrix(composedFrom, world)) return box;
		this._refreshNodeMatrix(group, node, nodeKey, world);
		this._notePass(nodeKey);
		return group.nodeBoxes.get(nodeKey);
	}

	/**
	 * Recompute InstancedMesh bounding spheres after instance matrices change.
	 * Call once at the end of a scene conversion, not per instance.
	 */
	public beginBoundsUpdate(): void {
		this._suspendBoundsCommit = true;
	}

	public endBoundsUpdate(): void {
		this._suspendBoundsCommit = false;
		this.commitBounds();
	}

	public commitBounds(): void {
		if (
			this._suspendBoundsCommit ||
			(this._boundsDirtyGroups.size === 0 &&
				this._boundsDirtyMeshes.size === 0)
		)
			return;
		for (const group of this._boundsDirtyGroups) {
			this._looseGroups.delete(group);
			this._updateGroupBounds(group);
			group.effectMeshes.forEach((mesh) => {
				this._boundsDirtyMeshes.delete(mesh);
				this._updateMeshBounds(mesh);
			});
		}
		this._boundsDirtyGroups.clear();
		for (const mesh of this._boundsDirtyMeshes)
			this._updateMeshBounds(mesh);
		this._boundsDirtyMeshes.clear();
	}

	/**
	 * The next commit makes the bounds of every group exact again that a
	 * hide, show or move left larger than needed. For a scene update over
	 * the whole tree.
	 */
	public tightenBounds(): void {
		for (const group of this._looseGroups.keys())
			this._boundsDirtyGroups.add(group);
	}

	/** The bounds of the group's meshes are recomputed at the next commit. */
	private _markBounds(group: InstanceGroup): void {
		this._boundsDirtyGroups.add(group);
	}

	/**
	 * Grows the bounds of `mesh` by one instance at `matrix` (local box times
	 * the matrix, as the regular meshes), instead of a pass over the group.
	 * The bounds may then be larger than needed, which is safe for culling
	 * and the ray test. `box` is the occurrence's box when it is known (it is
	 * then not transformed again).
	 */
	private _growBounds(
		group: InstanceGroup,
		mesh: THREE.InstancedMesh,
		matrix: ArrayLike<number>,
		box?: THREE.Box3,
	): void {
		if (this._boundsDirtyGroups.has(group)) return;
		const geometry = mesh.geometry;
		if (!geometry.boundingBox) geometry.computeBoundingBox();
		if (
			!mesh.boundingBox ||
			!mesh.boundingSphere ||
			!geometry.boundingBox ||
			mesh.boundingBox.isEmpty()
		) {
			this._markBounds(group);
			return;
		}
		const grown =
			box ??
			GROW_BOX.copy(geometry.boundingBox).applyMatrix4(
				GROW_MATRIX.fromArray(matrix),
			);
		mesh.boundingBox.union(grown);
		mesh.boundingSphere.union(grown.getBoundingSphere(GROW_SPHERE));
		this._loosen(group);
	}

	/**
	 * Records a loose update of the group's bounds. After more of them than
	 * the group has instances, the next commit makes the bounds exact again:
	 * a drag or repeated moves cannot grow them without end, and the exact
	 * pass costs at most one per loose update.
	 */
	private _loosen(group: InstanceGroup): void {
		const updates = (this._looseGroups.get(group) ?? 0) + 1;
		if (updates > Math.max(group.count, 8)) this._markBounds(group);
		this._looseGroups.set(group, updates);
	}

	/** Snapshot of the current batching state, for debugging and support. */
	public get stats(): {
		groupCount: number;
		instanceCount: number;
		effectMeshCount: number;
		drawCallCount: number;
		/** Slot sorts for the nearest-first order since the start (SS-10489). */
		depthOrderSorts: number;
	} {
		let instanceCount = 0;
		let effectMeshCount = 0;
		let drawCallCount = 0;
		this._groups.forEach((group) => {
			instanceCount += group.nodeMatrices.size;
			// kept empty highlight meshes are not active
			group.effectMeshes.forEach((mesh) => {
				if (mesh.count > 0) effectMeshCount++;
			});
			if (group.defaultMesh.count > 0) drawCallCount++;
			group.effectMeshes.forEach((mesh) => {
				if (mesh.count > 0) drawCallCount++;
			});
		});
		return {
			groupCount: this._groups.size,
			instanceCount,
			effectMeshCount,
			drawCallCount,
			depthOrderSorts: this.depthOrderSorts,
		};
	}

	// #endregion Public Methods (7)

	// #region Private Methods (22)

	private _writeInstanceSlot(
		mesh: THREE.InstancedMesh,
		index: number,
		node: ITreeNode,
		nodeId: string,
	): void {
		if (!mesh.userData.instanceNodes) mesh.userData.instanceNodes = [];
		if (!mesh.userData.instanceKeys) mesh.userData.instanceKeys = [];
		(mesh.userData.instanceNodes as (ITreeNode | undefined)[])[index] =
			node;
		(mesh.userData.instanceKeys as (string | undefined)[])[index] = nodeId;
	}

	private _clearInstanceSlot(mesh: THREE.InstancedMesh, index: number): void {
		const instanceNodes = mesh.userData.instanceNodes as
			| (ITreeNode | undefined)[]
			| undefined;
		const instanceKeys = mesh.userData.instanceKeys as
			| (string | undefined)[]
			| undefined;
		if (instanceNodes) instanceNodes[index] = undefined;
		if (instanceKeys) instanceKeys[index] = undefined;
	}

	private _getNodeKeys(treeNodeId: string): string[] {
		const keys = this._nodeKeysByTreeNode.get(treeNodeId);
		return keys ? [...keys] : [];
	}

	public getGroupKey(geometry: GeometryData): string {
		return [
			geometry.instanceHash,
			geometry.renderOrder,
			geometry.castShadow ? 1 : 0,
			geometry.receiveShadow ? 1 : 0,
		].join("|");
	}

	/**
	 * The instance color: the color of the current material (else the
	 * parse-time instance color) of the occurrence, or — in
	 * attribute-visualization mode — the current attribute color (the batch
	 * material is white, so the instance color carries the visualization).
	 */
	private _computeNodeColor(
		geometry: GeometryData,
		attributes = this._renderingEngine.type === RENDERER_TYPE.ATTRIBUTES,
	): [number, number, number] {
		const colorRaw = attributes
			? (geometry.attributeMaterial?.color ?? [255, 255, 255, 255])
			: (geometry.material?.color ??
				geometry.instanceColors[0] ?? [255, 255, 255, 255]);
		// Converted once per distinct colour value (and colour adjustment).
		return this._colorCache.get(
			colorRaw,
			this._renderingEngine.automaticColorAdjustment,
		);
	}

	private _worldMatrixOf(node: ITreeNode): ArrayLike<number> {
		return this._renderingEngine.sceneTreeManager.worldMatrixOf(node);
	}

	/** Notes an occurrence as registered or refreshed in the running pass. */
	private _notePass(nodeId: string): void {
		if (this._renderingEngine.sceneTreeManager.passActive)
			this._passKeys.add(nodeId);
	}

	/**
	 * Whether the data's local box equals the drawn geometry's box (within
	 * float precision). Each occurrence's data holds its own copy of the
	 * box, so this compares the six values (no calls per value).
	 */
	private _sameLocalBox(
		localBox: IBox,
		geometry: THREE.BufferGeometry,
	): boolean {
		const threeBox = geometry.boundingBox;
		if (!threeBox) return false;
		const min = localBox.min;
		const max = localBox.max;
		const tmin = threeBox.min;
		const tmax = threeBox.max;
		return (
			Math.abs(min[0] - tmin.x) <=
				BOX_TOLERANCE * (Math.abs(min[0]) + 1) &&
			Math.abs(min[1] - tmin.y) <=
				BOX_TOLERANCE * (Math.abs(min[1]) + 1) &&
			Math.abs(min[2] - tmin.z) <=
				BOX_TOLERANCE * (Math.abs(min[2]) + 1) &&
			Math.abs(max[0] - tmax.x) <=
				BOX_TOLERANCE * (Math.abs(max[0]) + 1) &&
			Math.abs(max[1] - tmax.y) <=
				BOX_TOLERANCE * (Math.abs(max[1]) + 1) &&
			Math.abs(max[2] - tmax.z) <= BOX_TOLERANCE * (Math.abs(max[2]) + 1)
		);
	}

	/**
	 * Makes the world box of an occurrence from the geometry's box and its
	 * slot matrix, reusing its `Box3`. Returns undefined when the geometry
	 * has no box.
	 */
	private _storeBox(
		group: InstanceGroup,
		nodeId: string,
		matrix: ArrayLike<number>,
	): THREE.Box3 | undefined {
		const geometry = group.defaultMesh.geometry;
		if (!geometry.boundingBox) geometry.computeBoundingBox();
		const local = geometry.boundingBox;
		if (!local) {
			group.nodeBoxes.delete(nodeId);
			return;
		}
		let box = group.nodeBoxes.get(nodeId);
		if (!box) {
			box = new THREE.Box3();
			group.nodeBoxes.set(nodeId, box);
		}
		return transformBox(box, local, matrix);
	}

	/** Writes a slot matrix of the default mesh (`setMatrixAt`'s write). */
	private _setSlotMatrix(
		mesh: THREE.InstancedMesh,
		index: number,
		matrix: ArrayLike<number>,
	): void {
		(mesh.instanceMatrix.array as Float32Array).set(matrix, index * 16);
	}

	/** Writes a slot colour (`setColorAt`'s write). */
	private _setSlotColor(
		mesh: THREE.InstancedMesh,
		index: number,
		rgb: [number, number, number],
	): void {
		if (!mesh.instanceColor) {
			mesh.setColorAt(index, SLOT_COLOR.setRGB(rgb[0], rgb[1], rgb[2]));
			return;
		}
		const array = mesh.instanceColor.array as Float32Array;
		array[index * 3] = rgb[0];
		array[index * 3 + 1] = rgb[1];
		array[index * 3 + 2] = rgb[2];
	}

	/**
	 * Makes the bounds of the group's default mesh exact. The box is the union
	 * of the occurrence boxes, which is what `InstancedMesh.computeBoundingBox`
	 * gives; with a hidden slot or a missing box three.js does the pass.
	 */
	private _updateGroupBounds(group: InstanceGroup): void {
		const mesh = group.defaultMesh;
		if (mesh.count === 0) return;
		if (!mesh.geometry.boundingSphere)
			mesh.geometry.computeBoundingSphere();
		mesh.computeBoundingSphere();

		const union = UNION_BOX.makeEmpty();
		let complete = true;
		for (let i = 0, count = mesh.count; i < count; i++) {
			const key = group.indexToKey.get(i);
			const box =
				key === undefined ? undefined : group.nodeBoxes.get(key);
			if (!box || group.nodeVisible.get(key!) === false) {
				complete = false;
				break;
			}
			union.union(box);
		}
		if (!complete) {
			mesh.computeBoundingBox();
			return;
		}
		if (!mesh.boundingBox) mesh.boundingBox = new THREE.Box3();
		mesh.boundingBox.copy(union);
	}

	private _setNodeColor(
		group: InstanceGroup,
		nodeId: string,
		rgb: [number, number, number],
	): void {
		const previous = group.nodeColors.get(nodeId);
		if (
			previous &&
			previous[0] === rgb[0] &&
			previous[1] === rgb[1] &&
			previous[2] === rgb[2]
		)
			return;
		group.nodeColors.set(nodeId, rgb);

		const color = new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2]);
		const idx = group.nodeToIndex.get(nodeId);
		if (idx !== undefined && group.defaultMesh.instanceColor) {
			group.defaultMesh.setColorAt(idx, color);
			uploadSlot(group.defaultMesh.instanceColor, idx);
		}

		const effectMesh = this._getEffectMesh(group, nodeId);
		if (
			effectMesh &&
			effectMesh.instanceColor &&
			!effectMesh.userData.hasMaterialOverride
		) {
			const keys = effectMesh.userData.instanceKeys as (
				| string
				| undefined
			)[];
			const effectIdx = keys.indexOf(nodeId);
			if (effectIdx !== -1) {
				effectMesh.setColorAt(effectIdx, color);
				effectMesh.instanceColor.needsUpdate = true;
			}
		}
	}

	private _removeFromDefault(group: InstanceGroup, nodeId: string): void {
		const index = group.nodeToIndex.get(nodeId);
		if (index === undefined) return;

		const lastIdx = group.count - 1;
		if (index !== lastIdx) {
			const lastNode = group.indexToNode.get(lastIdx)!;
			const lastKey = group.indexToKey.get(lastIdx)!;
			const lastMatrix = this._getVisibleMatrix(group, lastKey);
			const lastColor = group.nodeColors.get(lastKey)!;

			const tempMatrix = new THREE.Matrix4();
			tempMatrix.fromArray(lastMatrix);
			group.defaultMesh.setMatrixAt(index, tempMatrix);

			if (group.defaultMesh.instanceColor)
				group.defaultMesh.setColorAt(
					index,
					new THREE.Color().setRGB(
						lastColor[0],
						lastColor[1],
						lastColor[2],
					),
				);

			group.nodeToIndex.set(lastKey, index);
			group.indexToNode.set(index, lastNode);
			group.indexToKey.set(index, lastKey);
			this._writeInstanceSlot(
				group.defaultMesh,
				index,
				lastNode,
				lastKey,
			);
		}

		group.count--;
		group.defaultMesh.count = group.count;
		this._noteSlotChange(group);
		group.nodeToIndex.delete(nodeId);
		group.indexToNode.delete(lastIdx);
		group.indexToKey.delete(lastIdx);
		this._clearInstanceSlot(group.defaultMesh, lastIdx);

		// The last slot moved into the freed one; the count drops the last.
		if (index !== lastIdx) {
			uploadSlot(group.defaultMesh.instanceMatrix, index);
			if (group.defaultMesh.instanceColor)
				uploadSlot(group.defaultMesh.instanceColor, index);
		}
		// The bounds still hold the other instances.
		this._loosen(group);
	}

	private _addBackToDefault(
		group: InstanceGroup,
		nodeId: string,
		node: ITreeNode,
	): void {
		const matrix = this._getVisibleMatrix(group, nodeId);
		const color = group.nodeColors.get(nodeId)!;
		const newIdx = group.count;

		if (newIdx >= group.defaultMesh.instanceMatrix.count)
			this._growMeshBuffers(group.defaultMesh);

		const tempMatrix = new THREE.Matrix4();
		tempMatrix.fromArray(matrix);
		group.defaultMesh.setMatrixAt(newIdx, tempMatrix);

		if (group.defaultMesh.instanceColor)
			group.defaultMesh.setColorAt(
				newIdx,
				new THREE.Color().setRGB(color[0], color[1], color[2]),
			);

		group.nodeToIndex.set(nodeId, newIdx);
		group.indexToNode.set(newIdx, node);
		group.indexToKey.set(newIdx, nodeId);
		this._writeInstanceSlot(group.defaultMesh, newIdx, node, nodeId);
		group.count++;
		group.defaultMesh.count = group.count;
		this._noteSlotChange(group);

		uploadSlot(group.defaultMesh.instanceMatrix, newIdx);
		if (group.defaultMesh.instanceColor)
			uploadSlot(group.defaultMesh.instanceColor, newIdx);
		this._growBounds(
			group,
			group.defaultMesh,
			matrix,
			group.nodeVisible.get(nodeId) !== false
				? group.nodeBoxes.get(nodeId)
				: undefined,
		);
	}

	/**
	 * The world matrix, composed with the baked-transform offset when
	 * present. The world matrix of an occurrence with an offset is stored in
	 * `nodeWorlds`.
	 */
	private _composeInstanceMatrix(
		group: InstanceGroup,
		nodeId: string,
		world: ArrayLike<number>,
	): Float32Array {
		const offset = group.nodeOffsets.get(nodeId);
		if (offset) group.nodeWorlds.set(nodeId, new Float32Array(world));
		return composeInstanceMatrix(world, offset);
	}

	private _refreshNodeMatrix(
		group: InstanceGroup,
		node: ITreeNode,
		nodeId: string,
		world: ArrayLike<number> = this._worldMatrixOf(node),
	): void {
		const matrix = this._composeInstanceMatrix(group, nodeId, world);
		group.nodeMatrices.set(nodeId, matrix);
		const box = this._storeBox(group, nodeId, matrix);

		const idx = group.nodeToIndex.get(nodeId);
		if (idx !== undefined) {
			const visibleMatrix = this._getVisibleMatrix(group, nodeId);
			// A drag moves an instance in every frame: count it like a
			// highlight, so the group re-sorts only after many moves. A
			// pass that refreshes an unmoved instance does not count.
			if (!slotMatrixEquals(group.defaultMesh, idx, visibleMatrix))
				this._noteSlotChange(group);
			this._setSlotMatrix(group.defaultMesh, idx, visibleMatrix);
			uploadSlot(group.defaultMesh.instanceMatrix, idx);
			this._growBounds(
				group,
				group.defaultMesh,
				visibleMatrix,
				visibleMatrix === matrix ? box : undefined,
			);
		}

		const effectMesh = this._getEffectMesh(group, nodeId);
		if (effectMesh) {
			const tempMatrix = new THREE.Matrix4();
			tempMatrix.fromArray(this._getVisibleMatrix(group, nodeId));
			this._setMeshMatrix(effectMesh, nodeId, tempMatrix);
			this._boundsDirtyMeshes.add(effectMesh);
		}
	}

	private _removeKeyFromEffect(
		group: InstanceGroup,
		node: ITreeNode,
		nodeId: string,
		effectKey: string,
	): void {
		const nodeEffects = group.nodeEffects.get(nodeId);
		if (!nodeEffects?.has(effectKey)) return;

		nodeEffects.delete(effectKey);
		if (nodeEffects.size === 0) {
			const before = this._occurrenceMaterial(group, nodeId);
			group.nodeEffects.delete(nodeId);
			this._removeFromEffectMesh(group, nodeId);
			this._addBackToDefault(group, nodeId, node);
			this._renderingEngine.renderingManager.noteMaterialSwap(
				group.defaultMesh.castShadow,
				before,
				group.defaultMesh.material,
			);
		} else {
			this._moveToEffectMesh(group, node, nodeId, nodeEffects);
		}
	}

	private _moveToEffectMesh(
		group: InstanceGroup,
		node: ITreeNode,
		nodeId: string,
		effects: Set<string>,
	): void {
		const before = this._occurrenceMaterial(group, nodeId);
		if (group.nodeEffectMeshKeys.has(nodeId))
			this._removeFromEffectMesh(group, nodeId);
		else this._removeFromDefault(group, nodeId);

		const effectMesh = this._getOrCreateEffectMesh(
			group,
			effects,
			group.materialOverrides.get(nodeId),
		);
		const effectIdx = effectMesh.count;
		if (effectIdx >= effectMesh.instanceMatrix.count)
			this._growMeshBuffers(effectMesh);

		const matrix = new THREE.Matrix4().fromArray(
			this._getVisibleMatrix(group, nodeId),
		);
		effectMesh.setMatrixAt(effectIdx, matrix);
		const color = group.nodeColors.get(nodeId)!;
		// Mirror the default mesh: setColorAt creates the instanceColor
		// attribute on first use, so a fresh effect mesh keeps its colors.
		// Override batches skip this — instance colors would tint the
		// override (highlight) material.
		if (
			group.defaultMesh.instanceColor &&
			!effectMesh.userData.hasMaterialOverride
		)
			effectMesh.setColorAt(
				effectIdx,
				new THREE.Color().setRGB(color[0], color[1], color[2]),
			);

		effectMesh.count++;
		effectMesh.visible = true;
		this._writeInstanceSlot(effectMesh, effectIdx, node, nodeId);
		uploadSlot(effectMesh.instanceMatrix, effectIdx);
		if (effectMesh.instanceColor)
			uploadSlot(effectMesh.instanceColor, effectIdx);
		group.nodeEffectMeshKeys.set(nodeId, this._getEffectMeshKey(effects));
		// Only this mesh gained an instance: the rest of the group keeps
		// its bounds (the default mesh lost one, which only makes them larger).
		this._boundsDirtyMeshes.add(effectMesh);
		this._renderingEngine.renderingManager.noteMaterialSwap(
			group.defaultMesh.castShadow,
			before,
			effectMesh.material,
		);
	}

	/** SS-10566: the material the occurrence is drawn with now. */
	private _occurrenceMaterial(
		group: InstanceGroup,
		nodeId: string,
	): THREE.Material | THREE.Material[] {
		const meshKey = group.nodeEffectMeshKeys.get(nodeId);
		const mesh =
			(meshKey !== undefined
				? group.effectMeshes.get(meshKey)
				: undefined) ?? group.defaultMesh;
		return mesh.material;
	}

	private _removeFromEffectMesh(group: InstanceGroup, nodeId: string): void {
		const meshKey = group.nodeEffectMeshKeys.get(nodeId);
		if (!meshKey) return;
		const effectMesh = group.effectMeshes.get(meshKey);
		if (!effectMesh) return;

		const instanceNodes = effectMesh.userData.instanceNodes as (
			| ITreeNode
			| undefined
		)[];
		const instanceKeys = effectMesh.userData.instanceKeys as (
			| string
			| undefined
		)[];
		const effectIdx = instanceKeys.indexOf(nodeId);
		if (effectIdx === -1) return;
		const lastEffectIdx = effectMesh.count - 1;
		const swapped = effectIdx !== lastEffectIdx;
		if (swapped) {
			const lastNode = instanceNodes[lastEffectIdx]!;
			const lastKey = instanceKeys[lastEffectIdx]!;
			const matrix = new THREE.Matrix4().fromArray(
				this._getVisibleMatrix(group, lastKey),
			);
			effectMesh.setMatrixAt(effectIdx, matrix);
			const color = group.nodeColors.get(lastKey)!;
			if (effectMesh.instanceColor)
				effectMesh.setColorAt(
					effectIdx,
					new THREE.Color().setRGB(color[0], color[1], color[2]),
				);
			this._writeInstanceSlot(effectMesh, effectIdx, lastNode, lastKey);
		}

		effectMesh.count--;
		this._clearInstanceSlot(effectMesh, lastEffectIdx);
		// Only the slot that took the place of the removed one changed.
		if (swapped) {
			uploadSlot(effectMesh.instanceMatrix, effectIdx);
			if (effectMesh.instanceColor)
				uploadSlot(effectMesh.instanceColor, effectIdx);
		}
		group.nodeEffectMeshKeys.delete(nodeId);

		if (effectMesh.count === 0) {
			this._boundsDirtyMeshes.delete(effectMesh);
			if (effectMesh.userData.hasMaterialOverride) {
				// A highlight mesh stays, with its material and buffers: the
				// next highlight with the same effect writes one slot.
				effectMesh.visible = false;
			} else {
				this.instancedRoot.remove(effectMesh);
				effectMesh.dispose();
				this._disposeMaterial(effectMesh.material as THREE.Material);
				group.effectMeshes.delete(meshKey);
			}
		} else {
			// The bounds may stay larger than needed after a removal.
			this._loosen(group);
		}
	}

	private _getOrCreateEffectMesh(
		group: InstanceGroup,
		effects: Set<string>,
		overrideMaterial?: THREE.Material,
	): THREE.InstancedMesh {
		const meshKey = this._getEffectMeshKey(effects);
		let effectMesh = group.effectMeshes.get(meshKey);
		if (effectMesh) return effectMesh;

		if (overrideMaterial) this._trimKeptOverrideMeshes(group);
		effectMesh = new THREE.InstancedMesh(
			group.defaultMesh.geometry,
			// the group's own copy: it outlives the highlight
			(
				overrideMaterial ??
				(group.defaultMesh.material as THREE.Material)
			).clone(),
			8,
		);
		effectMesh.userData.hasMaterialOverride =
			overrideMaterial !== undefined;
		// tells the loader this is an effect material, not a default copy
		if (overrideMaterial)
			(effectMesh.material as THREE.Material).userData.highlightOverride =
				true;
		effectMesh.count = 0;
		effectMesh.frustumCulled = true;
		effectMesh.matrixAutoUpdate = false;
		effectMesh.castShadow = group.defaultMesh.castShadow;
		effectMesh.receiveShadow = group.defaultMesh.receiveShadow;
		effectMesh.renderOrder = group.defaultMesh.renderOrder;
		effectMesh.userData.instanceHash = group.instanceHash;
		effectMesh.userData.effectKeys = [...effects].sort();
		effectMesh.userData.instanceNodes = [] as (ITreeNode | undefined)[];
		effectMesh.userData.instanceKeys = [] as (string | undefined)[];
		group.effectMeshes.set(meshKey, effectMesh);
		this.instancedRoot.add(effectMesh);
		this._renderingEngine.renderingManager.requestCompile(effectMesh);
		this._renderingEngine.materialLoader.trackMaterial(
			`gpu-instance/${group.groupKey}/${meshKey}`,
			effectMesh.material as THREE.Material,
		);
		return effectMesh;
	}

	/**
	 * Highlight meshes stay when they empty. A group keeps at most
	 * `MAX_KEPT_OVERRIDE_MESHES` of them: the ones of effects that are gone
	 * (a changed effect material) are released.
	 */
	private _trimKeptOverrideMeshes(group: InstanceGroup): void {
		const empty: [string, THREE.InstancedMesh][] = [];
		group.effectMeshes.forEach((mesh, key) => {
			if (mesh.userData.hasMaterialOverride && mesh.count === 0)
				empty.push([key, mesh]);
		});
		// the oldest are first: a Map keeps its insertion order
		while (empty.length >= MAX_KEPT_OVERRIDE_MESHES) {
			const [key, mesh] = empty.shift()!;
			this.instancedRoot.remove(mesh);
			mesh.dispose();
			this._disposeMaterial(mesh.material as THREE.Material);
			group.effectMeshes.delete(key);
			this._boundsDirtyMeshes.delete(mesh);
		}
	}

	private _getEffectMesh(
		group: InstanceGroup,
		nodeId: string,
	): THREE.InstancedMesh | undefined {
		const meshKey = group.nodeEffectMeshKeys.get(nodeId);
		return meshKey ? group.effectMeshes.get(meshKey) : undefined;
	}

	private _getEffectMeshKey(effects: Set<string>): string {
		return [...effects].sort().join("|");
	}

	private _setMeshMatrix(
		mesh: THREE.InstancedMesh,
		nodeId: string,
		matrix: THREE.Matrix4,
	): void {
		const keys = mesh.userData.instanceKeys as (string | undefined)[];
		const index = keys.indexOf(nodeId);
		if (index === -1) return;
		mesh.setMatrixAt(index, matrix);
		uploadSlot(mesh.instanceMatrix, index);
	}

	/**
	 * Records a slot change that does not re-sort at once: a highlight
	 * moving an instance to or from an effect mesh, or a moved instance.
	 * The group is sorted again once more than DEPTH_ORDER_CHANGES of its
	 * slots changed since the last sort. A hover or drag changes one
	 * instance at a time: a sort and full upload of the group each time
	 * would cost what SS-10645 removed, for one slot out of order. Adds,
	 * removes, hides and shows mark the group stale directly.
	 */
	private _noteSlotChange(group: InstanceGroup): void {
		if (++group.depthOrderChanges > group.count * DEPTH_ORDER_CHANGES)
			group.depthOrderStale = true;
	}

	/**
	 * Reorders the slots of the group's default mesh nearest first: by the
	 * distance from `cameraPosition` to each instance's bounding-sphere
	 * centre, or along `forward` for an orthographic camera. The distance,
	 * not its square, so the buckets are as fine near as far. A counting sort
	 * into distance buckets keeps it linear in the instance count. The
	 * matrices, colours, slot arrays and group maps move together; the mesh
	 * bounds stay, a permutation does not change them.
	 */
	private _sortSlots(
		group: InstanceGroup,
		cameraPosition: THREE.Vector3,
		forward: THREE.Vector3 | undefined,
	): void {
		const mesh = group.defaultMesh;
		const n = group.count;
		const geometry = mesh.geometry;
		if (!geometry.boundingSphere) geometry.computeBoundingSphere();
		const c = geometry.boundingSphere!.center;
		const w = mesh.matrixWorld.elements;
		const matrices = mesh.instanceMatrix.array as Float32Array;
		if (depthKeys.length < n) {
			depthKeys = new Float32Array(n);
			depthOrder = new Uint32Array(n);
		}
		const px = cameraPosition.x,
			py = cameraPosition.y,
			pz = cameraPosition.z;
		let min = Infinity,
			max = -Infinity;
		for (let i = 0; i < n; i++) {
			const e = i * 16;
			// instance centre in mesh space, then in world space
			const lx =
				matrices[e] * c.x +
				matrices[e + 4] * c.y +
				matrices[e + 8] * c.z +
				matrices[e + 12];
			const ly =
				matrices[e + 1] * c.x +
				matrices[e + 5] * c.y +
				matrices[e + 9] * c.z +
				matrices[e + 13];
			const lz =
				matrices[e + 2] * c.x +
				matrices[e + 6] * c.y +
				matrices[e + 10] * c.z +
				matrices[e + 14];
			const dx = w[0] * lx + w[4] * ly + w[8] * lz + w[12] - px;
			const dy = w[1] * lx + w[5] * ly + w[9] * lz + w[13] - py;
			const dz = w[2] * lx + w[6] * ly + w[10] * lz + w[14] - pz;
			const key = forward
				? dx * forward.x + dy * forward.y + dz * forward.z
				: Math.sqrt(dx * dx + dy * dy + dz * dz);
			depthKeys[i] = key;
			// the range of the stored 32-bit keys, not of `key`: a rounded
			// nearest key below `min` would give bucket -1. A NaN or
			// infinite matrix or centre (a broken export) gives no range:
			// such an instance goes into the last bucket below
			const stored = depthKeys[i];
			if (Number.isFinite(stored)) {
				if (stored < min) min = stored;
				if (stored > max) max = stored;
			}
		}

		// counting sort, stable: equal buckets keep their slot order
		const last = DEPTH_ORDER_BUCKETS - 1;
		const scale = max > min ? last / (max - min) : 0;
		depthBuckets.fill(0);
		for (let i = 0; i < n; i++) {
			let b = Math.floor((depthKeys[i] - min) * scale);
			if (!(b >= 0) || b > last) b = last;
			depthKeys[i] = b;
			depthBuckets[b + 1]++;
		}
		for (let b = 0; b < DEPTH_ORDER_BUCKETS; b++)
			depthBuckets[b + 1] += depthBuckets[b];
		let unchanged = true;
		for (let i = 0; i < n; i++) {
			const position = depthBuckets[depthKeys[i]]++;
			depthOrder[position] = i;
			if (position !== i) unchanged = false;
		}
		this.depthOrderSorts++;
		if (unchanged) return;

		// depthOrder[slot] = old slot of the instance that goes there
		if (depthMatrices.length < n * 16)
			depthMatrices = new Float32Array(n * 16);
		depthMatrices.set(matrices.subarray(0, n * 16));
		for (let slot = 0; slot < n; slot++) {
			const from = depthOrder[slot] * 16;
			matrices.set(depthMatrices.subarray(from, from + 16), slot * 16);
		}
		uploadSlots(mesh.instanceMatrix, n);

		const colorAttribute = mesh.instanceColor;
		if (colorAttribute) {
			const colors = colorAttribute.array as Float32Array;
			if (depthColors.length < n * 3)
				depthColors = new Float32Array(n * 3);
			depthColors.set(colors.subarray(0, n * 3));
			for (let slot = 0; slot < n; slot++) {
				const from = depthOrder[slot] * 3;
				colors[slot * 3] = depthColors[from];
				colors[slot * 3 + 1] = depthColors[from + 1];
				colors[slot * 3 + 2] = depthColors[from + 2];
			}
			uploadSlots(colorAttribute, n);
		}

		const nodes = mesh.userData.instanceNodes as (ITreeNode | undefined)[];
		const keys = mesh.userData.instanceKeys as (string | undefined)[];
		const oldNodes = nodes.slice(0, n);
		const oldKeys = keys.slice(0, n);
		for (let slot = 0; slot < n; slot++) {
			const from = depthOrder[slot];
			const node = oldNodes[from]!;
			const key = oldKeys[from]!;
			nodes[slot] = node;
			keys[slot] = key;
			group.nodeToIndex.set(key, slot);
			group.indexToNode.set(slot, node);
			group.indexToKey.set(slot, key);
		}
	}

	private _growMeshBuffers(mesh: THREE.InstancedMesh): void {
		const currentCapacity = mesh.instanceMatrix.count;
		const newCapacity = Math.max(currentCapacity * 2, 8);

		const oldMatrix = mesh.instanceMatrix;
		const newMatrixArray = new Float32Array(newCapacity * 16);
		newMatrixArray.set(oldMatrix.array as Float32Array);
		mesh.instanceMatrix = new THREE.InstancedBufferAttribute(
			newMatrixArray,
			16,
		);
		oldMatrix.dispose();

		if (mesh.instanceColor) {
			const oldColor = mesh.instanceColor;
			const newColorArray = new Float32Array(newCapacity * 3);
			newColorArray.set(oldColor.array as Float32Array);
			mesh.instanceColor = new THREE.InstancedBufferAttribute(
				newColorArray,
				3,
			);
			oldColor.dispose();
		}

		// Grow the instanceNodes array too
		if (!mesh.userData.instanceNodes) mesh.userData.instanceNodes = [];
	}

	private _getVisibleMatrix(
		group: InstanceGroup,
		nodeId: string,
	): Float32Array {
		if (group.nodeVisible.get(nodeId) !== false)
			return group.nodeMatrices.get(nodeId)!;

		const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
		return new Float32Array(hidden.elements);
	}

	private _updateMeshBounds(mesh: THREE.InstancedMesh): void {
		if (mesh.count === 0) return;
		if (!mesh.geometry.boundingSphere)
			mesh.geometry.computeBoundingSphere();
		mesh.computeBoundingSphere();
		mesh.computeBoundingBox();
	}

	private _disposeGroup(group: InstanceGroup): void {
		this._boundsDirtyGroups.delete(group);
		this._looseGroups.delete(group);
		this.instancedRoot.remove(group.defaultMesh);
		group.defaultMesh.dispose();
		this._disposeMaterial(group.defaultMesh.material as THREE.Material);
		group.effectMeshes.forEach((mesh) => {
			this._boundsDirtyMeshes.delete(mesh);
			this.instancedRoot.remove(mesh);
			mesh.dispose();
			this._disposeMaterial(mesh.material as THREE.Material);
		});
		this._renderingEngine.geometryLoader.removeFromPrimitiveCache(
			group.primitiveCacheKey,
		);
	}

	/** Swap the shared material of a group and of its non-override effect meshes. */
	private _setGroupMaterial(
		group: InstanceGroup,
		groupMaterial: THREE.Material,
		track = true,
	): void {
		this._renderingEngine.renderingManager.noteMaterialSwap(
			group.defaultMesh.castShadow,
			group.defaultMesh.material,
			groupMaterial,
		);
		group.sharedMaterialSourceUuid = groupMaterial.userData
			.sourceMaterialUuid as string | undefined;
		this._disposeMaterial(group.defaultMesh.material as THREE.Material);
		group.defaultMesh.material = groupMaterial;
		if (track)
			this._trackMaterial(
				groupMaterial,
				`gpu-instance/${group.groupKey}`,
			);
		group.defaultMesh.material.needsUpdate = true;
		this._renderingEngine.renderingManager.requestCompile(
			group.defaultMesh,
		);
		group.effectMeshes.forEach((mesh) => {
			if (mesh.userData.hasMaterialOverride) return;
			this._disposeMaterial(mesh.material as THREE.Material);
			mesh.material = groupMaterial.clone();
			this._trackMaterial(
				mesh.material as THREE.Material,
				`gpu-instance/${group.groupKey}/${[
					...mesh.userData.effectKeys,
				].join("|")}`,
			);
			(mesh.material as THREE.Material).needsUpdate = true;
			this._renderingEngine.renderingManager.requestCompile(mesh);
		});
	}

	private _trackMaterial(material: THREE.Material, cacheKey: string): void {
		this._renderingEngine.materialLoader.trackMaterial(cacheKey, material);
	}

	private _disposeMaterial(material: THREE.Material): void {
		const cacheKey = material.userData.cacheKey as string | undefined;
		if (cacheKey)
			this._renderingEngine.materialLoader.removeFromMaterialCache(
				cacheKey,
			);
		else material.dispose();
	}

	// #endregion Private Methods (22)
}
