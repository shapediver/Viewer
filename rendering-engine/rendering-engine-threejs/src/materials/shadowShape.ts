import * as THREE from "three";

/**
 * SS-10566: what of a material decides the shape of the shadow it casts, as
 * three.js draws it into the shadow map (`WebGLShadowMap.getDepthMaterial`):
 * visibility, wireframe, the side the depth pass draws, alpha-tested maps,
 * the displacement map and clipping planes. Two materials with the same key
 * cast the same shadow; a color or roughness change keeps the key.
 *
 * A transparent double-sided material drawn as a back and a front pass
 * (`GeometryLoader.applyMaterial`) casts the shadow of the double-sided one
 * and gets its key.
 */
export function shadowShapeKey(
	material: THREE.Material | THREE.Material[] | null | undefined,
): string {
	if (!material) return "";
	if (!Array.isArray(material)) return materialKey(material);
	if (material.length === 2) {
		const sides = material.map(depthSide);
		const keys = material.map((m) => materialKey(m, THREE.DoubleSide));
		if (
			sides.includes(THREE.FrontSide) &&
			sides.includes(THREE.BackSide) &&
			keys[0] === keys[1]
		)
			return keys[0];
	}
	return material.map((m) => materialKey(m)).join("|");
}

/** The side the depth pass draws (`WebGLShadowMap`, not VSM). */
function depthSide(material: THREE.Material): THREE.Side {
	if (material.shadowSide !== null) return material.shadowSide;
	if (material.side === THREE.FrontSide) return THREE.BackSide;
	if (material.side === THREE.BackSide) return THREE.FrontSide;
	return THREE.DoubleSide;
}

function materialKey(material: THREE.Material, side?: THREE.Side): string {
	const m = material as THREE.Material & {
		wireframe?: boolean;
		map?: THREE.Texture | null;
		alphaMap?: THREE.Texture | null;
		displacementMap?: THREE.Texture | null;
		displacementScale?: number;
		displacementBias?: number;
	};
	if (!m.visible) return "-";
	const alphaTest = m.alphaToCoverage ? 0.5 : m.alphaTest;
	const alpha =
		alphaTest > 0
			? `${alphaTest},${m.map?.uuid ?? ""},${m.alphaMap?.uuid ?? ""}`
			: "";
	const displacement =
		m.displacementMap && m.displacementScale !== 0
			? `${m.displacementMap.uuid},${m.displacementScale},${m.displacementBias}`
			: "";
	const planes = m.clippingPlanes;
	const clipping =
		m.clipShadows && planes && planes.length > 0
			? `${m.clipIntersection}:` +
				planes
					.map(
						(p) =>
							`${p.normal.x},${p.normal.y},${p.normal.z},${p.constant}`,
					)
					.join(";")
			: "";
	return `${side ?? depthSide(m)},${m.wireframe === true},${alpha},${displacement},${clipping}`;
}
