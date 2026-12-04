import {SCENE_NODE_CHANGE_KINDS} from "@shapediver/viewer.shared.node-tree";
import {
	type SceneChangeChannel,
	type SceneDynamicReason,
} from "@shapediver/viewer.shared.types";

/**
 * The channels of `ISceneState.revisions` in a fixed order. The node change
 * kinds come first, so a kind's index is also its channel's index.
 */
export const SCENE_CHANGE_CHANNELS: readonly SceneChangeChannel[] =
	Object.freeze([
		...SCENE_NODE_CHANGE_KINDS,
		"unknown",
		"environment",
		"shadows",
		"postProcessing",
		"colorManagement",
		"materialSettings",
		"environmentGeometry",
		"rendererType",
		"size",
	]);

/** The index of each channel in {@link SCENE_CHANGE_CHANNELS}. */
export const SCENE_CHANGE_CHANNEL_INDEX = Object.freeze(
	Object.fromEntries(SCENE_CHANGE_CHANNELS.map((c, i) => [c, i])),
) as Readonly<Record<SceneChangeChannel, number>>;

/**
 * SS-10566: whether a change of the channel can move a shadow, so that the
 * shadow map has to be drawn again. Every channel is classified here. A
 * material swap (`material`) counts only when it changes the shadow's shape,
 * which the swap itself reports (`RenderingManager.noteMaterialSwap`).
 */
export const SHADOW_MAP_CHANNELS: Readonly<
	Record<SceneChangeChannel, boolean>
> = Object.freeze({
	geometry: true,
	material: false,
	transformation: true,
	visibility: true,
	structure: true,
	light: true,
	camera: false,
	unknown: true,
	environment: false,
	shadows: true,
	postProcessing: false,
	colorManagement: false,
	materialSettings: true,
	environmentGeometry: true,
	rendererType: true,
	size: false,
});

/** The indices (in {@link SCENE_CHANGE_CHANNELS}) of the shadow map channels. */
export const SHADOW_MAP_CHANNEL_INDICES: readonly number[] = Object.freeze(
	SCENE_CHANGE_CHANNELS.flatMap((c, i) =>
		SHADOW_MAP_CHANNELS[c] ? [i] : [],
	),
);

/** The dynamic reasons in a fixed order; a reason's bit is `1 << index`. */
export const SCENE_DYNAMIC_REASONS: readonly SceneDynamicReason[] =
	Object.freeze([
		"animation",
		"objectControls",
		"continuousRendering",
		"continuousShadowMapUpdate",
	]);
