import {CopyMaterial, Pass} from "postprocessing";
import * as THREE from "three";

const vertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = position.xy * 0.5 + 0.5;
	gl_Position = vec4(position.xy, 1.0, 1.0);
}
`;

const resolveFragmentShader = /* glsl */ `
uniform sampler2D tFrame;
uniform sampler2D tHistory;
uniform sampler2D tDepth;
uniform mat4 historyClipFromClip;
uniform vec2 texelSize;
uniform float frameWeight;
uniform float fade;
varying vec2 vUv;

// The neighbourhood clamp works in a compressed range, so one highlight far
// above white does not widen the range of its neighbours to everything.
vec4 compress(vec4 c) {
	// an infinite highlight would turn the stored image into NaN
	c.rgb = clamp(c.rgb, vec3(0.0), vec3(60000.0));
	return vec4(c.rgb / (1.0 + max(c.r, max(c.g, c.b))), c.a);
}

vec4 expand(vec4 c) {
	return vec4(c.rgb / max(1.0 - max(c.r, max(c.g, c.b)), 1e-4), c.a);
}

void main() {
	vec4 frame = texture2D(tFrame, vUv);

#ifdef CROSS_FADE
	// still view: from the filtered image to the mean of the still frames
	gl_FragColor = mix(texture2D(tHistory, vUv), frame, fade);
#else
	// where this pixel was in the previous frame
	float depth = texture2D(tDepth, vUv).r;
	vec4 clip = historyClipFromClip * vec4(vec3(vUv, depth) * 2.0 - 1.0, 1.0);
	vec2 historyUv = clip.xy / clip.w * 0.5 + 0.5;
	if (clip.w <= 0.0 || any(lessThan(historyUv, vec2(0.0))) || any(greaterThan(historyUv, vec2(1.0)))) {
		gl_FragColor = frame;
		return;
	}

	// the colours around the pixel in this frame: a previous colour outside
	// of them belongs to something else (it was uncovered or it changed)
	vec4 current = compress(frame);
	vec4 lower = current;
	vec4 upper = current;
	for (int y = -1; y <= 1; y++) {
		for (int x = -1; x <= 1; x++) {
			if (x == 0 && y == 0) continue;
			vec4 neighbour = compress(texture2D(tFrame, vUv + vec2(float(x), float(y)) * texelSize));
			lower = min(lower, neighbour);
			upper = max(upper, neighbour);
		}
	}

	vec4 history = texture2D(tHistory, historyUv);
	history.rgb = clamp(history.rgb, vec3(0.0), vec3(60000.0));
	vec4 compressed = compress(history);
	vec4 clamped = clamp(compressed, lower, upper);
	// expand() cannot give back values far above white exactly: a history
	// inside the range is kept as it is
	if (any(notEqual(clamped, compressed))) history = expand(clamped);
	// SS-10765: blended in linear HDR. A mean in the compressed range pulls a
	// small glint that the jitter hits in some frames only far below its mean
	// light, so the bloom was weaker while moving and grew back after a stop.
	frame.rgb = clamp(frame.rgb, vec3(0.0), vec3(60000.0));
	gl_FragColor = mix(history, frame, frameWeight);
#endif
}
`;

/** How a frame of the render loop goes through the filter. */
export type TemporalFrameMode = "moving" | "still";

/** The share of the new frame in the filtered image. */
const FRAME_WEIGHT = 0.1;
/** The jitter repeats after this many frames. */
const JITTER_FRAMES = 8;
/** A camera turn above this angle between two frames is a jump (radians). */
const JUMP_ANGLE = Math.PI / 6;

/**
 * Temporal anti-aliasing for the frames drawn while the camera moves
 * (SS-10744).
 *
 * A "moving" frame is rendered with a sub-pixel jitter and blended with the
 * filtered image of the frames before it. That image is read where each pixel
 * was in the previous frame, found through the depth and the previous camera,
 * so a static scene stays sharp under a moving camera. A previous colour
 * outside the colours around the pixel in the new frame is clamped to them.
 * Noise that changes per frame (reflections, ambient occlusion) and edge
 * crawl are averaged over time.
 *
 * A "still" frame is drawn after the camera stopped. While the HDR mean of the
 * still frames (see HdrAccumulationPass, the pass before this one) holds one
 * frame, it is filtered like a moving frame, without a jitter of its own. From
 * the second frame on the pass shows a cross-fade from the filtered image to
 * the mean, and from `fadeFrames` frames on it leaves the mean alone: the
 * settled image is the one drawn without this pass.
 *
 * Inactive (outside {@link begin} and {@link end}) the pass leaves the buffers
 * alone. The scene itself must not move: the caller drops the history with
 * {@link reset} for frames it does not filter.
 */
export class TemporalAntiAliasingPass extends Pass {
	// #region Properties (17)

	private readonly _copyMaterial: CopyMaterial;
	private readonly _crossFadeMaterial: THREE.ShaderMaterial;
	private readonly _lastProjection = new THREE.Matrix4();
	private readonly _lastQuaternion = new THREE.Quaternion();
	private readonly _lastPosition = new THREE.Vector3();
	private readonly _lastView = new THREE.Matrix4();
	private readonly _prevProjection = new THREE.Matrix4();
	private readonly _prevView = new THREE.Matrix4();
	private readonly _resolveMaterial: THREE.ShaderMaterial;
	private readonly _unjitteredProjection = new THREE.Matrix4();
	private readonly _unjitteredProjectionInverse = new THREE.Matrix4();

	private _aspect?: number;
	private _camera?: THREE.Camera;
	private _depthTexture: THREE.Texture | null = null;
	private _fadeFrames = 0;
	private _hasHistory = false;
	private _hasLast = false;
	private _jitterIndex = 0;
	private _jittered = false;
	private _mode?: TemporalFrameMode;
	private _filtered = false;
	private _hadHistory = false;
	private _swapped = false;
	private _targets?: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];

	// #endregion Properties (17)

	// #region Constructors (1)

	/**
	 * @param _meanCount the number of frames in the HDR mean of the still
	 * frames that the pass before this one holds for the current frame, 0
	 * when the frames are not averaged there
	 * @param _jumpDistance a camera move above this distance between two
	 * frames is a jump (world units)
	 */
	constructor(
		private readonly _meanCount: () => number,
		private readonly _jumpDistance: () => number,
	) {
		super("TemporalAntiAliasingPass");
		this.needsDepthTexture = true;
		const uniforms = () => ({
			tFrame: {value: null},
			tHistory: {value: null},
			tDepth: {value: null},
			historyClipFromClip: {value: new THREE.Matrix4()},
			texelSize: {value: new THREE.Vector2()},
			frameWeight: {value: FRAME_WEIGHT},
			fade: {value: 1},
		});
		const options = {
			vertexShader,
			fragmentShader: resolveFragmentShader,
			blending: THREE.NoBlending,
			depthTest: false,
			depthWrite: false,
			toneMapped: false,
		};
		this._resolveMaterial = new THREE.ShaderMaterial({
			...options,
			name: "TemporalAntiAliasingPass.Resolve",
			uniforms: uniforms(),
		});
		this._crossFadeMaterial = new THREE.ShaderMaterial({
			...options,
			name: "TemporalAntiAliasingPass.CrossFade",
			defines: {CROSS_FADE: ""},
			uniforms: uniforms(),
		});
		this._copyMaterial = new CopyMaterial();
		this.fullscreenMaterial = this._resolveMaterial;
	}

	// #endregion Constructors (1)

	// #region Public Accessors (2)

	/** Whether the pass holds a filtered image of the frames before. */
	public get hasHistory(): boolean {
		return this._hasHistory;
	}

	/**
	 * Whether the frame rendered last went through the filter (or the
	 * cross-fade), false when the pass left it alone.
	 */
	public get filtered(): boolean {
		return this._filtered;
	}

	set mainCamera(value: THREE.Camera) {
		this._camera = value;
	}

	// #endregion Public Accessors (2)

	// #region Public Methods (8)

	/**
	 * Filters the frames rendered from now on, until {@link end}. A "moving"
	 * frame jitters the camera; call {@link end} after drawing to remove the
	 * jitter. Call it before another jitter is applied to the camera.
	 *
	 * @param fadeFrames "still": the number of frames in the mean of the still
	 * frames from which the mean is shown alone
	 */
	public begin(
		camera: THREE.Camera,
		mode: TemporalFrameMode,
		fadeFrames = 0,
	): void {
		this._mode = mode;
		this._fadeFrames = fadeFrames;
		this._swapped = false;
		// the frame rendered last is now the previous one
		if (this._hasLast) {
			this._prevProjection.copy(this._lastProjection);
			this._prevView.copy(this._lastView);
			// a jump of the camera: nothing of the image before applies
			camera.updateMatrixWorld();
			const position = new THREE.Vector3();
			const quaternion = new THREE.Quaternion();
			camera.matrixWorld.decompose(
				position,
				quaternion,
				new THREE.Vector3(),
			);
			const jumpDistance = this._jumpDistance();
			if (
				quaternion.angleTo(this._lastQuaternion) > JUMP_ANGLE ||
				(jumpDistance > 0 &&
					position.distanceTo(this._lastPosition) > jumpDistance)
			)
				this._hasHistory = false;
		} else {
			this._hasHistory = false;
		}
		this._unjitteredProjection.copy(camera.projectionMatrix);
		if (mode === "moving") this.jitter(camera);
	}

	/**
	 * Takes the last rendered frame out of the filtered image again, for a
	 * frame that is drawn a second time (the reflections had no previous
	 * frame).
	 */
	public discardLastFrame(): void {
		if (!this._swapped || !this._targets) return;
		this._targets = [this._targets[1], this._targets[0]];
		this._swapped = false;
		// the image before that frame, or none
		this._hasHistory = this._hadHistory;
	}

	public dispose(): void {
		this._targets?.forEach((t) => t.dispose());
		this._targets = undefined;
		this._hasHistory = false;
		// the depth texture belongs to the composer
		this._depthTexture = null;
		this._resolveMaterial.dispose();
		this._crossFadeMaterial.dispose();
		this._copyMaterial.dispose();
		super.dispose();
	}

	/** Stops filtering and removes the jitter of {@link begin}. */
	public end(camera: THREE.Camera): void {
		this._mode = undefined;
		if (!this._jittered) return;
		this._jittered = false;
		const viewCamera = camera as
			| THREE.PerspectiveCamera
			| THREE.OrthographicCamera;
		viewCamera.clearViewOffset();
		if (this._aspect !== undefined) {
			(viewCamera as THREE.PerspectiveCamera).aspect = this._aspect;
			viewCamera.updateProjectionMatrix();
		}
		this._aspect = undefined;
	}

	public render(
		renderer: THREE.WebGLRenderer,
		inputBuffer: THREE.WebGLRenderTarget,
		outputBuffer: THREE.WebGLRenderTarget,
	): void {
		const camera = this._camera;
		const mode = this._mode;
		const meanCount = mode === "still" ? this._meanCount() : 0;
		if (
			!mode ||
			!camera ||
			!this._depthTexture ||
			// the mean of the still frames is shown alone
			(mode === "still" &&
				(meanCount >= this._fadeFrames || !this._hasHistory))
		) {
			this._filtered = false;
			this.passThrough(renderer, inputBuffer);
			return;
		}

		this._filtered = true;
		const sized = this.ensureTargets(inputBuffer);
		if (!sized) this._hasHistory = false;
		const [read, write] = this._targets!;

		if (meanCount >= 2 && this._hasHistory) {
			// The mean of the still frames is faded in over the filtered
			// image, which stays as it is: frame 2 of the mean starts the
			// fade, frame fadeFrames shows the mean alone.
			const uniforms = this._crossFadeMaterial.uniforms;
			uniforms.tFrame.value = inputBuffer.texture;
			uniforms.tHistory.value = read.texture;
			uniforms.fade.value =
				(meanCount - 1) / Math.max(1, this._fadeFrames - 1);
			this.fullscreenMaterial = this._crossFadeMaterial;
			renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
			renderer.render(this.scene, this.camera);
			this._swapped = false;
			this.needsSwap = true;
			return;
		}

		this._hadHistory = this._hasHistory;
		if (!this._hasHistory) {
			// the first frame is the filtered image
			this.copy(renderer, inputBuffer.texture, write);
		} else {
			const uniforms = this._resolveMaterial.uniforms;
			uniforms.tFrame.value = inputBuffer.texture;
			uniforms.tHistory.value = read.texture;
			uniforms.tDepth.value = this._depthTexture;
			uniforms.texelSize.value.set(
				1 / inputBuffer.width,
				1 / inputBuffer.height,
			);
			// the frame was rendered with the jittered projection, the
			// filtered image belongs to the camera without a jitter: the
			// pixel is unprojected without the jitter, or a still camera
			// would read the history shifted by the jitter
			camera.updateMatrixWorld();
			(uniforms.historyClipFromClip.value as THREE.Matrix4)
				.multiplyMatrices(this._prevProjection, this._prevView)
				.multiply(camera.matrixWorld)
				.multiply(
					this._unjitteredProjectionInverse
						.copy(this._unjitteredProjection)
						.invert(),
				);
			this.fullscreenMaterial = this._resolveMaterial;
			renderer.setRenderTarget(write);
			renderer.render(this.scene, this.camera);
		}
		this._targets = [write, read];
		this._swapped = true;
		this._hasHistory = true;

		// the camera of this frame, for the next one
		this._lastProjection.copy(this._unjitteredProjection);
		this._lastView.copy(camera.matrixWorldInverse);
		camera.matrixWorld.decompose(
			this._lastPosition,
			this._lastQuaternion,
			new THREE.Vector3(),
		);
		this._hasLast = true;

		this.needsSwap = true;
		this.copy(
			renderer,
			write.texture,
			this.renderToScreen ? null : outputBuffer,
		);
	}

	/** Forgets the filtered image: the next frame starts a new one. */
	public reset(): void {
		this._hasHistory = false;
		this._hasLast = false;
	}

	public setDepthTexture(depthTexture: THREE.Texture): void {
		this._depthTexture = depthTexture;
	}

	public setSize(): void {
		// the targets follow the input buffer, a new size starts a new image
	}

	// #endregion Public Methods (8)

	// #region Private Methods (4)

	private copy(
		renderer: THREE.WebGLRenderer,
		texture: THREE.Texture,
		target: THREE.WebGLRenderTarget | null,
	): void {
		this._copyMaterial.inputBuffer = texture;
		this.fullscreenMaterial = this._copyMaterial;
		renderer.setRenderTarget(target);
		renderer.render(this.scene, this.camera);
	}

	/** Returns false when new targets were created. */
	private ensureTargets(inputBuffer: THREE.WebGLRenderTarget): boolean {
		const {width, height} = inputBuffer;
		const type = inputBuffer.texture.type;
		const colorSpace = inputBuffer.texture.colorSpace;
		if (
			this._targets &&
			this._targets[0].width === width &&
			this._targets[0].height === height &&
			this._targets[0].texture.type === type &&
			this._targets[0].texture.colorSpace === colorSpace
		)
			return true;

		this._targets?.forEach((t) => t.dispose());
		const create = (i: number) => {
			const target = new THREE.WebGLRenderTarget(width, height, {
				type,
				depthBuffer: false,
				stencilBuffer: false,
				// the previous image is read between its pixels
				minFilter: THREE.LinearFilter,
				magFilter: THREE.LinearFilter,
				generateMipmaps: false,
			});
			// an 8-bit composer buffer stores sRGB, keep the same precision
			target.texture.colorSpace = colorSpace;
			target.texture.name = `TemporalAntiAliasingPass.History${i}`;
			return target;
		};
		this._targets = [create(0), create(1)];
		return false;
	}

	/** Moves the projection by a part of a pixel, another one per frame. */
	private jitter(camera: THREE.Camera): void {
		const viewCamera = camera as
			| THREE.PerspectiveCamera
			| THREE.OrthographicCamera;
		const size = this._targets
			? new THREE.Vector2(this._targets[0].width, this._targets[0].height)
			: undefined;
		// no size before the first frame, and a view offset may be in use
		if (!size || !viewCamera.setViewOffset || viewCamera.view?.enabled)
			return;

		this._jitterIndex = (this._jitterIndex % JITTER_FRAMES) + 1;
		// Halton (2, 3), centred on the pixel
		const x = halton(this._jitterIndex, 2) - 0.5;
		const y = halton(this._jitterIndex, 3) - 0.5;
		// setViewOffset replaces the aspect of a perspective camera with the
		// ratio of the size, and clearViewOffset does not restore it
		const perspective = viewCamera as THREE.PerspectiveCamera;
		this._aspect = perspective.isPerspectiveCamera
			? perspective.aspect
			: undefined;
		viewCamera.setViewOffset(size.x, size.y, x, y, size.x, size.y);
		if (this._aspect !== undefined) {
			perspective.aspect = this._aspect;
			perspective.updateProjectionMatrix();
		}
		this._jittered = true;
	}

	private passThrough(
		renderer: THREE.WebGLRenderer,
		inputBuffer: THREE.WebGLRenderTarget,
	): void {
		// keep the buffers, unless this is the pass that shows the image
		this.needsSwap = false;
		// this frame added nothing that could be taken out again
		this._swapped = false;
		if (this.renderToScreen) this.copy(renderer, inputBuffer.texture, null);
	}

	// #endregion Private Methods (4)
}

/** Element `index` (1-based) of the Halton sequence of `base`, in [0, 1). */
export const halton = (index: number, base: number): number => {
	let result = 0;
	let fraction = 1 / base;
	let i = index;
	while (i > 0) {
		result += fraction * (i % base);
		i = Math.floor(i / base);
		fraction /= base;
	}
	return result;
};
