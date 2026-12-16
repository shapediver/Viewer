import {type GeometryData} from "@shapediver/viewer.shared.node-tree";
import {
	type IIntersectionDefinition,
	type IIntersectionFilter,
	type IRay,
} from "@shapediver/viewer.shared.types";
import * as THREE from "three";
import {SelectionBox} from "../implementation/SelectionBox";

export interface IIntersectionEngine {
	// #region Public Methods (1)

	intersect(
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
			 * geometry data is found. Meshes are always raycast. Both
			 * `IntersectionEngine` and `IntersectionManager` honour it,
			 * except with a selection box.
			 */
			skipInvisibleLinesAndPointsBelow?: number;
			/**
			 * Filled with the geometry data of the lines and points the
			 * skip rule judged by their material, and whether each was
			 * invisible.
			 */
			lineStates?: Map<GeometryData, boolean>;
		},
	): IIntersectionDefinition[];

	// #endregion Public Methods (1)
}
