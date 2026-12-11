import * as THREE from "three";
import {sceneOwner} from "../../sceneTree/SceneCacheGuard";
import {buildNormalPassList} from "./NormalPassList";
import {RenderPass} from "./RenderPass";

/** A gem fragment farther than this share behind the scene depth is hidden. */
const DEPTH_TOLERANCE = 0.001;

/**
 * SS-10872: draws a mask of the pixels covered by gems, for the temporal
 * filter of a moving camera when no ambient occlusion normal pass holds one.
 * The mask has alpha 0 on gems and 1 elsewhere, the convention of the normal
 * target. The gems are the list of the ambient occlusion mask
 * ({@link RenderPass.renderGemMask}); a gem behind the scene depth of the
 * frame is left out, as the depth test of the normal pass does.
 */
export class GemMaskPass {
	private readonly _material: THREE.MeshBasicMaterial;
	private readonly _renderPass: RenderPass;
	private readonly _target: THREE.WebGLRenderTarget;
	private readonly _uniforms = {
		sdvMaskDepth: {value: null as THREE.Texture | null},
		sdvMaskSize: {value: new THREE.Vector2(1, 1)},
		/** near, far and 1 for an orthographic camera */
		sdvMaskCamera: {value: new THREE.Vector3(0.1, 1, 0)},
	};

	constructor() {
		const scene = new THREE.Scene();
		this._renderPass = new RenderPass(scene, new THREE.PerspectiveCamera());
		this._renderPass.collectGems = true;
		this._target = new THREE.WebGLRenderTarget(1, 1, {
			type: THREE.UnsignedByteType,
			format: THREE.RGBAFormat,
			minFilter: THREE.NearestFilter,
			magFilter: THREE.NearestFilter,
			depthBuffer: false,
			stencilBuffer: false,
			generateMipmaps: false,
		});
		this._target.texture.name = "GemMaskPass.Target";
		// alpha 0 needs no blending and no opacity (see NormalPass)
		this._material = new THREE.MeshBasicMaterial({
			opacity: 0,
			blending: THREE.NoBlending,
			depthTest: false,
			depthWrite: false,
			toneMapped: false,
		});
		this._material.name = "GemMaskPass.Material";
		this._material.onBeforeCompile = (shader) => {
			Object.assign(shader.uniforms, this._uniforms);
			shader.fragmentShader = shader.fragmentShader
				.replace(
					"void main() {",
					/* glsl */ `
#include <packing>
uniform sampler2D sdvMaskDepth;
uniform vec2 sdvMaskSize;
uniform vec3 sdvMaskCamera;

void main() {`,
				)
				.replace(
					"#include <clipping_planes_fragment>",
					/* glsl */ `#include <clipping_planes_fragment>
	{
		// a gem behind what the scene depth holds is not seen
		float sceneDepth = texture2D(sdvMaskDepth, gl_FragCoord.xy / sdvMaskSize).r;
		float sceneZ = sdvMaskCamera.z > 0.5
			? orthographicDepthToViewZ(sceneDepth, sdvMaskCamera.x, sdvMaskCamera.y)
			: perspectiveDepthToViewZ(sceneDepth, sdvMaskCamera.x, sdvMaskCamera.y);
		float gemZ = sdvMaskCamera.z > 0.5
			? orthographicDepthToViewZ(gl_FragCoord.z, sdvMaskCamera.x, sdvMaskCamera.y)
			: perspectiveDepthToViewZ(gl_FragCoord.z, sdvMaskCamera.x, sdvMaskCamera.y);
		if (-gemZ > -sceneZ * (1.0 + ${DEPTH_TOLERANCE.toFixed(3)})) discard;
	}`,
				);
		};
		this._material.customProgramCacheKey = () => "sdvGemMask";
	}

	/**
	 * The gems of the scene with the mask material, for a compile before the
	 * first frame (SS-10519). Walks the scene itself.
	 */
	public compileDraws(scene: THREE.Scene): {
		meshes: Map<THREE.Mesh, THREE.Material>;
		gems: Set<THREE.Mesh>;
		gemMaterial: THREE.Material;
	} {
		const cut = sceneOwner(scene)?.renderListCut ?? false;
		const {list} = buildNormalPassList(scene, cut, true);
		return {
			meshes: new Map(),
			gems: new Set(list.gems),
			gemMaterial: this._material,
		};
	}

	public dispose(): void {
		this._material.dispose();
		this._target.dispose();
		this._renderPass.dispose();
		this._uniforms.sdvMaskDepth.value = null;
	}

	/**
	 * Draws the mask of the current frame at the size of `inputBuffer`.
	 *
	 * @returns the mask, or null when the scene has no gems
	 */
	public render(
		renderer: THREE.WebGLRenderer,
		scene: THREE.Scene,
		camera: THREE.Camera,
		inputBuffer: THREE.WebGLRenderTarget,
		depthTexture: THREE.Texture | null,
	): THREE.Texture | null {
		if (!depthTexture) return null;
		this._renderPass.mainScene = scene;
		this._renderPass.mainCamera = camera;
		// no clear and no target for a scene without gems
		if (!this._renderPass.hasGems()) return null;
		const {width, height} = inputBuffer;
		if (this._target.width !== width || this._target.height !== height)
			this._target.setSize(width, height);
		const viewCamera = camera as
			| THREE.PerspectiveCamera
			| THREE.OrthographicCamera;
		this._uniforms.sdvMaskDepth.value = depthTexture;
		this._uniforms.sdvMaskSize.value.set(width, height);
		this._uniforms.sdvMaskCamera.value.set(
			viewCamera.near,
			viewCamera.far,
			(viewCamera as THREE.OrthographicCamera).isOrthographicCamera
				? 1
				: 0,
		);

		const previousTarget = renderer.getRenderTarget();
		const face = renderer.getActiveCubeFace();
		const level = renderer.getActiveMipmapLevel();
		const clearColor = renderer.getClearColor(new THREE.Color());
		const clearAlpha = renderer.getClearAlpha();
		try {
			// alpha 1 everywhere, alpha 0 on the gems
			renderer.setRenderTarget(this._target);
			renderer.setClearColor(0xffffff, 1);
			renderer.clear(true, false, false);
			const drew = this._renderPass.renderGemMask(
				renderer,
				this._material,
				this._target,
			);
			return drew ? this._target.texture : null;
		} finally {
			renderer.setClearColor(clearColor, clearAlpha);
			renderer.setRenderTarget(previousTarget, face, level);
		}
	}
}
