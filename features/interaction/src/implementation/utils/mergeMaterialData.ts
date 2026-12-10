import {
	AbstractMaterialData,
	MaterialStandardData,
} from "@shapediver/viewer.shared.node-tree";
import {Logger} from "@shapediver/viewer.shared.services";
import {
	type IMapData,
	type IMaterialAbstractData,
	TEXTURE_WRAPPING,
} from "@shapediver/viewer.shared.types";

import {type IMaterialMergeEffect} from "../../interfaces/utils/IInteractionEffectUtils";

/** Keys of the definition that are not material properties. */
const IGNORED_KEYS = new Set(["type", "merge", "__proto__", "constructor"]);

/** Texture settings that are inherited from the original's map if the effect's map does not set them. */
const INHERITED_MAP_SETTINGS = [
	"flipY",
	"offset",
	"repeat",
	"rotation",
	"center",
	"wrapS",
	"wrapT",
] as const;

type CacheEntry = {version: string; result: IMaterialAbstractData};
type EffectCache = {
	byOriginal: WeakMap<IMaterialAbstractData, CacheEntry>;
	withoutOriginal?: IMaterialAbstractData;
};

const cache = new WeakMap<IMaterialMergeEffect, EffectCache>();
const warnedDefinitions = new Set<string>();

type AnyRecord = Record<string, unknown>;

/**
 * A key is a map key if its name is "map" or ends with "Map".
 * (`envMap` is an environment reference and no map data.)
 */
const isMapKey = (key: string): boolean =>
	(key === "map" || key.endsWith("Map")) && key !== "envMap";

/**
 * Same interpretation as the MaterialEngine uses for the wrapping of a map definition:
 * 1 is clamp, 2 is mirrored, everything else repeats.
 */
const toWrapping = (value: unknown): TEXTURE_WRAPPING =>
	value === 1
		? TEXTURE_WRAPPING.CLAMP_TO_EDGE
		: value === 2
			? TEXTURE_WRAPPING.MIRRORED_REPEAT
			: TEXTURE_WRAPPING.REPEAT;

/** The prototype above the material classes (AbstractTreeNodeData): its setters are no material properties. */
const MATERIAL_PROTOTYPE_END = Object.getPrototypeOf(
	AbstractMaterialData.prototype,
);

/** True if the property can be assigned, that is a material class has a setter for it. */
const hasSetter = (target: object, key: string): boolean => {
	for (
		let proto: object | null = target;
		proto && proto !== MATERIAL_PROTOTYPE_END;
		proto = Object.getPrototypeOf(proto)
	) {
		const descriptor = Object.getOwnPropertyDescriptor(proto, key);
		if (descriptor) return typeof descriptor.set === "function";
	}
	return false;
};

const mergeMap = (
	key: string,
	effect: IMaterialMergeEffect,
	original: IMaterialAbstractData | null,
): IMapData => {
	const map = effect.maps[key].clone();
	const mapDefinition = (effect.definition as AnyRecord)[key];
	const originalMap = original
		? ((original as unknown as AnyRecord)[key] as IMapData | undefined)
		: undefined;

	// The engine applies the settings of a map definition only if its image is
	// a string (and never flipY), so only the ones it did not apply are assigned here.
	const own =
		mapDefinition && typeof mapDefinition === "object"
			? (mapDefinition as AnyRecord)
			: {};
	const loadedWithProperties = typeof own.image === "string";
	for (const setting of INHERITED_MAP_SETTINGS) {
		if (own[setting] !== undefined) {
			if (setting === "flipY" || !loadedWithProperties)
				(map as unknown as AnyRecord)[setting] =
					setting === "wrapS" || setting === "wrapT"
						? toWrapping(own[setting])
						: own[setting];
		} else if (originalMap)
			(map as unknown as AnyRecord)[setting] = originalMap[setting];
	}

	return map;
};

const createMerged = (
	original: IMaterialAbstractData | null,
	effect: IMaterialMergeEffect,
): IMaterialAbstractData => {
	// A clone would keep the id and version of the original, and the renderer
	// caches its materials by them. A new instance of the same class gets a new id.
	let result: IMaterialAbstractData;
	if (original) {
		const Constructor =
			original.constructor as new () => IMaterialAbstractData;
		result = new Constructor();
		result.copy(original);
	} else {
		result = new MaterialStandardData();
	}

	const unknownKeys: string[] = [];
	for (const [key, value] of Object.entries(effect.definition)) {
		// null and undefined mean "not given" (MaterialEngine also drops a falsy color and emissiveness)
		if (IGNORED_KEYS.has(key) || value === undefined || value === null)
			continue;

		if (isMapKey(key)) {
			// a map that did not load keeps the original's map
			if (!effect.maps[key]) continue;
			if (hasSetter(result, key))
				(result as unknown as AnyRecord)[key] = mergeMap(
					key,
					effect,
					original,
				);
			else unknownKeys.push(key);
			continue;
		}

		if (hasSetter(result, key))
			(result as unknown as AnyRecord)[key] = value;
		else unknownKeys.push(key);
	}

	if (unknownKeys.length > 0) {
		const definitionKey = JSON.stringify(effect.definition);
		if (!warnedDefinitions.has(definitionKey)) {
			warnedDefinitions.add(definitionKey);
			Logger.instance.warn(
				`Interaction effect properties not available on the object's material type are ignored: ${unknownKeys.join(", ")}`,
			);
		}
	}

	return result;
};

/**
 * Apply the properties given in the merge effect on top of the original material.
 * The result keeps the original's type, and its maps and texture settings that the effect does not set.
 * The result is cached per effect and original (and its version), so repeated
 * hovering does not create new materials.
 *
 * @param original the material of the object, null if it has none
 * @param effect the merge effect
 * @returns the merged material
 */
export const mergeMaterialData = (
	original: IMaterialAbstractData | null,
	effect: IMaterialMergeEffect,
): IMaterialAbstractData => {
	let effectCache = cache.get(effect);
	if (!effectCache) {
		effectCache = {byOriginal: new WeakMap()};
		cache.set(effect, effectCache);
	}

	if (!original) {
		effectCache.withoutOriginal ??= createMerged(null, effect);
		return effectCache.withoutOriginal;
	}

	const cached = effectCache.byOriginal.get(original);
	if (cached && cached.version === original.version) return cached.result;

	const result = createMerged(original, effect);
	effectCache.byOriginal.set(original, {version: original.version, result});

	return result;
};
