import {HttpClient, Logger} from "@shapediver/viewer.shared.services";
import {Pass} from "postprocessing";
import {
	Camera,
	HalfFloatType,
	Matrix4,
	NearestFilter,
	NoColorSpace,
	RepeatWrapping,
	ShaderMaterial,
	Texture,
	TextureLoader,
	Vector2,
	WebGLRenderer,
	WebGLRenderTarget,
} from "three";
import {basic as vertexShader} from "../utils/shader/basic";
import {sampleBlueNoise} from "../utils/shader/sampleBlueNoise";
import {poissionDenoise as fragmentShader} from "./shader/poissionDenoise";

const finalFragmentShader = fragmentShader.replace(
	"#include <sampleBlueNoise>",
	sampleBlueNoise,
);

type TextureDimensions = {height: number; width: number};

const defaultPoissonBlurOptions = {
	iterations: 1,
	radius: 12,
	rings: 11,
	lumaPhi: 10,
	depthPhi: 2,
	normalPhi: 3.25,
	samples: 16,
	distance: 1,
	normalTexture: null,
};

export class PoissionDenoisePass extends Pass {
	// #region Properties (11)

	public static DefaultOptions = defaultPoissonBlurOptions;
	public static blueNoiseTexture?: Texture;

	public index = 0;
	/**
	 * The size of the input texture. When it is smaller than this pass,
	 * the first step upsamples it against the full size depth.
	 */
	public inputSize = new Vector2();
	public inputTexture: Texture;
	public iterations = defaultPoissonBlurOptions.iterations;
	public radius = 12;
	public renderTargetA: WebGLRenderTarget;
	public renderTargetB: WebGLRenderTarget;
	public rings = 11;
	public samples = 16;

	// #endregion Properties (11)

	// #region Constructors (1)

	constructor(
		camera: Camera,
		inputTexture: Texture,
		depthTexture: Texture,
		options: {[key: string]: unknown} = defaultPoissonBlurOptions,
	) {
		super("PoissionBlurPass");

		if (PoissionDenoisePass.blueNoiseTexture === undefined) {
			PoissionDenoisePass.loadBlueNoiseTexture().then(() => {
				(
					this.fullscreenMaterial as ShaderMaterial
				).uniforms.blueNoiseTexture.value =
					PoissionDenoisePass.blueNoiseTexture;
			});
		}

		options = {...defaultPoissonBlurOptions, ...options};

		this.inputTexture = inputTexture;

		this.fullscreenMaterial = new ShaderMaterial({
			fragmentShader: finalFragmentShader,
			vertexShader,
			uniforms: {
				depthTexture: {value: null},
				inputTexture: {value: null},
				projectionMatrixInverse: {value: new Matrix4()},
				cameraMatrixWorld: {value: new Matrix4()},
				lumaPhi: {value: 5.0},
				depthPhi: {value: 5.0},
				normalPhi: {value: 5.0},
				distance: {value: 1.0},
				resolution: {value: new Vector2()},
				blueNoiseTexture: {value: null},
				index: {value: 0},
				blueNoiseRepeat: {value: new Vector2()},
				inputSize: {value: new Vector2()},
			},
		});

		const renderTargetOptions = {
			type: HalfFloatType,
			depthBuffer: false,
		};

		this.renderTargetA = new WebGLRenderTarget(1, 1, renderTargetOptions);
		this.renderTargetB = new WebGLRenderTarget(1, 1, renderTargetOptions);

		const {uniforms} = this.fullscreenMaterial as ShaderMaterial;

		uniforms["inputTexture"].value = this.inputTexture;
		uniforms["depthTexture"].value = depthTexture;
		uniforms["projectionMatrixInverse"].value =
			camera.projectionMatrixInverse;
		uniforms["cameraMatrixWorld"].value = camera.matrixWorld;
		uniforms["depthPhi"].value = options.depthPhi;
		uniforms["normalPhi"].value = options.normalPhi;
		uniforms["distance"].value = options.distance;

		if (options.normalTexture) {
			uniforms["normalTexture"] = {value: options.normalTexture};
		} else {
			(this.fullscreenMaterial as ShaderMaterial).defines.NORMAL_IN_RGB =
				"";
		}

		// these properties need the shader to be recompiled
		for (const prop of ["radius", "rings", "samples"]) {
			Object.defineProperty(this, prop, {
				get: () => options[prop],
				set: (value) => {
					options[prop] = value;

					this.setSize(
						this.renderTargetA.width,
						this.renderTargetA.height,
					);
				},
			});
		}
	}

	public static async loadBlueNoiseTexture() {
		const result = await HttpClient.instance.loadTexture(
			"https://viewer.shapediver.com/v3/graphics/LDR_RGBA_0.png",
		);

		if (result && result.data && result.data.blob) {
			const url = URL.createObjectURL(result.data.blob);
			new TextureLoader().load(url, (texture) => {
				URL.revokeObjectURL(url);
				PoissionDenoisePass.blueNoiseTexture = texture;
				PoissionDenoisePass.blueNoiseTexture.minFilter = NearestFilter;
				PoissionDenoisePass.blueNoiseTexture.magFilter = NearestFilter;
				PoissionDenoisePass.blueNoiseTexture.wrapS = RepeatWrapping;
				PoissionDenoisePass.blueNoiseTexture.wrapT = RepeatWrapping;
				PoissionDenoisePass.blueNoiseTexture.colorSpace = NoColorSpace;
				PoissionDenoisePass.blueNoiseTexture.needsUpdate = true;
			});
		} else if (!result) {
			Logger.instance.warn(
				"The blue noise texture could not be loaded. This may result in a suboptimal denoising quality. Retrying in 1 second...",
			);

			// if there was an issue loading the texture
			// set a timeout with 1 second to try again
			setTimeout(() => {
				this.loadBlueNoiseTexture();
			}, 1000);
		}
	}

	// #endregion Constructors (1)

	// #region Public Getters And Setters (1)

	public get texture() {
		return this.renderTargetB.texture;
	}

	// #endregion Public Getters And Setters (1)

	// #region Public Methods (4)

	public generateDenoiseSamples(
		numSamples: number,
		numRings: number,
		r: number,
		texelSize: Vector2,
	) {
		const angleStep = (2 * Math.PI * numRings) / numSamples;
		const invNumSamples = 1.0 / numSamples;
		const radiusStep = invNumSamples;
		const samples = [];
		let radius = invNumSamples;
		let angle = 0;

		for (let i = 0; i < numSamples; i++) {
			const v = new Vector2(Math.cos(angle), Math.sin(angle))
				.multiplyScalar(Math.pow(radius, 0.75))
				.multiply(texelSize)
				.multiplyScalar(r);

			if (isNaN(v.x) || v.x === Infinity || v.x === -Infinity) v.x = 0;

			if (isNaN(v.y) || v.y === Infinity || v.y === -Infinity) v.y = 0;

			samples.push(v);
			radius += radiusStep;
			angle += angleStep;
		}

		return samples;
	}

	public generatePoissonDiskConstant(poissonDisk: Vector2[]) {
		const samples = poissonDisk.length;

		let glslCode = "const vec2 poissonDisk[samples] = vec2[samples](\n";

		for (let i = 0; i < samples; i++) {
			const sample = poissonDisk[i];
			glslCode += `    vec2(${sample.x}, ${sample.y})`;

			if (i < samples - 1) {
				glslCode += ",";
			}

			glslCode += "\n";
		}

		glslCode += ");";

		return glslCode;
	}

	public render(renderer: WebGLRenderer) {
		(this.fullscreenMaterial as ShaderMaterial).uniforms.index.value = 0;

		const noiseTexture = (this.fullscreenMaterial as ShaderMaterial)
			.uniforms.blueNoiseTexture.value;
		if (
			noiseTexture !== undefined &&
			noiseTexture !== null &&
			noiseTexture instanceof Texture
		) {
			const {width, height} = noiseTexture.source
				.data as TextureDimensions;

			(
				this.fullscreenMaterial as ShaderMaterial
			).uniforms.blueNoiseRepeat.value.set(
				this.renderTargetA.width / width,
				this.renderTargetA.height / height,
			);
		}

		for (let i = 0; i < 2 * this.iterations; i++) {
			const horizontal = i % 2 === 0;

			// only the first step reads the smaller input
			const inputSize = (this.fullscreenMaterial as ShaderMaterial)
				.uniforms.inputSize.value as Vector2;
			if (i === 0) inputSize.copy(this.inputSize);
			else
				inputSize.set(
					this.renderTargetA.width,
					this.renderTargetA.height,
				);

			const inputRenderTarget = horizontal
				? this.renderTargetB
				: this.renderTargetA;
			(this.fullscreenMaterial as ShaderMaterial).uniforms[
				"inputTexture"
			].value = i === 0 ? this.inputTexture : inputRenderTarget.texture;

			const renderTarget = horizontal
				? this.renderTargetA
				: this.renderTargetB;

			renderer.setRenderTarget(renderTarget);
			renderer.render(this.scene, this.camera);

			(this.fullscreenMaterial as ShaderMaterial).uniforms.index.value =
				((this.fullscreenMaterial as ShaderMaterial).uniforms.index
					.value +
					1) %
				4;
		}
	}

	public setSize(width: number, height: number) {
		this.renderTargetA.setSize(width, height);
		this.renderTargetB.setSize(width, height);

		(
			this.fullscreenMaterial as ShaderMaterial
		).uniforms.resolution.value.set(width, height);

		const material = this.fullscreenMaterial as ShaderMaterial;
		const defines = material.defines;
		const upsample =
			this.inputSize.x > 0 &&
			(this.inputSize.x < width || this.inputSize.y < height);
		let changed = upsample !== "UPSAMPLE" in defines;
		if (upsample) defines.UPSAMPLE = "";
		else delete defines.UPSAMPLE;

		// The disk is in texels: the shader divides it by the resolution
		// uniform, so the source only depends on samples, rings and radius
		// and a new size needs no new program.
		const poissonDisk = this.generateDenoiseSamples(
			this.samples,
			this.rings,
			this.radius,
			new Vector2(1, 1),
		);

		const sampleDefine = `const int samples = ${this.samples};\n`;

		const poissonDiskConstant =
			this.generatePoissonDiskConstant(poissonDisk);

		const fragmentShader =
			sampleDefine + poissonDiskConstant + "\n" + finalFragmentShader;
		if (material.fragmentShader !== fragmentShader) {
			material.fragmentShader = fragmentShader;
			changed = true;
		}
		if (changed) material.needsUpdate = true;
	}

	// #endregion Public Methods (4)
}
