import {Box, type IBox} from "@shapediver/viewer.shared.math";
import {
	GeometryData,
	type ITreeNode,
	type ITreeNodeData,
} from "@shapediver/viewer.shared.node-tree";
import {mat4, vec3} from "gl-matrix";
import * as THREE from "three";
import {SDObject, SD_DATA_TYPE} from "../../objects/SDObject";
import {RenderingEngine} from "../../RenderingEngine";
import {ThreejsData} from "../../types/ThreejsData";
import type {InstanceGroupManager} from "../InstanceGroupManager";

export const removeData = (
	renderingEngine: RenderingEngine,
	dataObject: THREE.Object3D,
) => {
	if (dataObject.userData.removed === true) return;
	dataObject.userData.removed = true;

	switch (true) {
		case dataObject.userData.SDtype === SD_DATA_TYPE.GEOMETRY:
			renderingEngine.geometryLoader.unregisterGeometryObject(dataObject);
			// Instanced-geometry placeholder: delegate removal to InstanceGroupManager
			if (dataObject.userData.isInstanced) {
				const instanceGeometry = dataObject.userData
					.instanceGeometry as GeometryData | undefined;
				const instanceNode = dataObject.userData.instanceNode as
					| ITreeNode
					| undefined;
				if (instanceNode)
					renderingEngine.instanceGroupManager.removeNode(
						instanceNode,
						dataObject.userData.instanceNodeKey as
							| string
							| undefined,
					);
				if (
					instanceGeometry &&
					!renderingEngine.instanceGroupManager.hasGeometry(
						instanceGeometry.id,
					)
				)
					renderingEngine.pulseEffectManager.removeGeometry(
						instanceGeometry,
					);
				break;
			}
			dataObject.traverse((o) => {
				if (dataObject.id !== o.id && o.userData.removed === true)
					return;
				o.userData.removed = true;

				if (
					o instanceof THREE.Mesh ||
					o instanceof THREE.Line ||
					o instanceof THREE.Points ||
					o instanceof THREE.LineSegments ||
					o instanceof THREE.LineLoop
				) {
					renderingEngine.scene.remove(o);
					renderingEngine.pulseEffectManager.remove(o);
					// A batch member keeps its instance until the next
					// rebuild, when a new mesh may take it over.
					renderingEngine.materialBatchManager.releaseMesh(o);

					// a back and front pair is released with its source
					renderingEngine.geometryLoader.releaseSideSplit(o);
					const material =
						renderingEngine.materialLoader.sourceMaterialOf(
							o.material,
						) as typeof o.material;

					renderingEngine.geometryLoader.removeFromGeometryCache(
						o.userData.cacheKey,
					);
					removeSourceMaterial(renderingEngine, material, o);
				}
			});
			// maps left unused by a material change are freed with a removal
			renderingEngine.geometryLoader.sweepPendingGemNormalMaps();
			break;
		case dataObject.userData.SDtype === SD_DATA_TYPE.THREEJS:
			break;
		case dataObject.userData.SDtype === SD_DATA_TYPE.MATERIAL:
			break;
		case dataObject.userData.SDtype === SD_DATA_TYPE.LIGHT:
			dataObject.traverse((o) => {
				if (o instanceof THREE.Light) o.dispose();
			});
			break;
		case dataObject.userData.SDtype === SD_DATA_TYPE.HTML_ELEMENT_ANCHOR:
			renderingEngine.htmlElementAnchorLoader.removeData(
				dataObject.userData.SDid,
				dataObject.userData.SDversion,
			);
			break;
		case dataObject.userData.SDtype === SD_DATA_TYPE.ANIMATION:
			break;
		default:
			// if there is no valid conversion here, call the convertData of the implementation
			break;
	}
};

/**
 * Drops a source material from the material cache (it is disposed) and lets
 * go of its textures: a texture of the texture cache loses one use, any other
 * texture is disposed. `mesh` is the object that held the material, it lets
 * go of its gem normal map.
 */
export const removeSourceMaterial = (
	renderingEngine: RenderingEngine,
	material: THREE.Material,
	mesh?: THREE.Object3D,
) => {
	renderingEngine.materialLoader.removeFromMaterialCache(
		material.userData.cacheKey,
	);

	const texturesToRemove: THREE.Texture[] = [];
	const fields = material as unknown as Record<string, unknown>;
	for (const t in fields) {
		const value = fields[t];
		if (value instanceof THREE.Texture) {
			value.name = t;
			if (t !== "envMap") {
				if (!texturesToRemove.includes(value))
					texturesToRemove.push(value);
			}
		}
	}

	// a gem normal map is shared by the meshes of one shape
	if (mesh) renderingEngine.geometryLoader.releaseGemNormalMap(mesh);

	for (const texture of texturesToRemove) {
		// the loader disposes a gem normal map with its last user
		if (
			texture.name === "sphericalNormalMap" ||
			renderingEngine.geometryLoader.isGemNormalMap(texture)
		)
			continue;
		if (
			texture.userData.cacheKey &&
			renderingEngine.materialLoader.threeJsTextureCache[
				texture.userData.cacheKey
			]
		) {
			renderingEngine.materialLoader.threeJsTextureCache[
				texture.userData.cacheKey
			].usage--;
			renderingEngine.materialLoader.markTextureDirty(
				texture.userData.cacheKey,
			);
		} else {
			texture.dispose();
		}
	}
};

export const updateMorphWeights = (node: ITreeNode, obj: SDObject) => {
	if (!node || !obj) return;

	for (let i = 0, len = node.data.length; i < len; i++) {
		if (node.data[i] instanceof GeometryData) {
			const data: GeometryData = <GeometryData>node.data[i];
			const dataChild = <SDObject>(
				obj.children.find(
					(oc) =>
						(<SDObject>oc).SDid === data.id &&
						(<SDObject>oc).SDversion === data.version,
				)
			);
			if (dataChild)
				dataChild.traverse((o) => {
					if (
						o instanceof THREE.Points ||
						o instanceof THREE.LineSegments ||
						o instanceof THREE.LineLoop ||
						o instanceof THREE.Line ||
						o instanceof THREE.Mesh
					)
						o.morphTargetInfluences = data.morphWeights;
				});
		}
	}

	for (let i = 0, len = node.children.length; i < len; i++) {
		const nodeChild = node.children[i];
		if (!nodeChild) continue;
		const objChild = <SDObject>(
			obj.children.find((oc) => (<SDObject>oc).SDid === nodeChild.id)
		);
		if (objChild) updateMorphWeights(nodeChild, objChild);
	}
};

export const assignBoundingBox = (
	node: ITreeNode,
	data: ITreeNodeData,
	renderingEngineId: string,
	convertedObjectData: THREE.Object3D,
	worldMatrix: mat4,
	instanceGroupManager?: InstanceGroupManager,
) => {
	// assign the bb
	if (data instanceof GeometryData) {
		const geometry = data as GeometryData;

		let bb: IBox | undefined;
		const localBox = geometry.boundingBox;
		// An instanced occurrence reuses the box made with its slot.
		if (
			instanceGroupManager &&
			convertedObjectData.userData.isInstanced &&
			!localBox.isEmpty()
		) {
			const instanceKey = convertedObjectData.userData.instanceNodeKey as
				| string
				| undefined;
			const box = instanceKey
				? instanceGroupManager.getOccurrenceBox(
						node,
						instanceKey,
						worldMatrix,
						localBox,
					)
				: undefined;
			if (box)
				bb = new Box(
					vec3.fromValues(box.min.x, box.min.y, box.min.z),
					vec3.fromValues(box.max.x, box.max.y, box.max.z),
				);
		}

		if (!bb) {
			// Baked-transform occurrences share the source geometry and
			// position it via an offset: their bounds use worldMatrix * offset.
			let boundsMatrix: mat4 = worldMatrix;
			if (geometry.instanceOffsetMatrix)
				boundsMatrix = mat4.multiply(
					mat4.create(),
					worldMatrix,
					geometry.instanceOffsetMatrix as unknown as mat4,
				);
			if (!geometry.boundingBox.isEmpty()) {
				bb = geometry.boundingBox.clone().applyMatrix(boundsMatrix);
			} else {
				const clone = convertedObjectData.clone();
				clone.matrix.identity();
				clone.matrixWorld.identity();
				clone.position.set(0, 0, 0);
				clone.scale.set(1, 1, 1);
				clone.quaternion.set(0, 0, 0, 1);
				clone.applyMatrix4(new THREE.Matrix4().fromArray(boundsMatrix));
				const threeBox = new THREE.Box3().setFromObject(clone, true);
				bb = new Box(
					vec3.fromValues(
						threeBox.min.x,
						threeBox.min.y,
						threeBox.min.z,
					),
					vec3.fromValues(
						threeBox.max.x,
						threeBox.max.y,
						threeBox.max.z,
					),
				);
			}
		}

		// adjust the general BB
		node.boundingBox.union(bb);

		// create the specific BB if it doesn't exist yet
		if (!node.boundingBoxViewport[renderingEngineId])
			node.boundingBoxViewport[renderingEngineId] = new Box();

		// adjust the specific BB
		node.boundingBoxViewport[renderingEngineId].union(bb);
	} else if (data instanceof ThreejsData) {
		const threejsData = <ThreejsData>data;
		const bbThree = new THREE.Box3().setFromObject(threejsData.obj);

		// adjust the general BB
		node.boundingBox.union(
			new Box(
				vec3.fromValues(...bbThree.min.toArray()),
				vec3.fromValues(...bbThree.max.toArray()),
			),
		);

		// create the specific BB if it doesn't exist yet
		if (!node.boundingBoxViewport[renderingEngineId])
			node.boundingBoxViewport[renderingEngineId] = new Box();

		// adjust the specific BB
		node.boundingBoxViewport[renderingEngineId].union(
			new Box(
				vec3.fromValues(...bbThree.min.toArray()),
				vec3.fromValues(...bbThree.max.toArray()),
			),
		);
	}
};
