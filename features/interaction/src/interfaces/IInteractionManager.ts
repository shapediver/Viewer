import {type IViewportApi} from "@shapediver/viewer";
import {type ITreeNode} from "@shapediver/viewer.shared.node-tree";
import {
	type IIntersectionDefinition,
	type IIntersectionFilter,
	type IMaterialAbstractData,
	type IRay,
} from "@shapediver/viewer.shared.types";
import {INTERACTION_STATE} from "./IInteractionEngine";
import {
	type IInteractionEffect,
	type IInteractionEffectUtils,
} from "./utils/IInteractionEffectUtils";

// #region Type aliases (1)

export type IInteractionFilterOptions = {
	(interactionState: INTERACTION_STATE): IIntersectionFilter;
};

// #endregion Type aliases (1)

// #region Interfaces (1)

export interface IInteractionManager {
	// #region Properties (5)

	/**
	 * Indicates whether box selection is active for this interaction manager.
	 * If box selection is active, the intersection engine will consider box selection during intersection tests.
	 * This is mainly in use for the multi-selection interaction manager.
	 */
	readonly boxSelectionActive?: boolean;
	/**
	 * When true, intersections are filtered against all scene geometry so that
	 * objects occluded by non-interactive solid geometry cannot be interacted with.
	 * Only meshes occlude; lines and points never block. Default: false.
	 */
	occludeBySceneGeometry: boolean;
	/**
	 * The effect that is applied to the node once the effect (selection, hovering or dragging) is active.
	 * If no interaction effect is applied, the effect will not be changed.
	 */
	interactionEffect?: IInteractionEffect;
	/**
	 * The effect material that is applied to the node once the effect (selection, hovering or dragging) is active.
	 * If no effect material is applied, the effect will not be changed.
	 * (Note that this is only for backwards compatibility, use interactionEffect instead)
	 */
	effectMaterial?: IMaterialAbstractData;
	/**
	 * A filter that is applied during the intersection process.
	 * While intersecting, only nodes where this filter applies will be evaluated.
	 * The filters can be set per {@link INTERACTION_STATE}.
	 */
	filter: IInteractionFilterOptions;
	/**
	 * The unique id of the interaction manager.
	 */
	id: string;
	/**
	 * Effect utils that are automatically assigned by the {@link AbstractInteractionManager}.
	 */
	interactionEffectUtils: IInteractionEffectUtils;
	/**
	 * The reference to the viewer.
	 */
	viewport?: IViewportApi;

	// #endregion Properties (5)

	// #region Public Methods (5)

	/**
	 * Called internally when adding the interaction manager to an interaction engine. Here the viewport is set.
	 *
	 * @param viewport
	 */
	add(viewport: IViewportApi): void;
	/**
	 * For onDown events (pointerdown) this method is called.
	 * The pointer event is already translated into a ray.
	 * An array of intersections is provided that is the result of an intersection with the ray and the scene with the applied filters.
	 * (Note that filters of other InteractionManagers may also apply, therefore you need to sanitize the intersections in that case)
	 *
	 * @param event
	 * @param ray
	 * @param intersection
	 */
	onDown(
		event: PointerEvent,
		ray: IRay,
		intersection: IIntersectionDefinition[],
	): void;
	/**
	 * For onEnd events (pointerup, pointerout) this method is called.
	 * The pointer event is already translated into a ray.
	 * An array of intersections is provided that is the result of an intersection with the ray and the scene with the applied filters.
	 * (Note that filters of other InteractionManagers may also apply, therefore you need to sanitize the intersections in that case)
	 *
	 * @param event
	 * @param ray
	 * @param intersection
	 * @param endState
	 */
	onEnd(
		event: PointerEvent,
		ray: IRay,
		intersection: IIntersectionDefinition[],
		endState: INTERACTION_STATE,
	): void;
	/**
	 * For onMove events (pointermove) this method is called.
	 * The pointer event is already translated into a ray.
	 * An array of intersections is provided that is the result of an intersection with the ray and the scene with the applied filters.
	 * (Note that filters of other InteractionManagers may also apply, therefore you need to sanitize the intersections in that case)
	 * While a pressed pointer is dragged past the drag threshold (camera orbit or pan, a node drag; not during box selection) and the user can move the camera (camera enabled, with rotation, pan or zoom on), the scene is not intersected and `intersection` is empty. With a fixed camera, hover follows the pointer during a press as before.
	 * When that gesture ends with a pointerup on the canvas that no other tool claims, one more onMove with the intersections at the release point follows its onEnd; its event is that pointerup.
	 *
	 * @param event
	 * @param ray
	 * @param intersection
	 */
	onMove(
		event: PointerEvent,
		ray: IRay,
		intersection: IIntersectionDefinition[],
	): void;

	/**
	 * For onKeyDown events this method is called.
	 * @param event
	 */
	onKeyDown(event: KeyboardEvent, pointerInCanvas: boolean): void;
	/**
	 * For onKeyUp events this method is called.
	 * @param event
	 */
	onKeyUp(event: KeyboardEvent, pointerInCanvas: boolean): void;

	/**
	 * Called internally to remove the viewport from the manager and to clean up.
	 */
	remove(): void;

	/**
	 * Optional: called when the interaction engine is paused (see
	 * `IInteractionEngine.pause`), and when the pointer of a gesture
	 * interrupted by a pause leaves the canvas (also after the pause ended,
	 * instead of the end of that gesture). Cancel an interaction in progress,
	 * e.g. a drag returns its nodes to their placement before the drag and a
	 * hovered node is unhovered. Results of finished interactions (e.g.
	 * selected nodes) are kept.
	 */
	cancelInteraction?(): void;

	/**
	 * Optional: called when another tool won a press (e.g. the plane of a
	 * rectangle transform) on this manager's nodes or on an object of another
	 * engine, once the pointer is released, whether or not it moved. A
	 * selecting manager selects the node under the press. It keeps a pressed
	 * selected node and a selected node the winning tool acts on, and may
	 * deselect when the press hit none of its nodes (e.g. with
	 * deselectOnEmpty). The intersections are the ones at the press; the node
	 * may have moved since.
	 *
	 * @param event The pointerdown event of the press.
	 * @param ray The ray of the press.
	 * @param intersection The intersections of the pressed object (the closest
	 * one, without the nodes of the tool which won the press).
	 * @param pressed All intersections at the press, including nodes behind
	 * the pressed object and the nodes of the tool which won the press.
	 * @param claimerNodes The nodes the tool which won the press acts on (e.g.
	 * the objects a rectangle transform moves).
	 */
	onClaimedPress?(
		event: PointerEvent,
		ray: IRay,
		intersection: IIntersectionDefinition[],
		pressed: IIntersectionDefinition[],
		claimerNodes: ITreeNode[],
	): void;

	// #endregion Public Methods (6)
}

// #endregion Interfaces (1)
