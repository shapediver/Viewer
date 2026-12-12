import {
	type IMaterialAbstractData,
	type ISDTFOverview,
} from "@shapediver/viewer.shared.types";
import {type IAttribute} from "./IAttribute";
import {type ILayer} from "./ILayer";

export interface IAttributeVisualizationEngine {
	// #region Properties (3)

	readonly defaultMaterial: IMaterialAbstractData;
	readonly layers: {[key: string]: ILayer};
	readonly overview: ISDTFOverview;

	// #endregion Properties (3)

	// #region Public Methods (5)

	/**
	 * Add a listener that will be called whenever there was an update to the attributes.
	 * Use this listener to update your menu.
	 * @param cb
	 */
	addListener(cb: () => void): string;

	/**
	 * Remove a listener.
	 * @param token
	 */
	removeListener(token: string): boolean;

	/**
	 * Update the attributes that are used to visualize the geometry.
	 * If an object is present in multiple of the attributes, only the first one will be used.
	 * A call with the same attributes (same JSON) as the last visualization does nothing. After changing the layers
	 * or the default material in place, call `updateLayers` or `updateDefaultMaterial`; after changing item data,
	 * call `viewport.updateAttributeVisualization(nodes)`.
	 * @param attributes
	 */
	updateAttributes(attributes: IAttribute[]): void;

	/**
	 * Update the material of parts that do not show a visualized attribute ("ghosts").
	 * When a ghost is see-through (the opacity of this material times its layer's opacity is between
	 * 0 and 1), and neither `depthWrite` nor `transparent: false` is set here, it is drawn without
	 * depth write, so ghosts are batched.
	 * Set `depthWrite: true` to keep ghosts writing depth (each drawn on its own).
	 * @param material
	 */
	updateDefaultMaterial(material: IMaterialAbstractData): void;

	/**
	 * Update the layers, the opacity is multiplied with the attribute visualization opacity.
	 * @param layers
	 */
	updateLayers(layers: {[key: string]: ILayer}): void;

	// #endregion Public Methods (5)
}
