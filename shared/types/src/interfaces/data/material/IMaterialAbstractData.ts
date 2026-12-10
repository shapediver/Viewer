import {type Color} from "../../../types";
import {type ITreeNodeData} from "../../tree-node/ITreeNodeData";
import {type IMapData, type IMapDataPropertiesDefinition} from "./IMapData";

// #region Type aliases (2)

export type IMaterialAbstractDataProperties = Partial<
	IMaterialAbstractDataPropertiesGeneric<IMapData>
>;
export type IMaterialAbstractDataPropertiesDefinition = Partial<
	IMaterialAbstractDataPropertiesGeneric<IMapDataPropertiesDefinition>
> & {
	/**
	 * Interaction effects only. It is read by hosts that build an `IMaterialMergeEffect` from the definition (e.g. App Builder), not by the MaterialEngine.
	 * Only exactly `true` merges: only the properties given here are applied on top of each object's own material.
	 * The object's material type and everything not given here stay (`type` is ignored); a map given here replaces only the image, texture settings not given come from the object's map.
	 * false: the effect material replaces the object's material.
	 * (default: false)
	 */
	merge?: boolean;
};

// #endregion Type aliases (2)

// #region Interfaces (2)

export interface IMaterialAbstractData
	extends ITreeNodeData, IMaterialAbstractDataPropertiesGeneric<IMapData> {
	// #region Properties (1)

	materialOutput: boolean;

	// #endregion Properties (1)

	// #region Public Methods (3)

	clone(): IMaterialAbstractData;
	copy(source: IMaterialAbstractData): void;
	reset(): void;

	// #endregion Public Methods (3)
}

export interface IMaterialAbstractDataPropertiesGeneric<T> {
	// #region Properties (21)

	alphaCutoff: number;
	alphaMap?: T;
	alphaMode: MATERIAL_ALPHA;
	aoMap?: T;
	aoMapIntensity: number;
	bumpMap?: T;
	bumpScale: number;
	color: Color;
	depthTest?: boolean;
	depthWrite?: boolean;
	emissiveMap?: T;
	emissiveness: Color;
	map?: T;
	name?: string;
	normalMap?: T;
	normalScale: number;
	opacity: number;
	shading: MATERIAL_SHADING;
	side: MATERIAL_SIDE;
	transparent?: boolean;
	type?: MATERIAL_TYPE;

	// #endregion Properties (21)
}

// #endregion Interfaces (2)

// #region Enums (4)

export enum MATERIAL_ALPHA {
	OPAQUE = "opaque",
	MASK = "mask",
	BLEND = "blend",
}

export enum MATERIAL_SHADING {
	FLAT = "flat",
	SMOOTH = "smooth",
}

export enum MATERIAL_SIDE {
	DOUBLE = "double",
	FRONT = "front",
	BACK = "back",
}

export enum MATERIAL_TYPE {
	STANDARD = "standard",
	SPECULAR_GLOSSINESS = "specular_glossiness",
	UNLIT = "unlit",
	GEM = "gem",
	LAMBERT = "lambert",
	PHONG = "phong",
}

// #endregion Enums (4)
