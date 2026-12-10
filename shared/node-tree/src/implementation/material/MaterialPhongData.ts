import {
	type Color,
	type IMapData,
	type IMaterialPhongData,
	type IMaterialPhongDataProperties,
	MATERIAL_ALPHA,
	MATERIAL_SHADING,
	MATERIAL_SIDE,
} from "@shapediver/viewer.shared.types";
import {AbstractMaterialData} from "./AbstractMaterialData";

export class MaterialPhongData
	extends AbstractMaterialData
	implements IMaterialPhongData
{
	private _specular: Color = "#111111";
	private _shininess: number = 30;
	private _displacementBias: number = 0;
	private _displacementMap?: IMapData;
	private _displacementScale: number = 1;
	private _specularMap?: IMapData;
	private _envMap?: string | string[];
	private _reflectivity: number = 1;

	constructor(
		properties?: IMaterialPhongDataProperties,
		id?: string,
		version?: string,
	) {
		super(properties, id, version);
		if (!properties) return;
		if (properties.specular !== undefined)
			this.specular = properties.specular;
		if (properties.shininess !== undefined)
			this.shininess = properties.shininess;
		if (properties.displacementBias !== undefined)
			this.displacementBias = properties.displacementBias;
		if (properties.displacementMap !== undefined)
			this.displacementMap = properties.displacementMap;
		if (properties.displacementScale !== undefined)
			this.displacementScale = properties.displacementScale;
		if (properties.specularMap !== undefined)
			this.specularMap = properties.specularMap;
		if (properties.envMap !== undefined) this.envMap = properties.envMap;
		if (properties.reflectivity !== undefined)
			this.reflectivity = properties.reflectivity;
	}

	public get specular(): Color {
		return this._specular;
	}

	public set specular(value: Color) {
		this._specular = value;
	}

	public get shininess(): number {
		return this._shininess;
	}

	public set shininess(value: number) {
		this._shininess = value;
	}

	public get displacementBias(): number {
		return this._displacementBias;
	}

	public set displacementBias(value: number) {
		this._displacementBias = value;
	}

	public get displacementMap(): IMapData | undefined {
		return this._displacementMap;
	}

	public set displacementMap(value: IMapData | undefined) {
		this._displacementMap = value;
	}

	public get displacementScale(): number {
		return this._displacementScale;
	}

	public set displacementScale(value: number) {
		this._displacementScale = value;
	}

	public get specularMap(): IMapData | undefined {
		return this._specularMap;
	}

	public set specularMap(value: IMapData | undefined) {
		this._specularMap = value;
	}

	public get envMap(): string | string[] | undefined {
		return this._envMap;
	}

	public set envMap(value: string | string[] | undefined) {
		this._envMap = value;
	}

	public get reflectivity(): number {
		return this._reflectivity;
	}

	public set reflectivity(value: number) {
		this._reflectivity = value;
	}

	public clone(): IMaterialPhongData {
		return new MaterialPhongData(
			{
				alphaMap: this.alphaMap,
				alphaCutoff: this.alphaCutoff,
				alphaMode: this.alphaMode,
				aoMap: this.aoMap,
				aoMapIntensity: this.aoMapIntensity,
				bumpMap: this.bumpMap,
				bumpScale: this.bumpScale,
				color: this.color,
				depthTest: this.depthTest,
				depthWrite: this.depthWrite,
				emissiveMap: this.emissiveMap,
				emissiveness: this.emissiveness,
				shading: this.shading,
				map: this.map,
				name: this.name,
				normalMap: this.normalMap,
				normalScale: this.normalScale,
				opacity: this.opacity,
				side: this.side,
				transparent: this.transparent,
				displacementMap: this.displacementMap,
				displacementScale: this.displacementScale,
				displacementBias: this.displacementBias,
				envMap: this.envMap,
				reflectivity: this.reflectivity,
				specular: this.specular,
				shininess: this.shininess,
				specularMap: this.specularMap,
			},
			this.id,
			this.version,
		);
	}

	public copy(source: IMaterialPhongData): void {
		this.alphaCutoff = source.alphaCutoff;
		this.alphaMap = source.alphaMap;
		this.alphaMode = source.alphaMode;
		this.aoMap = source.aoMap;
		this.aoMapIntensity = source.aoMapIntensity;
		this.bumpMap = source.bumpMap;
		this.bumpScale = source.bumpScale;
		this.color = source.color;
		this.depthTest = source.depthTest;
		this.depthWrite = source.depthWrite;
		this.emissiveMap = source.emissiveMap;
		this.emissiveness = source.emissiveness;
		this.materialOutput = source.materialOutput;
		this.map = source.map;
		this.normalMap = source.normalMap;
		this.normalScale = source.normalScale;
		this.opacity = source.opacity;
		this.shading = source.shading;
		this.side = source.side;
		this.transparent = source.transparent;

		this.specular = source.specular;
		this.shininess = source.shininess;
		this.displacementBias = source.displacementBias;
		this.displacementMap = source.displacementMap;
		this.displacementScale = source.displacementScale;
		this.specularMap = source.specularMap;
		this.envMap = source.envMap;
		this.reflectivity = source.reflectivity;
	}

	public reset(): void {
		this.alphaCutoff = 0;
		this.alphaMap = undefined;
		this.alphaMode = MATERIAL_ALPHA.OPAQUE;
		this.aoMap = undefined;
		this.aoMapIntensity = 1.0;
		this.bumpMap = undefined;
		this.bumpScale = 1.0;
		this.color = "#ffffff";
		this.depthTest = undefined;
		this.depthWrite = undefined;
		this.emissiveMap = undefined;
		this.emissiveness = "#000000";
		this.materialOutput = false;
		this.map = undefined;
		this.normalMap = undefined;
		this.normalScale = 1.0;
		this.opacity = 1.0;
		this.shading = MATERIAL_SHADING.SMOOTH;
		this.side = MATERIAL_SIDE.DOUBLE;
		this.transparent = undefined;

		this.specular = "#111111";
		this.shininess = 30;
		this.displacementBias = 0;
		this.displacementMap = undefined;
		this.displacementScale = 1;
		this.specularMap = undefined;
		this.envMap = undefined;
		this.reflectivity = 1;
	}
}
