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
uniform sampler2D tGemMask;
uniform float useGemMask;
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

// SS-10796: the history is read with a Catmull-Rom filter (five bilinear reads,
// the result clamped at 0). A bilinear read of it every frame blurs the image.
// RESAMPLE: the same read enlarges the kept history to a larger target.
vec4 historyAt(vec2 uv) {
	vec2 position = uv / texelSize;
	vec2 centerPosition = floor(position - 0.5) + 0.5;
	vec2 f = position - centerPosition;
	vec2 f2 = f * f;
	vec2 f3 = f2 * f;
	vec2 w0 = -0.5 * f3 + f2 - 0.5 * f;
	vec2 w1 = 1.5 * f3 - 2.5 * f2 + 1.0;
	vec2 w2 = -1.5 * f3 + 2.0 * f2 + 0.5 * f;
	vec2 w3 = 0.5 * f3 - 0.5 * f2;
	vec2 w12 = w1 + w2;
	vec2 tc12 = texelSize * (centerPosition + w2 / w12);
	vec2 tc0 = texelSize * (centerPosition - 1.0);
	vec2 tc3 = texelSize * (centerPosition + 2.0);
	float weightSum = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
	vec4 color =
		texture2D(tHistory, vec2(tc12.x, tc0.y)) * (w12.x * w0.y) +
		texture2D(tHistory, vec2(tc0.x, tc12.y)) * (w0.x * w12.y) +
		texture2D(tHistory, vec2(tc12.x, tc12.y)) * (w12.x * w12.y) +
		texture2D(tHistory, vec2(tc3.x, tc12.y)) * (w3.x * w12.y) +
		texture2D(tHistory, vec2(tc12.x, tc3.y)) * (w12.x * w3.y);
	return max(color / weightSum, vec4(0.0));
}

void main() {
#ifdef RESAMPLE
	gl_FragColor = clamp(historyAt(vUv), vec4(0.0), vec4(vec3(60000.0), 1.0));
	return;
#endif
	vec4 frame = texture2D(tFrame, vUv);

#ifdef CROSS_FADE
	// still view: from the filtered image to the mean of the still frames
	gl_FragColor = mix(texture2D(tHistory, vUv), frame, fade);
#else
	// SS-10872: the light inside a gem moves differently from its surface, so
	// a gem pixel (alpha 0 in the mask) takes no history
	if (useGemMask > 0.5 && texture2D(tGemMask, vUv).a < 0.5) {
		gl_FragColor = vec4(clamp(frame.rgb, vec3(0.0), vec3(60000.0)), frame.a);
		return;
	}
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

	vec4 history = historyAt(historyUv);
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

/**
 * Draws or returns the gem mask of the current frame (alpha 0 on gems), or
 * null when the scene has no gems.
 */
export type GemMaskProvider = (
	renderer: THREE.WebGLRenderer,
	inputBuffer: THREE.WebGLRenderTarget,
	depthTexture: THREE.Texture | null,
	camera: THREE.Camera,
) => THREE.Texture | null;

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
 *
 * SS-10796: the history survives a switch of the render scale (the targets
 * follow the size of the frames, see {@link keepHistoryOnResize}); a canvas
 * resize drops it.
 *
 * In fade-only mode (`fadeOnly`, without the option for the filter) there is
 * no jitter and no blending: the history is a copy of the last "moving" frame,
 * which is returned as it is. The "still" frames never change the history and
 * cross-fade from it to the mean, the first one already partly.
 */
export class TemporalAntiAliasingPass extends Pass {
	// #region Properties (20)

	private readonly _copyMaterial: CopyMaterial;
	private readonly _crossFadeMaterial: THREE.ShaderMaterial;
	private readonly _lastProjection = new THREE.Matrix4();
	private readonly _lastQuaternion = new THREE.Quaternion();
	private readonly _lastPosition = new THREE.Vector3();
	private readonly _lastView = new THREE.Matrix4();
	private readonly _prevProjection = new THREE.Matrix4();
	private readonly _prevView = new THREE.Matrix4();
	private readonly _resampleMaterial: THREE.ShaderMaterial;
	private readonly _resolveMaterial: THREE.ShaderMaterial;
	private readonly _unjitteredProjection = new THREE.Matrix4();
	private readonly _unjitteredProjectionInverse = new THREE.Matrix4();

	private _aspect?: number;
	private _camera?: THREE.Camera;
	private _depthTexture: THREE.Texture | null = null;
	private _fadeFrames = 0;
	private _gemMaskProvider?: GemMaskProvider;
	private _hasHistory = false;
	private _hasLast = false;
	private _jitterIndex = 0;
	private _jittered = false;
	private _mode?: TemporalFrameMode;
	private _filtered = false;
	private _hadHistory = false;
	private _keepHistory = false;
	private _sharpenWeight = 0;
	private _swapped = false;
	private _targets?: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];

	// #endregion Properties (20)

	// #region Constructors (1)

	/**
	 * @param _meanCount the number of frames in the HDR mean of the still
	 * frames that the pass before this one holds for the current frame, 0
	 * when the frames are not averaged there
	 * @param _jumpDistance a camera move above this distance between two
	 * frames is a jump (world units)
	 * @param _fadeOnly only keep the last "moving" frame for the cross-fade
	 * after a stop (SS-10796), no filtering; needs no depth
	 */
	constructor(
		private readonly _meanCount: () => number,
		private readonly _jumpDistance: () => number,
		private readonly _fadeOnly = false,
	) {
		super("TemporalAntiAliasingPass");
		this.needsDepthTexture = !_fadeOnly;
		const uniforms = () => ({
			tFrame: {value: null},
			tHistory: {value: null},
			tDepth: {value: null},
			tGemMask: {value: null},
			useGemMask: {value: 0},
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
		this._resampleMaterial = new THREE.ShaderMaterial({
			...options,
			name: "TemporalAntiAliasingPass.Resample",
			defines: {RESAMPLE: ""},
			uniforms: uniforms(),
		});
		this._copyMaterial = new CopyMaterial();
		this.fullscreenMaterial = this._resolveMaterial;
	}

	// #endregion Constructors (1)

	// #region Public Accessors (3)

	/** Whether the pass holds a filtered image of the frames before. */
	public get hasHistory(): boolean {
		return this._hasHistory;
	}

	/**
	 * Whether the frame rendered last went through the filter (or the
	 * cross-fade), false when the pass left it alone. A "moving" frame of the
	 * fade-only mode is not filtered.
	 */
	public get filtered(): boolean {
		return this._filtered;
	}

	/**
	 * SS-10796: how much of the sharpening of the smaller frames the frame
	 * rendered last still shows: 1 for a frame that is (or keeps) the filtered
	 * image of the frames before, 1 - fade during the cross-fade to the mean,
	 * 0 when the pass left the frame alone.
	 */
	public get sharpenWeight(): number {
		return this._sharpenWeight;
	}

	set mainCamera(value: THREE.Camera) {
		this._camera = value;
	}

	// #endregion Public Accessors (3)

	// #region Public Methods (9)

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
		if (mode === "moving" && !this._fadeOnly) this.jitter(camera);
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

	/**
	 * The materials the pass switches to besides its resolve material: the
	 * enlarging of the kept history, the cross-fade and the copy. The
	 * rendering manager compiles them before the frame that needs them
	 * (SS-10519).
	 */
	public get extraMaterials(): THREE.ShaderMaterial[] {
		return [
			this._resampleMaterial,
			this._crossFadeMaterial,
			this._copyMaterial,
		];
	}

	public dispose(): void {
		this._targets?.forEach((t) => t.dispose());
		this._targets = undefined;
		this._hasHistory = false;
		// the depth texture belongs to the composer
		this._depthTexture = null;
		this._resolveMaterial.dispose();
		this._crossFadeMaterial.dispose();
		this._resampleMaterial.dispose();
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
		const fadeOnly = this._fadeOnly;
		if (
			!mode ||
			!camera ||
			(!this._depthTexture && !fadeOnly) ||
			// the mean of the still frames is shown alone
			(mode === "still" &&
				(meanCount >= this._fadeFrames || !this._hasHistory)) ||
			// fade-only: nothing to fade to without a mean
			(fadeOnly && mode === "still" && meanCount < 1)
		) {
			this._filtered = false;
			this._sharpenWeight = 0;
			this.passThrough(renderer, inputBuffer);
			return;
		}

		this._filtered = !(fadeOnly && mode === "moving");
		const sized = this.ensureTargets(inputBuffer, renderer);
		if (!sized) this._hasHistory = false;
		const [read, write] = this._targets!;

		if (meanCount >= (fadeOnly ? 1 : 2) && this._hasHistory) {
			// The mean of the still frames is faded in over the filtered
			// image, which stays as it is: frame 2 of the mean starts the
			// fade, frame fadeFrames shows the mean alone. Fade-only: frame 1
			// starts it.
			const uniforms = this._crossFadeMaterial.uniforms;
			uniforms.tFrame.value = inputBuffer.texture;
			uniforms.tHistory.value = read.texture;
			const fade = fadeOnly
				? meanCount / Math.max(1, this._fadeFrames)
				: (meanCount - 1) / Math.max(1, this._fadeFrames - 1);
			uniforms.fade.value = fade;
			// SS-10796: the sharpening fades out with the cross-fade
			this._sharpenWeight = 1 - fade;
			this.fullscreenMaterial = this._crossFadeMaterial;
			renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
			renderer.render(this.scene, this.camera);
			this._swapped = false;
			this.needsSwap = true;
			return;
		}

		// fade-only: a "still" frame never replaces the last "moving" one; the
		// history was lost to a resize, so there is nothing to fade from
		if (fadeOnly && mode === "still") {
			this._filtered = false;
			this._sharpenWeight = 0;
			this.passThrough(renderer, inputBuffer);
			return;
		}

		this._sharpenWeight = 1;
		this._hadHistory = this._hasHistory;
		if (!this._hasHistory || fadeOnly) {
			// the first frame is the filtered image (fade-only: every one)
			this.copy(renderer, inputBuffer.texture, write);
		} else {
			const uniforms = this._resolveMaterial.uniforms;
			uniforms.tFrame.value = inputBuffer.texture;
			uniforms.tHistory.value = read.texture;
			uniforms.tDepth.value = this._depthTexture;
			// SS-10872: the gem mask of this frame, none without gems
			const gemMask =
				this._gemMaskProvider?.(
					renderer,
					inputBuffer,
					this._depthTexture,
					camera,
				) ?? null;
			uniforms.tGemMask.value = gemMask;
			uniforms.useGemMask.value = gemMask ? 1 : 0;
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

		if (fadeOnly) {
			// the frame itself is the output, the copy is the history only
			this.needsSwap = false;
			if (this.renderToScreen)
				this.copy(renderer, inputBuffer.texture, null);
			return;
		}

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
		this._sharpenWeight = 0;
	}

	/**
	 * SS-10796: whether the next resize only changes the render scale. The
	 * filtered image is then resampled to the new size and kept; a canvas
	 * resize drops it. The caller sets it with every resize.
	 */
	public keepHistoryOnResize(keep: boolean): void {
		this._keepHistory = keep;
	}

	public setDepthTexture(depthTexture: THREE.Texture): void {
		this._depthTexture = depthTexture;
	}

	/**
	 * SS-10872: sets the source of the gem mask of the current frame (alpha 0
	 * on gem pixels) for the filter; it is called before each resolve. A
	 * provider that returns null switches the mask off for that frame.
	 */
	public setGemMask(provider?: GemMaskProvider): void {
		this._gemMaskProvider = provider;
	}

	public setSize(): void {
		// the targets follow the input buffer (see ensureTargets)
	}

	// #endregion Public Methods (9)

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

	/**
	 * Returns false when new targets were created and the filtered image was
	 * lost. A change of the render scale (see {@link keepHistoryOnResize})
	 * keeps it, resampled to the new size (SS-10796): bicubically when it grows,
	 * bilinearly when it shrinks.
	 */
	private ensureTargets(
		inputBuffer: THREE.WebGLRenderTarget,
		renderer: THREE.WebGLRenderer,
	): boolean {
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

		const old = this._targets;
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
		const keep =
			old !== undefined &&
			this._hasHistory &&
			this._keepHistory &&
			old[0].texture.type === type &&
			old[0].texture.colorSpace === colorSpace;
		if (keep) {
			if (width > old[0].width || height > old[0].height) {
				// enlarged (the stop): the same bicubic read as in the filter,
				// a bilinear one would soften the image
				const uniforms = this._resampleMaterial.uniforms;
				uniforms.tHistory.value = old[0].texture;
				uniforms.texelSize.value.set(
					1 / old[0].width,
					1 / old[0].height,
				);
				this.fullscreenMaterial = this._resampleMaterial;
				renderer.setRenderTarget(this._targets[0]);
				renderer.render(this.scene, this.camera);
				uniforms.tHistory.value = null;
			} else this.copy(renderer, old[0].texture, this._targets[0]);
		}
		old?.forEach((t) => t.dispose());
		return keep;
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
