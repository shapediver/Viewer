import {
	type ICamera,
	OrthographicCamera,
	PerspectiveCamera,
} from "@shapediver/viewer.rendering-engine.camera-engine";
import {
	AbstractLight,
	DirectionalLight,
	type ILight,
	PointLight,
	SpotLight,
} from "@shapediver/viewer.rendering-engine.light-engine";
import {
	AnimationData,
	CustomData,
	InstanceData,
	type ITreeNode,
	TreeNode,
} from "@shapediver/viewer.shared.node-tree";
import {
	EventEngine,
	EVENTTYPE,
	HttpClient,
	type HttpResponse,
	LoadingProgressReporter,
	Logger,
	PerformanceEvaluator,
	ShapeDiverViewerDataProcessingError,
	UuidGenerator,
} from "@shapediver/viewer.shared.services";
import {
	type Color,
	type IAnimationTrack,
	type IGLTF_v2,
	type ITaskEvent,
	LOADING_PHASE,
	TASK_TYPE,
} from "@shapediver/viewer.shared.types";
import {mat4, vec3, vec4} from "gl-matrix";

import {
	getDracoDecoder,
	type IDecodedDracoPrimitive,
} from "./draco/DracoWorkerDecoder";
import {AccessorLoader} from "./loaders/AccessorLoader";
import {BufferLoader} from "./loaders/BufferLoader";
import {BufferViewLoader} from "./loaders/BufferViewLoader";
import {GeometryLoader} from "./loaders/GeometryLoader";
import {MaterialLoader} from "./loaders/MaterialLoader";
import {TextureLoader} from "./loaders/TextureLoader";
import {TimeSlicer} from "./yieldToEventLoop";

export enum GLTF_EXTENSIONS {
	KHR_BINARY_GLTF = "KHR_binary_glTF",
	KHR_DRACO_MESH_COMPRESSION = "KHR_draco_mesh_compression",
	KHR_LIGHTS_PUNCTUAL = "KHR_lights_punctual",
	KHR_MATERIALS_CLEARCOAT = "KHR_materials_clearcoat",
	KHR_MATERIALS_IOR = "KHR_materials_ior",
	KHR_MATERIALS_PBRSPECULARGLOSSINESS = "KHR_materials_pbrSpecularGlossiness",
	KHR_MATERIALS_SHEEN = "KHR_materials_sheen",
	KHR_MATERIALS_SPECULAR = "KHR_materials_specular",
	KHR_MATERIALS_TRANSMISSION = "KHR_materials_transmission",
	KHR_MATERIALS_UNLIT = "KHR_materials_unlit",
	KHR_MATERIALS_VARIANTS = "KHR_materials_variants",
	KHR_MATERIALS_VOLUME = "KHR_materials_volume",
	KHR_MESH_QUANTIZATION = "KHR_mesh_quantization",
	KHR_TEXTURE_TRANSFORM = "KHR_texture_transform",
	SHAPEDIVER_MATERIALS_PRESET = "SHAPEDIVER_materials_preset",
	EXT_MESH_GPU_INSTANCING = "EXT_mesh_gpu_instancing",
}

export class GLTFLoader {
	// #region Properties (22)

	private readonly BINARY_EXTENSION_HEADER_LENGTH = 20;
	private readonly _eventEngine: EventEngine = EventEngine.instance;
	private readonly _globalTransformation = mat4.fromValues(
		1,
		0,
		0,
		0,
		0,
		0,
		1,
		0,
		0,
		-1,
		0,
		0,
		0,
		0,
		0,
		1,
	);
	private readonly _httpClient: HttpClient = HttpClient.instance;
	private readonly _logger: Logger = Logger.instance;
	private readonly _performanceEvaluator = PerformanceEvaluator.instance;
	/** Node conversion yields to the browser after each slice. */
	private readonly _timeSlicer = new TimeSlicer();
	private readonly _uuidGenerator: UuidGenerator = UuidGenerator.instance;
	private readonly _matrixPool: mat4[] = [];
	private readonly _vec3Pool: vec3[] = [];
	private readonly _vec4Pool: vec4[] = [];

	private _accessorLoader!: AccessorLoader;
	private _baseUri: string | undefined;
	private _body: ArrayBuffer | undefined;
	private _bufferLoader!: BufferLoader;
	private _bufferViewLoader!: BufferViewLoader;
	private _content!: IGLTF_v2;
	private _eventId: string = "";
	private _geometryLoader!: GeometryLoader;
	private _materialLoader!: MaterialLoader;
	private _nodes: {
		[key: number]: ITreeNode;
	} = {};
	private _geometryDone = 0;
	private _geometryTotal = 0;
	private _numberOfConvertedNodes = 0;
	private _numberOfNodes = 0;
	private _sceneDone = 0;
	private _progressSessionId?: string;
	private _sceneTotal = 0;
	private _textureLoader!: TextureLoader;
	private _urlHash?: number;

	// #endregion Properties (22)

	// #region Public Methods (2)

	public async load(
		content: IGLTF_v2,
		gltfBinary?: ArrayBuffer,
		gltfHeader?: {
			magic: string;
			version: number;
			length: number;
			contentLength: number;
			contentFormat: number;
		},
		baseUri?: string,
		taskEventId?: string,
		urlHash?: number,
		sessionId?: string,
		gpuInstancingEnabled?: boolean,
	): Promise<ITreeNode> {
		// SS-10802: loading progress, the counts of the phases are completed on every path
		this._geometryTotal = 0;
		this._geometryDone = 0;
		this._progressSessionId = sessionId;
		this._sceneDone = 0;
		this._sceneTotal = content.nodes ? content.nodes.length : 0;
		LoadingProgressReporter.instance.addTotal(
			LOADING_PHASE.SCENE,
			this._sceneTotal,
			sessionId,
		);
		try {
			return await this.loadInternal(
				content,
				gltfBinary,
				gltfHeader,
				baseUri,
				taskEventId,
				urlHash,
				sessionId,
				gpuInstancingEnabled,
			);
		} finally {
			this.addGeometryDone(this._geometryTotal - this._geometryDone);
			LoadingProgressReporter.instance.addDone(
				LOADING_PHASE.SCENE,
				this._sceneTotal > this._sceneDone
					? this._sceneTotal - this._sceneDone
					: 0,
				sessionId,
			);
			this._sceneDone = this._sceneTotal;
		}
	}

	private async loadInternal(
		content: IGLTF_v2,
		gltfBinary?: ArrayBuffer,
		gltfHeader?: {
			magic: string;
			version: number;
			length: number;
			contentLength: number;
			contentFormat: number;
		},
		baseUri?: string,
		taskEventId?: string,
		urlHash?: number,
		sessionId?: string,
		gpuInstancingEnabled?: boolean,
	): Promise<ITreeNode> {
		this._eventId = taskEventId || this._uuidGenerator.create();
		this._urlHash = urlHash;
		const eventStart: ITaskEvent = {
			type: TASK_TYPE.GLTF_CONTENT_LOADING,
			id: this._eventId,
			progress: 0,
			status: "Starting glTF 2.0 loading.",
		};
		this._eventEngine.emitEvent(EVENTTYPE.TASK.TASK_START, eventStart);

		this._numberOfConvertedNodes = 0;
		this._numberOfNodes = content.nodes ? content.nodes.length : 0;

		this._baseUri = baseUri;
		let bodyRange: {byteOffset: number; byteLength: number} | undefined;
		if (gltfBinary && gltfHeader) {
			const byteOffset =
				this.BINARY_EXTENSION_HEADER_LENGTH +
				gltfHeader.contentLength +
				8;
			const byteLength = Math.max(0, gltfHeader.length - byteOffset);
			if (byteOffset % 4 === 0) {
				// Views read the BIN chunk inside the file, without a copy.
				this._body = gltfBinary;
				bodyRange = {byteOffset, byteLength};
			} else {
				// A JSON chunk without its 4-byte padding: typed arrays need
				// aligned offsets, so copy the body out as before.
				this._body = gltfBinary.slice(byteOffset, gltfHeader.length);
			}
		}
		this._content = content;

		this.validateVersionAndExtensions();

		this._bufferLoader = new BufferLoader(
			this._content,
			this._body,
			this._baseUri,
			bodyRange,
		);
		const imageBufferViewIds = new Set(
			this._content.images
				?.map((image) => image.bufferView)
				.filter((bufferView): bufferView is number =>
					Number.isInteger(bufferView),
				),
		);
		const textureOnlyBufferIds = new Set<number>();
		for (const bufferViewId of imageBufferViewIds) {
			const bufferId = this._content.bufferViews?.[bufferViewId]?.buffer;
			if (bufferId !== undefined) textureOnlyBufferIds.add(bufferId);
		}
		const bufferViews = this._content.bufferViews || [];
		for (let i = 0; i < bufferViews.length; i++) {
			if (imageBufferViewIds.has(i)) continue;
			const bufferId = bufferViews[i]?.buffer;
			if (bufferId !== undefined) textureOnlyBufferIds.delete(bufferId);
		}
		const bufferLoadPromise = this._bufferLoader.load(textureOnlyBufferIds);

		// Wait for buffers, then parallelize texture and material loading
		await bufferLoadPromise;
		this._bufferViewLoader = new BufferViewLoader(
			this._content,
			this._bufferLoader,
		);
		this._bufferViewLoader.load(imageBufferViewIds);

		// Draco decodes in a worker while textures and accessors load.
		const dracoPromise = this.decodeDraco();
		// Do not leave a rejection unobserved while the other loaders run.
		dracoPromise.catch(() => undefined);

		this._accessorLoader = new AccessorLoader(
			this._content,
			this._bufferViewLoader,
		);
		// SS-10802: accessors are reported in bulk after they are loaded
		const accessorCount = this._content.accessors?.length ?? 0;
		this.addGeometryTotal(accessorCount);
		await this._accessorLoader.load(this._timeSlicer);
		this.addGeometryDone(accessorCount);

		this._textureLoader = new TextureLoader(
			this._content,
			this._bufferViewLoader,
			this._baseUri,
			sessionId,
		);
		// SS-10802: textures are reported when each of them settles
		this.addGeometryTotal(this._content.textures?.length ?? 0);
		await this._textureLoader.load(() => this.addGeometryDone(1));

		this._materialLoader = new MaterialLoader(
			this._content,
			this._textureLoader,
		);
		await this._materialLoader.load();
		const dracoPrimitives = await dracoPromise;
		this._geometryLoader = new GeometryLoader(
			this._content,
			this._accessorLoader,
			this._materialLoader,
			dracoPrimitives,
			this._urlHash,
			gpuInstancingEnabled === true,
		);

		const eventProgressInit: ITaskEvent = {
			type: TASK_TYPE.GLTF_CONTENT_LOADING,
			id: this._eventId,
			progress: 0.1,
			status: "Initial logic of glTF loading.",
		};
		this._eventEngine.emitEvent(
			EVENTTYPE.TASK.TASK_PROCESS,
			eventProgressInit,
		);

		const node = await this.loadScene();

		if (
			this._content.extensions &&
			this._content.extensions[GLTF_EXTENSIONS.KHR_MATERIALS_VARIANTS]
		) {
			const variants =
				this._content.extensions[GLTF_EXTENSIONS.KHR_MATERIALS_VARIANTS]
					.variants;
			for (let i = 0; i < variants.length; i++)
				this._geometryLoader.materialVariantsData.variants.push(
					variants[i].name,
				);
			this._geometryLoader.materialVariantsData.variantIndex = 0;
			node.data.push(this._geometryLoader.materialVariantsData);
		}

		if (this._content.animations)
			for (let i = 0; i < this._content.animations?.length; i++)
				node.data.push(this.loadAnimation(i));

		const eventEnd: ITaskEvent = {
			type: TASK_TYPE.GLTF_CONTENT_LOADING,
			id: this._eventId,
			progress: 1,
			status: "GlTF loading complete.",
		};
		this._eventEngine.emitEvent(EVENTTYPE.TASK.TASK_END, eventEnd);

		return node;
	}

	public async loadWithUrl(url?: string | undefined): Promise<ITreeNode> {
		this._performanceEvaluator.startSection("gltfProcessing." + url);

		this._performanceEvaluator.startSection("loadGltf." + url);
		const response = (await this._httpClient.get(url!, {
			responseType: "arraybuffer",
		})) as HttpResponse<ArrayBuffer>;
		this._performanceEvaluator.endSection("loadGltf." + url);

		let gltfContent, gltfBinary, gltfBaseUrl, gltfHeader;

		const magic = new TextDecoder().decode(
			new Uint8Array(response.data, 0, 4),
		);
		const isBinary =
			magic === "glTF" ||
			(response.headers["content-type"] &&
				(response.headers["content-type"] === "model/gltf-binary" ||
					response.headers["content-type"] ===
						"application/octet-stream" ||
					response.headers["content-type"] === "model/gltf.binary"));

		if (isBinary) {
			gltfBinary = response.data;
			// create header data
			const headerDataView = new DataView(
				gltfBinary,
				0,
				this.BINARY_EXTENSION_HEADER_LENGTH,
			);
			gltfHeader = {
				magic: magic,
				version: headerDataView.getUint32(4, true),
				length: headerDataView.getUint32(8, true),
				contentLength: headerDataView.getUint32(12, true),
				contentFormat: headerDataView.getUint32(16, true),
			};
			if (gltfHeader.magic != "glTF")
				throw new ShapeDiverViewerDataProcessingError(
					"GLTFLoader.load: Invalid data: sdgTF magic wrong.",
				);

			// create content
			const contentDataView = new DataView(
				gltfBinary,
				this.BINARY_EXTENSION_HEADER_LENGTH,
				gltfHeader.contentLength,
			);
			const contentDecoded = new TextDecoder().decode(contentDataView);
			gltfContent = JSON.parse(contentDecoded);

			// create body
			this._body = gltfBinary.slice(
				this.BINARY_EXTENSION_HEADER_LENGTH +
					gltfHeader.contentLength +
					8,
				gltfHeader.length,
			);
		} else {
			gltfContent = JSON.parse(new TextDecoder().decode(response.data));

			const removeLastDirectoryPartOf = (the_url: string): string => {
				const dir_char = the_url.includes("/") ? "/" : "\\";
				const the_arr = the_url.split(dir_char);
				the_arr.pop();
				return the_arr.join(dir_char);
			};

			gltfBaseUrl = removeLastDirectoryPartOf(url!);
			if (
				!gltfBaseUrl &&
				window &&
				window.location &&
				window.location.href
			)
				gltfBaseUrl = removeLastDirectoryPartOf(window.location.href);
		}

		return await this.load(
			gltfContent,
			gltfBinary,
			gltfHeader,
			gltfBaseUrl,
		);
	}

	// #endregion Public Methods (2)

	// #region Private Methods (7)

	/**
	 * Specification: https://github.com/KhronosGroup/glTF/tree/master/specification/2.0#animations
	 * @param {number} animationIndex
	 * @return {Promise<AnimationClip>}
	 */
	private loadAnimation(animationId: number): AnimationData {
		if (!this._content.animations)
			throw new Error("Animations not available.");
		if (!this._content.animations[animationId])
			throw new Error("Animations not available.");
		const animationDef = this._content.animations[animationId];
		const animationTracks: IAnimationTrack[] = [];
		let min = Infinity,
			max = -Infinity;

		for (let i = 0; i < animationDef.channels.length; i++) {
			const channel = animationDef.channels[i];
			const sampler = animationDef.samplers[channel.sampler];

			const target = channel.target;
			const path = target.path;
			const node = this._nodes[target.node];
			if (node === undefined)
				throw new Error("Animation node not available.");

			const input = this._accessorLoader.getAccessor(sampler.input);
			min = Math.min(min, input!.min[0]);
			max = Math.max(max, input!.max[0]);
			const output = this._accessorLoader.getAccessor(sampler.output);
			let interpolation = sampler.interpolation;
			if (interpolation === "CUBICSPLINE") {
				this._logger.warn(
					"Animation with CUBICSPLINE interpolation is currently not supported. Assigning linear interpolation instead.",
				);
				interpolation = "linear";
			}

			animationTracks.push({
				node,
				times: input!.array,
				values: output!.array,
				path: <"scale" | "translation" | "rotation">path,
				interpolation: <"linear" | "step">interpolation?.toLowerCase(),
			});
		}

		return new AnimationData(
			animationDef.name || "gltf_animation_" + animationId,
			animationTracks,
			min,
			max - min,
		);
	}

	private loadCamera(cameraId: number): ICamera {
		if (!this._content.cameras) throw new Error("Cameras not available.");
		if (!this._content.cameras[cameraId])
			throw new Error("Cameras not available.");
		const cameraDef = this._content.cameras[cameraId];
		const id = cameraDef.name || "camera_" + cameraId;

		let cameraData: PerspectiveCamera | OrthographicCamera;
		if (cameraDef.type === "perspective") {
			const perspectiveCameraDef = cameraDef.perspective!;
			cameraData = new PerspectiveCamera(id);
			cameraData.name = id;
			cameraData.fov = perspectiveCameraDef.yfov * (180 / Math.PI);
			cameraData.aspect = perspectiveCameraDef.aspectRatio || 1;
			cameraData.near = perspectiveCameraDef.znear || 1;
			cameraData.far = perspectiveCameraDef.zfar || 2e6;
		} else {
			const orthographicCameraDef = cameraDef.orthographic!;
			cameraData = new OrthographicCamera(id);
			cameraData.name = id;
			cameraData.left = -orthographicCameraDef.xmag;
			cameraData.right = orthographicCameraDef.xmag;
			cameraData.top = -orthographicCameraDef.ymag;
			cameraData.bottom = orthographicCameraDef.ymag;
			cameraData.near = orthographicCameraDef.znear || 1;
			cameraData.far = orthographicCameraDef.zfar || 2e6;
		}

		cameraData.useNodeData = true;

		return cameraData;
	}

	private loadLights(lightId: number): ILight {
		if (
			!this._content.extensions ||
			!this._content.extensions[GLTF_EXTENSIONS.KHR_LIGHTS_PUNCTUAL] ||
			!this._content.extensions[GLTF_EXTENSIONS.KHR_LIGHTS_PUNCTUAL]
				.lights
		)
			throw new Error(
				`Extension ${GLTF_EXTENSIONS.KHR_LIGHTS_PUNCTUAL} not available.`,
			);
		if (
			!this._content.extensions[GLTF_EXTENSIONS.KHR_LIGHTS_PUNCTUAL]
				.lights[lightId]
		)
			throw new Error("Light not available.");
		const lightDef =
			this._content.extensions[GLTF_EXTENSIONS.KHR_LIGHTS_PUNCTUAL]
				.lights[lightId];
		const id = lightDef.name || "light_" + lightId;

		let color: Color = "#ffffffff";
		if (lightDef.color !== undefined)
			color = [
				lightDef.color[0] * 255,
				lightDef.color[1] * 255,
				lightDef.color[2] * 255,
			];

		const range = lightDef.range !== undefined ? lightDef.range : 0;

		let lightData: AbstractLight;
		if (lightDef.type === "directional") {
			lightData = new DirectionalLight({color});
			lightData.name = id;

			const directionalLightData = <DirectionalLight>lightData;

			if (lightDef.intensity !== undefined)
				directionalLightData.intensity = lightDef.intensity;
		} else if (lightDef.type === "point") {
			lightData = new PointLight({color});
			lightData.name = id;

			const pointLightData = <PointLight>lightData;

			pointLightData.distance = range;
			pointLightData.decay = 2;
			if (lightDef.intensity !== undefined)
				lightData.intensity = lightDef.intensity;

			pointLightData.position = [0, 0, 0];
		} else if (lightDef.type === "spot") {
			lightData = new SpotLight({color});
			lightData.name = id;

			lightDef.spot = lightDef.spot || {};
			lightDef.spot.innerConeAngle =
				lightDef.spot.innerConeAngle !== undefined
					? lightDef.spot.innerConeAngle
					: 0;
			lightDef.spot.outerConeAngle =
				lightDef.spot.outerConeAngle !== undefined
					? lightDef.spot.outerConeAngle
					: Math.PI / 4.0;

			const spotLightData = <SpotLight>lightData;
			spotLightData.distance = range;
			spotLightData.angle = lightDef.spot.outerConeAngle;
			spotLightData.penumbra =
				1.0 -
				lightDef.spot.innerConeAngle / lightDef.spot.outerConeAngle;
			spotLightData.decay = 2;
			if (lightDef.intensity !== undefined)
				lightData.intensity = lightDef.intensity;

			spotLightData.position = [0, 0, 0];
			spotLightData.target = [0, 0, -1];
		} else {
			throw new Error("Unexpected light type: " + lightDef.type);
		}

		lightData.useNodeData = true;
		return lightData;
	}

	private async loadNode(nodeId: number): Promise<ITreeNode> {
		// A large glb must not block the page for its whole conversion.
		if (this._timeSlicer.due) await this._timeSlicer.yield();

		if (!this._content.nodes) throw new Error("Nodes not available.");
		if (!this._content.nodes[nodeId])
			throw new Error("Node not available.");
		const node = this._content.nodes[nodeId];
		const nodeDef = new TreeNode(node.name || "node_" + nodeId);
		nodeDef.originalName = node.name;
		this._nodes[nodeId] = nodeDef;

		if (node.matrix) {
			nodeDef.addTransformation({
				id: "gltf_matrix",
				matrix: mat4.fromValues(
					node.matrix[0],
					node.matrix[1],
					node.matrix[2],
					node.matrix[3],
					node.matrix[4],
					node.matrix[5],
					node.matrix[6],
					node.matrix[7],
					node.matrix[8],
					node.matrix[9],
					node.matrix[10],
					node.matrix[11],
					node.matrix[12],
					node.matrix[13],
					node.matrix[14],
					node.matrix[15],
				),
			});

			nodeDef.addTransformation({
				id: "gltf_matrix_translation",
				matrix: mat4.create(),
			});
			nodeDef.addTransformation({
				id: "gltf_matrix_rotation",
				matrix: mat4.create(),
			});
			nodeDef.addTransformation({
				id: "gltf_matrix_scale",
				matrix: mat4.create(),
			});
		} else if (node.translation || node.scale || node.rotation) {
			const matT = node.translation
				? mat4.fromTranslation(
						mat4.create(),
						vec3.fromValues(
							node.translation[0],
							node.translation[1],
							node.translation[2],
						),
					)
				: mat4.create();
			const matS = node.scale
				? mat4.fromScaling(
						mat4.create(),
						vec3.fromValues(
							node.scale[0],
							node.scale[1],
							node.scale[2],
						),
					)
				: mat4.create();
			const matR = node.rotation
				? mat4.fromQuat(
						mat4.create(),
						vec4.fromValues(
							node.rotation[0],
							node.rotation[1],
							node.rotation[2],
							node.rotation[3],
						),
					)
				: mat4.create();

			nodeDef.addTransformation({
				id: "gltf_matrix_translation",
				matrix: matT,
			});
			nodeDef.addTransformation({
				id: "gltf_matrix_rotation",
				matrix: matR,
			});
			nodeDef.addTransformation({
				id: "gltf_matrix_scale",
				matrix: matS,
			});
		}

		const instanceTransformations: mat4[] = [];
		if (
			node.extensions &&
			node.extensions[GLTF_EXTENSIONS.EXT_MESH_GPU_INSTANCING]
		) {
			const ext =
				node.extensions[GLTF_EXTENSIONS.EXT_MESH_GPU_INSTANCING]
					.attributes;
			if (ext["TRANSLATION"] && ext["ROTATION"] && ext["SCALE"]) {
				const translationAttribute = this._accessorLoader.getAccessor(
					ext["TRANSLATION"],
				);
				const rotationAttribute = this._accessorLoader.getAccessor(
					ext["ROTATION"],
				);
				const scaleAttribute = this._accessorLoader.getAccessor(
					ext["SCALE"],
				);

				if (
					translationAttribute &&
					rotationAttribute &&
					scaleAttribute
				) {
					const translationMatrices: mat4[] = [];
					const translationVectors: vec3[] = [];
					for (
						let i = 0;
						i < translationAttribute.array.length;
						i += 3
					) {
						const v = this.getPooledVec3();
						vec3.set(
							v,
							translationAttribute.array[i],
							translationAttribute.array[i + 1],
							translationAttribute.array[i + 2],
						);
						translationVectors.push(v);
						translationMatrices.push(
							mat4.fromTranslation(this.getPooledMatrix(), v),
						);
					}

					const rotationMatrices: mat4[] = [];
					const rotationVectors: vec4[] = [];
					for (
						let i = 0;
						i < rotationAttribute.array.length;
						i += 4
					) {
						const v = this.getPooledVec4();
						vec4.set(
							v,
							rotationAttribute.array[i],
							rotationAttribute.array[i + 1],
							rotationAttribute.array[i + 2],
							rotationAttribute.array[i + 3],
						);
						rotationVectors.push(v);
						rotationMatrices.push(
							mat4.fromQuat(this.getPooledMatrix(), v),
						);
					}

					const scaleMatrices: mat4[] = [];
					const scaleVectors: vec3[] = [];
					for (let i = 0; i < scaleAttribute.array.length; i += 3) {
						const v = this.getPooledVec3();
						vec3.set(
							v,
							scaleAttribute.array[i],
							scaleAttribute.array[i + 1],
							scaleAttribute.array[i + 2],
						);
						scaleVectors.push(v);
						scaleMatrices.push(
							mat4.fromScaling(this.getPooledMatrix(), v),
						);
					}

					if (
						translationMatrices.length ===
							rotationMatrices.length &&
						translationMatrices.length === scaleMatrices.length
					) {
						for (let i = 0; i < translationMatrices.length; i++) {
							const transformationMatrix = this.getPooledMatrix();
							mat4.multiply(
								transformationMatrix,
								translationMatrices[i],
								rotationMatrices[i],
							);
							mat4.multiply(
								transformationMatrix,
								transformationMatrix,
								scaleMatrices[i],
							);

							instanceTransformations.push(transformationMatrix);
						}

						// Return temporary matrices and vectors to pool for reuse
						for (const mat of translationMatrices)
							this.returnMatrixToPool(mat);
						for (const mat of rotationMatrices)
							this.returnMatrixToPool(mat);
						for (const mat of scaleMatrices)
							this.returnMatrixToPool(mat);
						for (const v of translationVectors)
							this.returnVec3ToPool(v);
						for (const v of rotationVectors)
							this.returnVec4ToPool(v);
						for (const v of scaleVectors) this.returnVec3ToPool(v);
					}
				}
			}

			if (instanceTransformations.length > 0)
				nodeDef.addData(new InstanceData(instanceTransformations));
		}

		if (node.mesh !== undefined) {
			const geometryDataArray = this._geometryLoader.loadMesh(
				node.mesh,
				node.weights,
			);
			nodeDef.addData(geometryDataArray);
		}

		if (node.camera !== undefined)
			nodeDef.addData(this.loadCamera(node.camera));

		if (
			node.extensions &&
			node.extensions[GLTF_EXTENSIONS.KHR_LIGHTS_PUNCTUAL]
		)
			nodeDef.addData(
				this.loadLights(
					node.extensions[GLTF_EXTENSIONS.KHR_LIGHTS_PUNCTUAL].light,
				),
			);

		if (node.children) {
			for (let i = 0, len = node.children.length; i < len; i++) {
				// got through all children
				nodeDef.addChild(await this.loadNode(node.children[i]));
			}
		}

		if (node.extras) {
			const customData = new CustomData(node.extras);
			nodeDef.data.push(customData);
		}

		this._numberOfConvertedNodes++;
		// SS-10802: no Math.max/Math.min per node, the GPU budgets count those calls
		const step = Math.ceil(this._numberOfNodes / 20);
		const progressStep = step > 1 ? step : 1;
		if (
			this._numberOfConvertedNodes % progressStep === 0 ||
			this._numberOfConvertedNodes === this._numberOfNodes
		) {
			// SS-10802: the scene items are reported in the same batches as the task event, never more than the number of glTF nodes; the rest is completed in `load()`
			const sceneDone =
				this._numberOfConvertedNodes < this._sceneTotal
					? this._numberOfConvertedNodes
					: this._sceneTotal;
			if (sceneDone > this._sceneDone) {
				LoadingProgressReporter.instance.addDone(
					LOADING_PHASE.SCENE,
					sceneDone - this._sceneDone,
					this._progressSessionId,
				);
				this._sceneDone = sceneDone;
			}

			const eventProgress: ITaskEvent = {
				type: TASK_TYPE.GLTF_CONTENT_LOADING,
				id: this._eventId,
				progress:
					this._numberOfConvertedNodes / this._numberOfNodes / 2 +
					0.1,
				status: `GlTF conversion progress: ${this._numberOfConvertedNodes}/${this._numberOfNodes} nodes.`,
			};
			this._eventEngine.emitEvent(
				EVENTTYPE.TASK.TASK_PROCESS,
				eventProgress,
			);
		}

		return nodeDef;
	}

	/**
	 * Decode the Draco primitives that the scene uses, before the nodes are
	 * converted. A glTF without Draco does not touch the decoder.
	 */
	private async decodeDraco(): Promise<Map<string, IDecodedDracoPrimitive>> {
		const decoded = new Map<string, IDecodedDracoPrimitive>();
		const meshes = new Set<number>();
		const scene = this._content.scenes?.[this._content.scene || 0];
		const stack = [...(scene?.nodes ?? [])];
		const visited = new Set<number>();
		while (stack.length > 0) {
			const nodeId = stack.pop()!;
			if (visited.has(nodeId)) continue;
			visited.add(nodeId);
			const node = this._content.nodes?.[nodeId];
			if (!node) continue;
			if (node.mesh !== undefined) meshes.add(node.mesh);
			if (node.children) stack.push(...node.children);
		}

		const requests: Promise<void>[] = [];
		for (const meshId of meshes) {
			const primitives = this._content.meshes?.[meshId]?.primitives ?? [];
			primitives.forEach((primitive, index) => {
				const draco =
					primitive.extensions?.[
						GLTF_EXTENSIONS.KHR_DRACO_MESH_COMPRESSION
					];
				if (!draco) return;
				const view = this._bufferViewLoader.getBufferView(
					draco.bufferView!,
				);
				const request = getDracoDecoder()
					.decode(view, draco.attributes)
					.then((result) => {
						decoded.set(meshId + "_" + index, result);
					});
				requests.push(request);
				// SS-10802: one geometry item per Draco request, done when it settles
				this.addGeometryTotal(1);
				const requestDone = () => this.addGeometryDone(1);
				request.then(requestDone, requestDone);
			});
		}
		await Promise.all(requests);
		return decoded;
	}

	private addGeometryDone(count: number): void {
		// never more done than announced
		const open = this._geometryTotal - this._geometryDone;
		const n = count < open ? count : open;
		if (!(n > 0)) return;
		this._geometryDone += n;
		LoadingProgressReporter.instance.addDone(
			LOADING_PHASE.GEOMETRY,
			n,
			this._progressSessionId,
		);
	}

	private addGeometryTotal(count: number): void {
		if (!(count > 0)) return;
		this._geometryTotal += count;
		LoadingProgressReporter.instance.addTotal(
			LOADING_PHASE.GEOMETRY,
			count,
			this._progressSessionId,
		);
	}

	private async loadScene(): Promise<ITreeNode> {
		if (!this._content.scenes) throw new Error("Scenes not available.");
		const sceneId = this._content.scene || 0;
		if (!this._content.scenes[sceneId])
			throw new Error("Scene not available.");
		const scene = this._content.scenes[sceneId];
		const sceneDef = new TreeNode(scene.name || "scene_" + sceneId + "");
		sceneDef.originalName = scene.name;
		sceneDef.addTransformation({
			id: this._uuidGenerator.create(),
			matrix: this._globalTransformation,
		});
		if (scene.nodes)
			for (let i = 0, len = scene.nodes.length; i < len; i++)
				sceneDef.addChild(await this.loadNode(scene.nodes[i]));
		return sceneDef;
	}

	private validateVersionAndExtensions(): void {
		if (!this._content.asset) throw new Error("Asset not available.");
		const asset = this._content.asset;
		if (!asset.version) throw new Error("Asset does not have a version.");
		const version: string = asset.minVersion
			? asset.minVersion
			: asset.version;
		if (!version.startsWith("2"))
			throw new Error("Version of the glTF not supported.");

		if (this._content.extensionsUsed) {
			const notSupported = [];
			for (let i = 0; i < this._content.extensionsUsed.length; i++) {
				if (
					!(<string[]>Object.values(GLTF_EXTENSIONS)).includes(
						this._content.extensionsUsed[i],
					)
				)
					notSupported.push(this._content.extensionsUsed[i]);
			}
			if (notSupported.length > 0) {
				let message =
					"Extension" + (notSupported.length === 1 ? " " : "s ");
				notSupported.forEach((element, index) => {
					message +=
						`"${element}"` +
						(index === notSupported.length - 1
							? ""
							: index === notSupported.length - 2
								? " and "
								: ", ");
				});
				message +=
					(notSupported.length === 1 ? " is" : " are") +
					" not supported, but used. Loading glTF regardless.";
				this._logger.info(
					"GLTFLoader.validateVersionAndExtensions: " + message,
				);
			}
		}

		if (this._content.extensionsRequired) {
			const notSupported = [];
			for (let i = 0; i < this._content.extensionsRequired.length; i++) {
				if (
					!(<string[]>Object.values(GLTF_EXTENSIONS)).includes(
						this._content.extensionsRequired[i],
					)
				)
					notSupported.push(this._content.extensionsRequired[i]);
			}
			if (notSupported.length > 0) {
				let message =
					"Extension" + (notSupported.length === 1 ? " " : "s ");
				notSupported.forEach((element, index) => {
					message +=
						`"${element}"` +
						(index === notSupported.length - 1
							? ""
							: index === notSupported.length - 2
								? " and "
								: ", ");
				});
				message +=
					(notSupported.length === 1 ? " is" : " are") +
					" not supported, but required. Aborting glTF loading.";
				throw new Error(message);
			}
		}
	}

	private getPooledMatrix(): mat4 {
		return this._matrixPool.length > 0
			? this._matrixPool.pop()!
			: mat4.create();
	}

	private returnMatrixToPool(matrix: mat4): void {
		if (this._matrixPool.length < 1000) {
			// Limit pool size to prevent memory bloat
			mat4.identity(matrix);
			this._matrixPool.push(matrix);
		}
	}

	private getPooledVec3(): vec3 {
		return this._vec3Pool.length > 0
			? this._vec3Pool.pop()!
			: vec3.create();
	}

	private returnVec3ToPool(v: vec3): void {
		if (this._vec3Pool.length < 1000) {
			vec3.set(v, 0, 0, 0);
			this._vec3Pool.push(v);
		}
	}

	private getPooledVec4(): vec4 {
		return this._vec4Pool.length > 0
			? this._vec4Pool.pop()!
			: vec4.create();
	}

	private returnVec4ToPool(v: vec4): void {
		if (this._vec4Pool.length < 1000) {
			vec4.set(v, 0, 0, 0, 0);
			this._vec4Pool.push(v);
		}
	}

	// #endregion Private Methods (7)
}
