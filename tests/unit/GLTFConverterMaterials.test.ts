import {expect, test} from "@playwright/test";
import {
	MaterialGemData,
	MaterialLambertData,
	MaterialPhongData,
	MaterialStandardData,
} from "@shapediver/viewer.shared.node-tree";
import {Converter} from "@shapediver/viewer.shared.services";
import type {
	IGLTF_v2,
	IGLTF_v2_Material,
	IMaterialAbstractData,
} from "@shapediver/viewer.shared.types";
import {MaterialLoader} from "../../data-engine/geometry-engine/src/gltfv2/loaders/MaterialLoader";
import {GLTFConverter} from "../../data-engine/gltf-converter/src/GLTFConverter";

/** Exports one material the way convertToGlTF does (no textures). */
const exportMaterial = (
	data: IMaterialAbstractData,
	convertForAR = false,
): {material: IGLTF_v2_Material; extensionsUsed: string[]} => {
	const converter = GLTFConverter.instance as any;
	converter.reset();
	converter._convertForAR = convertForAR;
	const index = converter.convertMaterial(data);
	const result = {
		material: converter._content.materials[index],
		extensionsUsed: [...converter._extensionsUsed],
	};
	converter.reset();
	return result;
};

const reimport = async (material: IGLTF_v2_Material) => {
	const content: IGLTF_v2 = {asset: {version: "2.0"}, materials: [material]};
	const loader = new MaterialLoader(content, {} as any);
	await loader.load();
	return loader.getMaterial(0);
};

const rgb = (color: unknown) => Converter.instance.toColorArray(color);

const expectColor = (actual: unknown, expected: unknown) => {
	const a = rgb(actual),
		e = rgb(expected);
	for (let i = 0; i < 3; i++) expect(a[i]).toBeCloseTo(e[i], 5);
};

test("a gem exports as a clear dielectric, not as rough metal", () => {
	const gem = new MaterialGemData({
		color: "#ffeedd",
		refractionIndex: 2.42,
		attenuationColor: "#ff0000",
		attenuationDistance: 3,
	});
	gem.radius = 0.25;
	const {material, extensionsUsed} = exportMaterial(gem);

	expect(material.pbrMetallicRoughness!.metallicFactor).toBe(0);
	expect(material.pbrMetallicRoughness!.roughnessFactor).toBe(0);
	expect(material.pbrMetallicRoughness!.baseColorFactor).toEqual([
		...rgb("#ffeedd"),
		1,
	]);
	expect(material.alphaMode).toBe("OPAQUE");
	expect(material.extensions).toEqual({
		KHR_materials_transmission: {transmissionFactor: 1},
		KHR_materials_ior: {ior: 2.42},
		KHR_materials_volume: {
			thicknessFactor: 0.5,
			attenuationDistance: 3,
			attenuationColor: [1, 0, 0],
		},
	});
	expect(extensionsUsed.sort()).toEqual([
		"KHR_materials_ior",
		"KHR_materials_transmission",
		"KHR_materials_volume",
	]);
});

test("a gem with infinite attenuation writes no attenuation", () => {
	const {material} = exportMaterial(new MaterialGemData());
	expect(material.extensions!.KHR_materials_volume).toEqual({
		thicknessFactor: 2,
	});
});

test("the AR export blends gems so that they stay see-through", () => {
	const {material} = exportMaterial(new MaterialGemData(), true);
	expect(material.alphaMode).toBe("BLEND");
	expect(material.pbrMetallicRoughness!.baseColorFactor![3]).toBe(
		GLTFConverter.GEM_AR_OPACITY,
	);
	expect(material.extensions!.KHR_materials_transmission).toEqual({
		transmissionFactor: 1,
	});
	expect(material.pbrMetallicRoughness!.metallicFactor).toBe(0);
});

test("the AR export leaves other materials as they are", () => {
	const {material} = exportMaterial(
		new MaterialStandardData({roughness: 0.3, metalness: 1}),
		true,
	);
	expect(material.alphaMode).toBe("OPAQUE");
	expect(material.pbrMetallicRoughness!.baseColorFactor![3]).toBe(1);
});

test("Phong and Lambert export as dielectrics", () => {
	const phong = exportMaterial(new MaterialPhongData({shininess: 30}));
	expect(phong.material.pbrMetallicRoughness!.metallicFactor).toBe(0);
	expect(phong.material.pbrMetallicRoughness!.roughnessFactor).toBeCloseTo(
		0.5,
		5,
	);
	expect(phong.material.extensions).toBeUndefined();

	const lambert = exportMaterial(new MaterialLambertData());
	expect(lambert.material.pbrMetallicRoughness!.metallicFactor).toBe(0);
	expect(lambert.material.pbrMetallicRoughness!.roughnessFactor).toBe(1);
});

test("shininess maps to roughness from rough to mirror", () => {
	expect(GLTFConverter.shininessToRoughness(0)).toBe(1);
	expect(GLTFConverter.shininessToRoughness(-5)).toBe(1);
	expect(GLTFConverter.shininessToRoughness(1000)).toBeLessThan(0.25);
	expect(GLTFConverter.shininessToRoughness(100)).toBeLessThan(
		GLTFConverter.shininessToRoughness(10),
	);
});

test("a plain standard material writes no extension", () => {
	const {material, extensionsUsed} = exportMaterial(
		new MaterialStandardData({color: "#808080", roughness: 0.4}),
	);
	expect(material.extensions).toBeUndefined();
	expect(extensionsUsed).toEqual([]);
	expect(material.pbrMetallicRoughness!.roughnessFactor).toBe(0.4);
});

test("standard extensions survive export and re-import", async () => {
	const original = new MaterialStandardData({
		color: "#336699",
		roughness: 0.25,
		metalness: 0,
		clearcoat: 0.5,
		clearcoatRoughness: 0.2,
		ior: 1.7,
		transmission: 0.8,
		thickness: 0.3,
		attenuationDistance: 2,
		attenuationColor: "#ff8000",
		sheen: 1,
		sheenColor: "#204060",
		sheenRoughness: 0.4,
		specularIntensity: 0.7,
		specularColor: "#ccddee",
	});
	const {material, extensionsUsed} = exportMaterial(original);
	expect(extensionsUsed.sort()).toEqual([
		"KHR_materials_clearcoat",
		"KHR_materials_ior",
		"KHR_materials_sheen",
		"KHR_materials_specular",
		"KHR_materials_transmission",
		"KHR_materials_volume",
	]);

	const loaded = (await reimport(material)) as MaterialStandardData;
	expect(loaded).toBeInstanceOf(MaterialStandardData);
	expect(loaded.metalness).toBe(0);
	expect(loaded.roughness).toBe(0.25);
	expect(loaded.clearcoat).toBe(0.5);
	expect(loaded.clearcoatRoughness).toBe(0.2);
	expect(loaded.ior).toBe(1.7);
	expect(loaded.transmission).toBe(0.8);
	expect(loaded.thickness).toBe(0.3);
	expect(loaded.attenuationDistance).toBe(2);
	expectColor(loaded.attenuationColor, "#ff8000");
	expect(loaded.sheen).toBe(1);
	expectColor(loaded.sheenColor, "#204060");
	expect(loaded.sheenRoughness).toBe(0.4);
	expect(loaded.specularIntensity).toBe(0.7);
	expectColor(loaded.specularColor, "#ccddee");
	expectColor(loaded.color, "#336699");
});

test("stones of different sizes sharing one gem material get their own thickness", () => {
	const gem = new MaterialGemData();
	const converter = GLTFConverter.instance as any;
	converter.reset();
	const small = converter.convertMaterial(gem, false, 0.5);
	const large = converter.convertMaterial(gem, false, 2);
	const smallAgain = converter.convertMaterial(gem, false, 0.5);
	const materials = converter._content.materials;
	converter.reset();
	expect(small).not.toBe(large);
	expect(smallAgain).toBe(small);
	expect(
		materials[small].extensions.KHR_materials_volume.thicknessFactor,
	).toBe(0.5);
	expect(
		materials[large].extensions.KHR_materials_volume.thicknessFactor,
	).toBe(2);
});

test("invalid volume values are left out instead of written as null", () => {
	const gem = new MaterialGemData({attenuationDistance: 0});
	gem.radius = NaN;
	const {material} = exportMaterial(gem);
	expect(material.extensions!.KHR_materials_volume).toEqual({});
	expect(JSON.stringify(material)).not.toContain("null");

	const standard = exportMaterial(
		new MaterialStandardData({attenuationDistance: -1}),
	);
	expect(standard.material.extensions).toBeUndefined();

	expect(GLTFConverter.shininessToRoughness(NaN)).toBeCloseTo(0.5, 5);
});

test("sheen intensity survives a round trip in linear space", async () => {
	const {material} = exportMaterial(
		new MaterialStandardData({sheen: 0.5, sheenColor: "#ffffff"}),
	);
	const loaded = (await reimport(material)) as MaterialStandardData;
	expect(loaded.sheen).toBe(1);
	const srgb = rgb(loaded.sheenColor)[0];
	const linear = Math.pow((srgb + 0.055) / 1.055, 2.4);
	expect(linear).toBeCloseTo(0.5, 2);
});

test("a gem re-imports as a transmissive standard material", async () => {
	const gem = new MaterialGemData({refractionIndex: 2.42});
	const loaded = (await reimport(
		exportMaterial(gem).material,
	)) as MaterialStandardData;
	expect(loaded.metalness).toBe(0);
	expect(loaded.roughness).toBe(0);
	expect(loaded.transmission).toBe(1);
	expect(loaded.ior).toBe(2.42);
	expect(loaded.thickness).toBe(2);
});
