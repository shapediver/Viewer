import {
	type IOutlineEffectDefinition,
	type IPulseEffectDefinition,
	type IViewportApi,
} from "@shapediver/viewer";
import {type ITreeNode} from "@shapediver/viewer.shared.node-tree";
import {
	type IMapData,
	type IMaterialAbstractData,
	type IMaterialAbstractDataPropertiesDefinition,
} from "@shapediver/viewer.shared.types";

/**
 * An effect that applies only the given properties on top of each object's own material.
 */
export interface IMaterialMergeEffect {
	type: "materialMerge";
	/**
	 * The definition as written. Its keys are applied, except `type` and `merge`; map keys take the loaded map from `maps`.
	 * Null values are skipped, a map key without a loaded map keeps the object's map,
	 * and keys the object's material type does not have are ignored with a warning.
	 */
	definition: IMaterialAbstractDataPropertiesDefinition;
	/** Maps from the definition, already loaded, keyed by property name (map, alphaMap, ...). */
	maps: {[key: string]: IMapData};
}

export type IInteractionEffect =
	| IMaterialAbstractData
	| IMaterialMergeEffect
	| IOutlineEffectDefinition
	| IPulseEffectDefinition;

export const isMaterialMergeEffect = (
	effect: IInteractionEffect,
): effect is IMaterialMergeEffect =>
	(effect as IMaterialMergeEffect).type === "materialMerge";

export const isMaterialData = (
	effect: IInteractionEffect,
): effect is IMaterialAbstractData => {
	return (effect as IMaterialAbstractData).materialOutput !== undefined;
};

export const isPulseEffect = (
	effect: IInteractionEffect,
): effect is IPulseEffectDefinition => effect.type === "pulse";
export interface IInteractionEffectUtils {
	// #region Public Methods (2)

	viewport?: IViewportApi;

	/**
	 * Apply an effect material to all geometry in the current node.
	 * A material replaces the geometry's material.
	 * An `IMaterialMergeEffect` is merged onto each geometry's own material (the viewport's default material if it has none).
	 * The returned token can be used to remove the effect.
	 *
	 * @param node
	 * @param effect
	 * @returns
	 */
	applyInteractionEffect(node: ITreeNode, effect: IInteractionEffect): string;
	/**
	 * Remove an effect material with the token provided when adding it.
	 *
	 * @param node
	 * @param token
	 */
	removeInteractionEffect(node: ITreeNode, token: string): void;

	// #endregion Public Methods (2)
}
