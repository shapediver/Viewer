import {type Color} from "../../../types";
import {type IMapData, type IMapDataPropertiesDefinition} from "./IMapData";
import {
	type IMaterialAbstractData,
	type IMaterialAbstractDataPropertiesGeneric,
} from "./IMaterialAbstractData";

// #region Type aliases (2)

export type IMaterialStandardDataProperties = Partial<
	IMaterialStandardDataPropertiesGeneric<IMapData>
>;
export type IMaterialStandardDataPropertiesDefinition = Partial<
	IMaterialStandardDataPropertiesGeneric<IMapDataPropertiesDefinition>
>;

// #endregion Type aliases (2)

// #region Interfaces (2)

export interface IMaterialStandardData
	extends
		IMaterialStandardDataPropertiesGeneric<IMapData>,
		IMaterialAbstractData {
	// #region Public Methods (2)

	clone(): IMaterialStandardData;
	copy(source: IMaterialStandardData): void;

	// #endregion Public Methods (2)
}

interface IMaterialStandardDataPropertiesGeneric<
	T,
> extends IMaterialAbstractDataPropertiesGeneric<T> {
	// #region Properties (30)

	attenuationColor: Color;
	attenuationDistance: number;
	clearcoat: number;
	clearcoatMap?: T;
	clearcoatNormalMap?: T;
	clearcoatRoughness: number;
	clearcoatRoughnessMap?: T;
	displacementBias: number;
	displacementMap?: T;
	displacementScale: number;
	envMap?: string | string[];
	ior: number;
	metalness: number;
	metalnessMap?: T;
	metalnessRoughnessMap?: T;
	/**
	 * Whether the material receives screen space reflections (post-processing
	 * effect `ssr`). Set it to `false` to render the material as without the
	 * effect. Unset or `true`: the material receives them (default).
	 */
	receiveScreenSpaceReflections?: boolean;
	roughness: number;
	roughnessMap?: T;
	sheen: number;
	sheenColor: Color;
	sheenColorMap?: T;
	sheenRoughness: number;
	sheenRoughnessMap?: T;
	specularColor: Color;
	specularColorMap?: T;
	specularIntensity: number;
	specularIntensityMap?: T;
	thickness: number;
	thicknessMap?: T;
	transmission: number;
	transmissionMap?: T;

	// #endregion Properties (30)
}

// #endregion Interfaces (2)
