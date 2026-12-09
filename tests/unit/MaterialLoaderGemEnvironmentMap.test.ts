import {expect, test} from "@playwright/test";
import {
	MaterialGemData,
	MaterialStandardData,
} from "@shapediver/viewer.shared.node-tree";
import {MATERIAL_TYPE} from "@shapediver/viewer.shared.types";
import {quat} from "gl-matrix";
import * as THREE from "three";
import {ENVIRONMENT_MAP_TYPE} from "../../rendering-engine/rendering-engine-threejs/src/loaders/EnvironmentMapLoader";
import {MaterialLoader} from "../../rendering-engine/rendering-engine-threejs/src/loaders/MaterialLoader";
import {GemMaterial} from "../../rendering-engine/rendering-engine-threejs/src/materials/GemMaterial";

const engine = {
	createThreeJsColor: (color: string) => new THREE.Color(color),
	environmentMapForUnlitMaterials: false,
	materialBatchManager: {syncBatchColors: () => {}},
	scene: {} as any,
	effectiveEnvironmentMapRotation: quat.create(),
	environmentMapLoader: {
		loadEnvMap: () => ({map: new Promise(() => {})}),
	},
};

const newLoader = () => {
	const loader = new MaterialLoader(engine as any);
	// used by the material override setter
	(loader as any)._sceneTree = {root: {updateVersion: () => {}}};
	return loader;
};

const texture = () => new THREE.Texture();

const definesOf = (material: THREE.Material): {[key: string]: string} =>
	(material as THREE.MeshStandardMaterial & {defines: {[k: string]: string}})
		.defines || {};

const envMapDefines = (material: THREE.Material): string[] =>
	Object.keys(definesOf(material)).filter((d) =>
		d.startsWith("ENVMAP_TYPE_"),
	);

const rotation = (x: number, y: number, z: number): quat => {
	const q = quat.create();
	quat.rotateX(q, q, x);
	quat.rotateY(q, q, y);
	quat.rotateZ(q, q, z);
	return q;
};

const rotationOf = (material: THREE.Material): THREE.Euler =>
	(material as THREE.MeshStandardMaterial).envMapRotation;

/** A loader with a viewport map and one gem and one metal material. */
function setup() {
	const loader = newLoader();
	const viewportMap = texture();
	loader.assignEnvironmentMap(viewportMap, ENVIRONMENT_MAP_TYPE.LDR);
	const gem = loader.load(new MaterialGemData()) as GemMaterial;
	const metal = loader.load(
		new MaterialStandardData({metalness: 1}),
	) as THREE.MeshStandardMaterial;
	return {loader, viewportMap, gem, metal};
}

test("a gem gets the gem map, metal keeps the viewport map", () => {
	const {loader, viewportMap, gem, metal} = setup();
	expect(gem).toBeInstanceOf(GemMaterial);
	expect(gem.envMap).toBe(viewportMap);
	const gemMap = texture();
	loader.assignGemEnvironmentMap(gemMap, ENVIRONMENT_MAP_TYPE.HDR, true);

	expect(gem.envMap).toBe(gemMap);
	expect(envMapDefines(gem)).toEqual(["ENVMAP_TYPE_HDR"]);
	expect(metal.envMap).toBe(viewportMap);
	expect(envMapDefines(metal)).toEqual(["ENVMAP_TYPE_LDR"]);
});

test("a gem with its own environment map keeps it", () => {
	const loader = newLoader();
	const viewportMap = texture();
	loader.assignEnvironmentMap(viewportMap, ENVIRONMENT_MAP_TYPE.LDR);
	const gem = loader.load(
		new MaterialGemData({envMap: "own-map"}),
	) as GemMaterial;
	const ownMap = texture();
	gem.envMap = ownMap;
	gem.defines["ENVMAP_TYPE_HDR"] = "";

	const gemMap = texture();
	loader.assignGemEnvironmentMap(gemMap, ENVIRONMENT_MAP_TYPE.HDR, true);
	expect(gem.envMap).toBe(ownMap);
	expect(gem.envMap).not.toBe(gemMap);

	// also not after the viewport map or one of the rotations changes
	loader.assignEnvironmentMap(texture(), ENVIRONMENT_MAP_TYPE.LDR);
	expect(gem.envMap).toBe(ownMap);
	loader.assignEnvironmentMapRotation(rotation(0.2, 0.3, 0.1));
	expect(gem.envMap).toBe(ownMap);
	loader.assignGemEnvironmentMapRotation(rotation(0.4, 0, 0));
	expect(gem.envMap).toBe(ownMap);
});

test("a GPU instance clone of a gem follows the gem map, unsetting restores the viewport map", () => {
	const {loader, viewportMap, gem} = setup();
	const gemMap = texture();
	loader.assignGemEnvironmentMap(gemMap, ENVIRONMENT_MAP_TYPE.HDR, true);
	loader.assignGemEnvironmentMapRotation(rotation(0.5, 0, 0));

	// a clone comes without material data, like in GPU instancing
	const clone = gem.clone() as GemMaterial;
	loader.trackMaterial("gpu-instance/x", clone);
	expect(clone.envMap).toBe(gemMap);
	expect(envMapDefines(clone)).toEqual(["ENVMAP_TYPE_HDR"]);
	expect(Math.abs(rotationOf(clone).x)).toBeCloseTo(0.5, 5);

	loader.assignGemEnvironmentMap(null, ENVIRONMENT_MAP_TYPE.NULL, false);
	expect(clone.envMap).toBe(viewportMap);
	expect(envMapDefines(clone)).toEqual(["ENVMAP_TYPE_LDR"]);
	expect(rotationOf(clone)).toBe(rotationOf(gem));
});

test("a GPU instance clone of a gem with its own environment map does not get the gem map", () => {
	const loader = newLoader();
	const viewportMap = texture();
	loader.assignEnvironmentMap(viewportMap, ENVIRONMENT_MAP_TYPE.LDR);
	const gem = loader.load(
		new MaterialGemData({envMap: "own-map"}),
	) as GemMaterial;
	gem.envMap = texture();

	const gemMap = texture();
	loader.assignGemEnvironmentMap(gemMap, ENVIRONMENT_MAP_TYPE.HDR, true);
	const clone = gem.clone() as GemMaterial;
	loader.trackMaterial("gpu-instance/own", clone);
	expect(clone.envMap).not.toBe(gemMap);
	expect(envMapDefines(clone)).not.toContain("ENVMAP_TYPE_HDR");

	const cloneMap = clone.envMap;
	const cloneRotation = rotationOf(clone);
	loader.assignGemEnvironmentMap(gemMap, ENVIRONMENT_MAP_TYPE.HDR, true);
	expect(clone.envMap).toBe(cloneMap);
	expect(clone.envMap).not.toBe(gemMap);
	loader.assignGemEnvironmentMapRotation(rotation(0.4, 0, 0));
	expect(clone.envMap).not.toBe(gemMap);
	expect(rotationOf(clone)).toBe(cloneRotation);
});

test("the gem map leaves the intensity alone, the viewport intensity still applies", () => {
	const {loader, gem} = setup();
	loader.assignEnvironmentMapIntensity(1.5);
	const before = gem.envMapIntensity;
	expect(before).toBeCloseTo(1.5, 5);

	loader.assignGemEnvironmentMap(texture(), ENVIRONMENT_MAP_TYPE.HDR, true);
	expect(gem.envMapIntensity).toBe(before);

	loader.assignEnvironmentMapIntensity(0.5);
	expect(gem.envMapIntensity).toBeCloseTo(0.5, 5);
	loader.assignGemEnvironmentMap(null, ENVIRONMENT_MAP_TYPE.NULL, false);
	expect(gem.envMapIntensity).toBeCloseTo(0.5, 5);
});

test("the gem map leaves the gem intensity alone, the gem intensity still applies", () => {
	const {loader, gem} = setup();
	loader.assignGemEnvironmentMapIntensity(2.5);
	expect(gem.gemEnvMapIntensity).toBeCloseTo(2.5, 5);

	loader.assignGemEnvironmentMap(texture(), ENVIRONMENT_MAP_TYPE.HDR, true);
	expect(gem.gemEnvMapIntensity).toBeCloseTo(2.5, 5);

	loader.assignGemEnvironmentMapIntensity(0.75);
	expect(gem.gemEnvMapIntensity).toBeCloseTo(0.75, 5);
	loader.assignGemEnvironmentMap(null, ENVIRONMENT_MAP_TYPE.NULL, false);
	expect(gem.gemEnvMapIntensity).toBeCloseTo(0.75, 5);
});

// The "gem" override draws gems as MeshPhysicalMaterial, not with the gem
// shader, so they do not get the gem map.
test("materials under the gem override keep the viewport map", () => {
	const loader = newLoader();
	const viewportMap = texture();
	loader.assignEnvironmentMap(viewportMap, ENVIRONMENT_MAP_TYPE.LDR);
	loader.materialOverrideType = MATERIAL_TYPE.GEM;
	const gem = loader.load(new MaterialGemData());
	const metal = loader.load(new MaterialStandardData({metalness: 1}));
	expect(gem.envMap).toBe(viewportMap);
	expect(metal.envMap).toBe(viewportMap);

	const gemMap = texture();
	loader.assignGemEnvironmentMap(gemMap, ENVIRONMENT_MAP_TYPE.HDR, true);
	expect(gem.envMap).toBe(viewportMap);
	expect(metal.envMap).toBe(viewportMap);
	expect(envMapDefines(gem)).toEqual(["ENVMAP_TYPE_LDR"]);
	expect(envMapDefines(metal)).toEqual(["ENVMAP_TYPE_LDR"]);

	// also a material created after the gem map was set
	const later = loader.load(new MaterialGemData());
	expect(later.envMap).toBe(viewportMap);
});

test("a viewport map change leaves gems on the gem map, unsetting restores the viewport map", () => {
	const {loader, gem, metal} = setup();
	const gemMap = texture();
	loader.assignGemEnvironmentMap(gemMap, ENVIRONMENT_MAP_TYPE.HDR, true);
	const q = rotation(0.3, 0.2, 0.1);
	loader.assignEnvironmentMapRotation(q);

	const newViewportMap = texture();
	loader.assignEnvironmentMap(newViewportMap, ENVIRONMENT_MAP_TYPE.NONE);
	expect(gem.envMap).toBe(gemMap);
	expect(envMapDefines(gem)).toEqual(["ENVMAP_TYPE_HDR"]);
	expect(metal.envMap).toBe(newViewportMap);
	expect(envMapDefines(metal)).toEqual(["ENVMAP_TYPE_NONE"]);

	loader.assignGemEnvironmentMap(null, ENVIRONMENT_MAP_TYPE.NULL, false);
	expect(gem.envMap).toBe(newViewportMap);
	expect(envMapDefines(gem)).toEqual(["ENVMAP_TYPE_NONE"]);
	expect(rotationOf(gem)).toBe(rotationOf(metal));
});

test("a gem created after the gem map was set gets it", () => {
	const loader = newLoader();
	const viewportMap = texture();
	loader.assignEnvironmentMap(viewportMap, ENVIRONMENT_MAP_TYPE.LDR);
	const gemMap = texture();
	loader.assignGemEnvironmentMap(gemMap, ENVIRONMENT_MAP_TYPE.HDR, true);

	const gem = loader.load(new MaterialGemData()) as GemMaterial;
	expect(gem.envMap).toBe(gemMap);
	expect(envMapDefines(gem)).toEqual(["ENVMAP_TYPE_HDR"]);
	const metal = loader.load(
		new MaterialStandardData({metalness: 1}),
	) as THREE.MeshStandardMaterial;
	expect(metal.envMap).toBe(viewportMap);
	expect(envMapDefines(metal)).toEqual(["ENVMAP_TYPE_LDR"]);
});

test("the gem map and the viewport map turn independently", () => {
	const {loader, gem, metal} = setup();
	const ownGem = loader.load(
		new MaterialGemData({envMap: "own-map"}),
	) as GemMaterial;
	ownGem.envMap = texture();
	loader.assignGemEnvironmentMap(texture(), ENVIRONMENT_MAP_TYPE.HDR, true);
	const gemBefore = rotationOf(gem);
	const metalBefore = rotationOf(metal);

	const q1 = rotation(0.5, 0, 0);
	loader.assignGemEnvironmentMapRotation(q1);
	expect(Math.abs(gemBefore.x)).toBeCloseTo(0, 5);
	expect(Math.abs(rotationOf(gem).x)).toBeCloseTo(0.5, 5);
	expect(rotationOf(metal)).toBe(metalBefore);

	const gemAfterGemRotation = rotationOf(gem);
	const q2 = rotation(0, 0.7, 0);
	loader.assignEnvironmentMapRotation(q2);
	expect(rotationOf(metal)).not.toBe(metalBefore);
	expect(
		Math.abs(rotationOf(metal).y) + Math.abs(rotationOf(metal).z),
	).toBeCloseTo(0.7, 5);
	expect(rotationOf(gem)).toBe(gemAfterGemRotation);
	// a gem with its own map follows the viewport rotation
	expect(rotationOf(ownGem)).toBe(rotationOf(metal));
});

test("the irradiance mirror of gems on the gem map follows the gem setting", () => {
	const {loader, gem, metal} = setup();
	loader.assignGemEnvironmentMap(texture(), ENVIRONMENT_MAP_TYPE.HDR, true);
	loader.assignEnvironmentMapIrradianceMirror(true);
	loader.assignGemEnvironmentMapIrradianceMirror(false);
	expect(definesOf(gem)).toHaveProperty("SDV_IRRADIANCE_NO_MIRROR");
	expect(definesOf(metal)).not.toHaveProperty("SDV_IRRADIANCE_NO_MIRROR");

	// the metal follows the viewport setting only
	loader.assignEnvironmentMapIrradianceMirror(false);
	loader.assignGemEnvironmentMapIrradianceMirror(true);
	expect(definesOf(gem)).not.toHaveProperty("SDV_IRRADIANCE_NO_MIRROR");
	expect(definesOf(metal)).toHaveProperty("SDV_IRRADIANCE_NO_MIRROR");
});

test("unsetting a gem map that was never set changes nothing", () => {
	const {loader, gem} = setup();
	loader.assignEnvironmentMapRotation(rotation(0.1, 0.2, 0.3));
	const envMap = gem.envMap;
	const defines = gem.defines;
	const defineKeys = Object.keys(gem.defines);
	const rot = rotationOf(gem);

	loader.assignGemEnvironmentMap(null, ENVIRONMENT_MAP_TYPE.NULL, false);
	expect(gem.envMap).toBe(envMap);
	expect(gem.defines).toBe(defines);
	expect(Object.keys(gem.defines)).toEqual(defineKeys);
	expect(rotationOf(gem)).toBe(rot);
});
