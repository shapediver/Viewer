import {type IViewportApi} from "@shapediver/viewer";
import {
	GeometryData,
	type ITreeNode,
	Tree,
} from "@shapediver/viewer.shared.node-tree";
import {UuidGenerator} from "@shapediver/viewer.shared.services";
import {type IMaterialAbstractData} from "@shapediver/viewer.shared.types";

import {
	type IInteractionEffect,
	type IInteractionEffectUtils,
	isMaterialData,
	isMaterialMergeEffect,
	isPulseEffect,
} from "../../interfaces/utils/IInteractionEffectUtils";
import {mergeMaterialData} from "./mergeMaterialData";

export class InteractionEffectUtils implements IInteractionEffectUtils {
	readonly #uuidGenerator: UuidGenerator = UuidGenerator.instance;

	/** The occurrences (node and its geometry data) an effect token was applied to. */
	readonly #materialEffectGeometries = new Map<
		string,
		{node: ITreeNode; geometry: GeometryData}[]
	>();
	#viewport?: IViewportApi;

	public get viewport(): IViewportApi | undefined {
		return this.#viewport;
	}

	public set viewport(value: IViewportApi | undefined) {
		this.#viewport = value;
	}

	/**
	 * Apply the effect material to the node and all descendants.
	 *
	 * @param node
	 * @param material
	 * @returns
	 */
	public applyInteractionEffect(
		node: ITreeNode,
		effect: IInteractionEffect,
	): string {
		const token = this.#uuidGenerator.create();
		if (!effect) return token;

		if (isMaterialData(effect) || isMaterialMergeEffect(effect)) {
			// The effect belongs to the occurrence of a geometry under its
			// node: a mesh that several nodes share is highlighted under the
			// given node only.
			const affectedGeometries: {
				node: ITreeNode;
				geometry: GeometryData;
			}[] = [];
			const mergeEffect = isMaterialMergeEffect(effect)
				? effect
				: undefined;
			const replaceMaterial = isMaterialData(effect) ? effect : undefined;
			// an object without a material is drawn with the default material of the viewport
			const baseMaterial = (
				material: IMaterialAbstractData | null,
			): IMaterialAbstractData | null =>
				material ?? this.#viewport?.defaultMaterial ?? null;
			const applyEffect = (node: ITreeNode) => {
				const seen = new Set<GeometryData>();
				for (let i = 0; i < node.data.length; i++) {
					if (node.data[i] instanceof GeometryData) {
						const geometryData = <GeometryData>node.data[i];
						if (seen.has(geometryData)) continue;
						seen.add(geometryData);
						affectedGeometries.push({node, geometry: geometryData});
						geometryData.effectMaterials.push({
							material: mergeEffect
								? mergeMaterialData(
										baseMaterial(geometryData.material),
										mergeEffect,
									)
								: replaceMaterial!,
							token,
							nodeId: node.id,
							node,
							remerge: mergeEffect
								? (original) =>
										mergeMaterialData(
											baseMaterial(original),
											mergeEffect,
										)
								: undefined,
						});
						this.#viewport?.updateGeometryData(geometryData, node);
					}
				}

				for (let i = 0; i < node.children.length; i++) {
					applyEffect(node.children[i]);
				}
			};
			applyEffect(node);
			this.#materialEffectGeometries.set(token, affectedGeometries);
		} else if (isPulseEffect(effect)) {
			const affectedGeometries: {
				node: ITreeNode;
				geometry: GeometryData;
			}[] = [];
			const pulsed = new Set<GeometryData>();
			const applyEffect = (node: ITreeNode) => {
				for (const data of node.data) {
					if (!(data instanceof GeometryData) || pulsed.has(data))
						continue;
					pulsed.add(data);
					affectedGeometries.push({node, geometry: data});
					data.effectPulses.push({effect, token});
					this.#viewport?.updateGeometryData(data, node);
				}
				for (const child of node.children) applyEffect(child);
			};
			applyEffect(node);
			this.#materialEffectGeometries.set(token, affectedGeometries);
		} else {
			if (!this.#viewport) return token;
			const stringified = JSON.stringify(effect);
			const postProcessingEffect =
				this.#viewport.postProcessing.outlineEffects[stringified];
			if (!postProcessingEffect)
				this.#viewport.postProcessing.addEffect(effect, stringified);

			this.#viewport.postProcessing.outlineEffects[
				stringified
			].addSelection(node);

			return stringified;
		}

		return token;
	}

	/**
	 * Remove the effect material with the specified token from the node and all descendants.
	 *
	 * @param node
	 * @param token
	 */
	public removeInteractionEffect(node: ITreeNode, token: string) {
		const geometries =
			this.#materialEffectGeometries.get(token) ??
			this.gatherGeometries(Tree.instance.root);
		geometries.forEach(({node: effectNode, geometry: geometryData}) => {
			let removed = false;
			for (
				let index = geometryData.effectMaterials.length - 1;
				index >= 0;
				index--
			) {
				const entry = geometryData.effectMaterials[index];
				if (entry.token !== token) continue;
				// A geometry shared by several nodes holds one entry per
				// node: leave the ones of the other nodes for their own turn.
				if (
					entry.nodeId !== undefined &&
					entry.nodeId !== effectNode.id
				)
					continue;
				geometryData.effectMaterials.splice(index, 1);
				removed = true;
			}
			for (
				let index = geometryData.effectPulses.length - 1;
				index >= 0;
				index--
			) {
				if (geometryData.effectPulses[index].token !== token) continue;
				geometryData.effectPulses.splice(index, 1);
				removed = true;
			}
			if (removed)
				this.#viewport?.updateGeometryData(geometryData, effectNode);
		});
		this.#materialEffectGeometries.delete(token);

		if (!this.#viewport) return;
		const postProcessingEffect =
			this.#viewport.postProcessing.outlineEffects[token];

		if (postProcessingEffect) {
			postProcessingEffect.removeSelection(node);
			if (postProcessingEffect.selectedNodes().length === 0) {
				this.#viewport.postProcessing.removeEffect(token);
			}
		}
	}

	private gatherGeometries(
		root: ITreeNode,
	): {node: ITreeNode; geometry: GeometryData}[] {
		const geometries: {node: ITreeNode; geometry: GeometryData}[] = [];
		root.traverse((node) => {
			for (const data of node.data)
				if (data instanceof GeometryData)
					geometries.push({node, geometry: data});
		});
		return geometries;
	}
}
