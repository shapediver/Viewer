import {expect, test} from "@playwright/test";
import * as THREE from "three";
import {
	SCENE_CHANGE_CHANNELS,
	SHADOW_MAP_CHANNEL_INDICES,
	SHADOW_MAP_CHANNELS,
} from "../../rendering-engine/rendering-engine-threejs/src/managers/sceneTree/sceneState";
import {shadowShapeKey} from "../../rendering-engine/rendering-engine-threejs/src/materials/shadowShape";

// SS-10566: which changes draw the shadow map again.

test("every scene change channel is classified for the shadow map", () => {
	for (const channel of SCENE_CHANGE_CHANNELS)
		expect(typeof SHADOW_MAP_CHANNELS[channel], channel).toBe("boolean");
	expect(
		SHADOW_MAP_CHANNEL_INDICES.map((i) => SCENE_CHANGE_CHANNELS[i]),
	).toEqual(
		SCENE_CHANGE_CHANNELS.filter((channel) => SHADOW_MAP_CHANNELS[channel]),
	);
	// settings that cannot move a shadow, and the camera
	for (const channel of [
		"material",
		"camera",
		"environment",
		"postProcessing",
		"colorManagement",
		"size",
	] as const)
		expect(SHADOW_MAP_CHANNELS[channel], channel).toBe(false);
	for (const channel of [
		"geometry",
		"transformation",
		"visibility",
		"structure",
		"light",
		"unknown",
		"shadows",
		"rendererType",
		"materialSettings",
		"environmentGeometry",
	] as const)
		expect(SHADOW_MAP_CHANNELS[channel], channel).toBe(true);
});

test("a color or roughness change keeps the shadow shape", () => {
	const a = new THREE.MeshStandardMaterial({color: "#ff0000", roughness: 1});
	const b = new THREE.MeshStandardMaterial({
		color: "#00ff00",
		roughness: 0.2,
	});
	b.transparent = true;
	b.opacity = 0.5;
	expect(shadowShapeKey(b)).toBe(shadowShapeKey(a));
	// a map without alpha test does not cut the shadow
	b.map = new THREE.Texture();
	expect(shadowShapeKey(b)).toBe(shadowShapeKey(a));
});

test("visibility, side, wireframe, alpha test, displacement and clipping change it", () => {
	const base = () => new THREE.MeshStandardMaterial();
	const key = shadowShapeKey(base());
	const variants: [string, (m: THREE.MeshStandardMaterial) => void][] = [
		["visible", (m) => (m.visible = false)],
		["side", (m) => (m.side = THREE.DoubleSide)],
		["shadowSide", (m) => (m.shadowSide = THREE.FrontSide)],
		["alphaToCoverage", (m) => (m.alphaToCoverage = true)],
		["wireframe", (m) => (m.wireframe = true)],
		[
			"alphaTest map",
			(m) => {
				m.alphaTest = 0.5;
				m.map = new THREE.Texture();
			},
		],
		[
			"alphaTest alphaMap",
			(m) => {
				m.alphaTest = 0.5;
				m.alphaMap = new THREE.Texture();
			},
		],
		["displacement", (m) => (m.displacementMap = new THREE.Texture())],
		[
			"clipping",
			(m) => {
				m.clippingPlanes = [
					new THREE.Plane(new THREE.Vector3(0, 0, 1), 0),
				];
				m.clipShadows = true;
			},
		],
	];
	for (const [name, change] of variants) {
		const material = base();
		change(material);
		expect(shadowShapeKey(material), name).not.toBe(key);
	}
	// another texture under the same alpha test cuts another shadow
	const leaf = base();
	leaf.alphaTest = 0.5;
	leaf.map = new THREE.Texture();
	const otherLeaf = leaf.clone();
	otherLeaf.map = new THREE.Texture();
	expect(shadowShapeKey(otherLeaf)).not.toBe(shadowShapeKey(leaf));
	const mask = base();
	mask.alphaTest = 0.5;
	mask.alphaMap = new THREE.Texture();
	const otherMask = mask.clone();
	otherMask.alphaMap = new THREE.Texture();
	expect(shadowShapeKey(otherMask)).not.toBe(shadowShapeKey(mask));
	// a displacement map with scale 0 moves nothing
	const flat = base();
	flat.displacementMap = new THREE.Texture();
	flat.displacementScale = 0;
	expect(shadowShapeKey(flat)).toBe(key);
	// the shadow side the depth pass would draw anyway
	const same = base();
	same.shadowSide = THREE.BackSide;
	expect(shadowShapeKey(same)).toBe(key);
	// clipping planes without clipShadows do not clip the shadow
	const unclipped = base();
	unclipped.clippingPlanes = [new THREE.Plane(new THREE.Vector3(0, 0, 1), 0)];
	expect(shadowShapeKey(unclipped)).toBe(key);
});

test("material arrays compare per entry", () => {
	const front = new THREE.MeshStandardMaterial({side: THREE.FrontSide});
	const back = new THREE.MeshStandardMaterial({side: THREE.BackSide});
	expect(shadowShapeKey([back, front])).toBe(
		shadowShapeKey([back.clone(), front.clone()]),
	);
	expect(shadowShapeKey([back, front])).not.toBe(shadowShapeKey(front));
	// a back and a front pass cast the shadow of one double-sided material
	const double = new THREE.MeshStandardMaterial({side: THREE.DoubleSide});
	expect(shadowShapeKey([back, front])).toBe(shadowShapeKey(double));
	back.alphaTest = 0.5;
	expect(shadowShapeKey([back, front])).not.toBe(shadowShapeKey(double));
	expect(shadowShapeKey(undefined)).toBe("");
});
