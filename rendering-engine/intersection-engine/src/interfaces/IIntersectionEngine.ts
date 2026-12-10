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
			 * value are not raycast. Meshes are always raycast. Only
			 * `IntersectionEngine` honours this option; `IntersectionManager`
			 * ignores it.
			 */
			skipInvisibleLinesAndPointsBelow?: number;
		},
	): IIntersectionDefinition[];

	// #endregion Public Methods (1)
}
