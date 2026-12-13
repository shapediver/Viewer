/* eslint-disable @typescript-eslint/no-empty-function */
/* eslint-disable no-async-promise-executor */
import {
	EventEngine,
	EVENTTYPE,
	HttpClient,
	type HttpResponse,
	ShapeDiverViewerEnvironmentMapError,
	StateEngine,
	StatePromise,
	UuidGenerator,
} from "@shapediver/viewer.shared.services";
import * as THREE from "three";

import {
	ENVIRONMENT_MAP_FILTERING,
	type ITaskEvent,
	LOADING_PHASE,
	TASK_TYPE,
} from "@shapediver/viewer.shared.types";
import {RenderingEngine} from "..";
import {type ILoader} from "../interfaces/ILoader";
import {assignEnvironmentMapForThreeJsData} from "../managers/sceneTree/ThreeJsDataUtils";
import {type IDecodedRgbe} from "../three/loaders/decodeRgbeBuffer";
import {getRgbeDecoder} from "../three/loaders/RGBEWorkerDecoder";
import {GaussianPMREMGenerator} from "./GaussianPMREMGenerator";
import {ViewerPMREMGenerator} from "./ViewerPMREMGenerator";

/**
 * The cube face size an .hdr map is prepared for before its file is decoded:
 * a quarter of the width of the built-in maps (1k), and the guess for any
 * file that is not in {@link HDR_FILE_WIDTHS}.
 */
const EXPECTED_HDR_CUBE_SIZE = 256;

/**
 * The widths of the built-in .hdr files that are not 1k maps (read from the
 * `-Y <h> +X <w>` header line on 30 Nov 2026), by folder and name. The
 * prefilter links its program for a quarter of the width while the file
 * downloads. A map that is missing here is prepared for
 * {@link EXPECTED_HDR_CUBE_SIZE}, which costs one more program link when the
 * guess is wrong.
 */
const HDR_FILE_WIDTHS: {[url: string]: number} = {
	"custom/default_studio": 1500,
	"custom/furniture_studio": 1500,
	"custom/gem_studio": 1500,
	"custom/hospital": 1500,
	"custom/jewelry_studio": 1500,
	"khronos/cannon_exterior": 4096,
	"khronos/colorful_studio": 4096,
	"khronos/neutral": 4096,
	"khronos/wide_street": 4096,
};

/**
 * The cube face size to prepare for before the file of an .hdr map is decoded.
 *
 * @param url the url of the file
 */
const expectedHdrCubeSize = (url: string): number => {
	const match = /\/v3\/envmaps\/((?:custom|khronos)\/[^/]+)\.hdr$/.exec(url);
	const width = match ? HDR_FILE_WIDTHS[match[1]] : undefined;
	return width ? width / 4 : EXPECTED_HDR_CUBE_SIZE;
};

/**
 * The half-float texture of a decoded .hdr file, set up as three.js's
 * RGBELoader and DataTextureLoader set it up.
 */
const createHdrTexture = (decoded: IDecodedRgbe): THREE.DataTexture => {
	const texture = new THREE.DataTexture(
		decoded.data,
		decoded.width,
		decoded.height,
		THREE.RGBAFormat,
		THREE.HalfFloatType,
	);
	texture.colorSpace = THREE.LinearSRGBColorSpace;
	texture.wrapS = THREE.ClampToEdgeWrapping;
	texture.wrapT = THREE.ClampToEdgeWrapping;
	texture.magFilter = THREE.LinearFilter;
	texture.minFilter = THREE.LinearFilter;
	texture.anisotropy = 1;
	texture.generateMipmaps = false;
	texture.flipY = true;
	texture.needsUpdate = true;
	return texture;
};

export enum ENVIRONMENT_MAP_CUBE {
	DEFAULT = "default",
	DEFAULT_BW = "default_bw",
	BLURRED_LIGHTS = "blurred_lights",
	GEORGENTOR = "georgentor",
	GEORGENTOR_BLUR = "georgentor_blur",
	GEORGENTOR_BLUE_BLUR = "georgentor_blue_blur",
	GEORGENTOR_BW_BLUR = "georgentor_bw_blur",
	LEVELSETS = "levelsets",
	LYTHWOOD_FIELD = "lythwood_field",
	MOUNTAINS = "mountains",
	OCEAN = "ocean",
	PIAZZA_SAN_MARCO = "piazza_san_marco",
	RESIDENTIAL_GARDEN = "residential_garden",
	ROOM_ABSTRACT_1 = "room_abstract_1",
	SKY = "sky",
	STORAGE_ROOM = "storage_room",
	STORM = "storm",
	SUBWAY_ENTRANCE = "subway_entrance",
	SUBWAY_ENTRANCE_BW_BLUR = "subway_entrance_bw_blur",
	WHITE = "white",
	YOKOHAMA = "yokohama",
}

export enum ENVIRONMENT_MAP {
	DEFAULT_STUDIO = "default_studio",
	FURNITURE_STUDIO = "furniture_studio",
	GEM_STUDIO = "gem_studio",
	HOSPITAL = "hospital",
	JEWELRY_STUDIO = "jewelry_studio",
	JEWELRY_HIGH_CONTRAST = "jewelry_high_contrast",
	ANNIVERSARY_LOUNGE = "anniversary_lounge",
	BALLROOM = "ballroom",
	CANNON_EXTERIOR = "cannon_exterior",
	CAPE_HILL = "cape_hill",
	CHRISTMAS_PHOTO_STUDIO = "christmas_photo_studio",
	CIRCUS_MAXIMUS = "circus_maximus",
	COLORFUL_STUDIO = "colorful_studio",
	COMBINATION_ROOM = "combination_room",
	GREEN_POINT_PARK = "green_point_park",
	HILLTOP_CONSTRUCTION = "hilltop_construction",
	LARGE_CORRIDOR = "large_corridor",
	LYTHWOOD_LOUNGE = "lythwood_lounge",
	NEUTRAL = "neutral",
	OBERER_KUHBERG = "oberer_kuhberg",
	OLD_HALL = "old_hall",
	PAUL_LOBE_HAUS = "paul_lobe_haus",
	PHOTO_STUDIO = "photo_studio",
	PHOTO_STUDIO_BROADWAY_HALL = "photo_studio_broadway_hall",
	SNOWY_FIELD = "snowy_field",
	STUDIO_SMALL = "studio_small",
	SUNFLOWERS = "sunflowers",
	TABLE_MOUNTAIN = "table_mountain",
	VENICE_SUNSET = "venice_sunset",
	WIDE_STREET = "wide_street",
}

export enum ENVIRONMENT_MAP_EMPTY {
	NONE = "none",
	NULL = "null",
}

export enum ENVIRONMENT_MAP_TYPE {
	LDR = "ldr",
	HDR = "hdr",
	NONE = "none",
	NULL = "null",
}

export class EnvironmentMapLoader implements ILoader {
	// #region Properties (15)

	private readonly _environmentMapFilenames = [
		"px",
		"nx",
		"pz",
		"nz",
		"py",
		"ny",
	];
	private readonly _environmentMapHDR: string[] = [];
	private readonly _environmentMapNamesHDR = Object.values(
		ENVIRONMENT_MAP,
	).filter((value) => typeof value === "string") as string[];
	private readonly _environmentMapNamesHDRCustom = [
		"default_studio",
		"furniture_studio",
		"gem_studio",
		"hospital",
		"jewelry_studio",
		"jewelry_high_contrast",
	];
	private readonly _environmentMapNamesHDRKhronos = [
		"cannon_exterior",
		"colorful_studio",
		"neutral",
		"wide_street",
	];
	private readonly _environmentMapNamesJPG = [
		"default",
		"default_bw",
		"blurred_lights",
		"georgentor",
		"georgentor_blur",
		"georgentor_blue_blur",
		"georgentor_bw_blur",
		"levelsets",
		"lythwood_field",
		"mountains",
		"ocean",
		"piazza_san_marco",
		"residential_garden",
		"room_abstract_1",
		"sky",
		"storage_room",
		"storm",
		"subway_entrance",
		"subway_entrance_bw_blur",
		"white",
		"yokohama",
	];
	private readonly _environmentMaps: {
		[key: string]: {
			name: string;
			map: Promise<THREE.CubeTexture | THREE.Texture | null>;
			type: ENVIRONMENT_MAP_TYPE;
			isBuiltIn?: boolean;
			resolved?: boolean;
			/** SS-10504: prefilters the map again into its own target. */
			refill?: () => Promise<void>;
		};
	} = {};
	private readonly _eventEngine: EventEngine = EventEngine.instance;
	private readonly _httpClient: HttpClient = HttpClient.instance;
	private readonly _stateEngine: StateEngine = StateEngine.instance;
	private readonly _uuidGenerator: UuidGenerator = UuidGenerator.instance;
	// ids created by {@link createTaskId} that are not ended yet, true if the task was cancelled
	// by a failure path of {@link loadEnvMap} (so that {@link endTask} does not end it again)
	private readonly _externalTaskIds = new Map<string, boolean>();

	private _disposed: boolean = false;
	private _envMap: THREE.CubeTexture | THREE.Texture | null = null;
	private _gaussianPmremGenerator?: GaussianPMREMGenerator;
	private _isBuiltInEnvironmentMap: boolean = false;
	private _isHDRMap: boolean = false;
	private _loadCount: number = 0;
	private _pendingMaps: number = 0;
	private _pmremGenerator!: ViewerPMREMGenerator;
	private _textureEncoding: THREE.ColorSpace = THREE.SRGBColorSpace;
	private _type: ENVIRONMENT_MAP_TYPE = ENVIRONMENT_MAP_TYPE.NULL;

	// #endregion Properties (15)

	// #region Constructors (1)

	constructor(private readonly _renderingEngine: RenderingEngine) {}

	// #endregion Constructors (1)

	// #region Public Accessors (4)

	public get environmentMap(): THREE.CubeTexture | THREE.Texture | null {
		return this._envMap;
	}

	/**
	 * Whether the currently assigned environment map is a built-in preset.
	 */
	public get isBuiltInEnvironmentMap(): boolean {
		return this._isBuiltInEnvironmentMap;
	}

	/**
	 * Whether the loaded environment map with this name (as returned by
	 * {@link loadEnvMap}) is a built-in preset.
	 */
	public isBuiltInEnvironmentMapName(name: string): boolean {
		return this._environmentMaps[name]?.isBuiltIn === true;
	}

	public get isHDRMap(): boolean {
		return this._isHDRMap;
	}

	/**
	 * Whether an environment map of the viewport or of a material is still
	 * downloading or being prefiltered. A frame drawn now shows the maps
	 * that are replaced as soon as the load is done (SS-10742).
	 */
	public get loading(): boolean {
		return this._pendingMaps > 0;
	}

	public get textureEncoding(): THREE.ColorSpace {
		return this._textureEncoding;
	}

	public set textureEncoding(value: THREE.ColorSpace) {
		this._textureEncoding = value;
		this.assignTextureEncoding();
	}

	public get type(): ENVIRONMENT_MAP_TYPE {
		return this._type;
	}

	// #endregion Public Accessors (4)

	// #region Public Methods (4)

	/**
	 * Create a JSON.stringified version of an array of urls or a single url to be saved in the environment map content.
	 *
	 * @param input
	 * @returns
	 */
	public createSaveableEnvironmentMapContent(
		input: string | string[],
	): string {
		if (Array.isArray(input)) return JSON.stringify(input);

		if (this._environmentMapNamesHDRCustom.indexOf(input) >= 0)
			return (
				"https://viewer.shapediver.com/v3/envmaps/custom/" +
				input +
				".hdr"
			);

		return input;
	}

	public getEnvironmentMapImageUrl(name: string | string[]): string {
		if (Array.isArray(name)) return "";

		if (this._environmentMapNamesHDR.indexOf(name) >= 0) {
			let url_hdr =
				"https://viewer.shapediver.com/v3/envmaps/1k/" +
				name +
				"_1k.hdr";
			if (this._environmentMapNamesHDRCustom.indexOf(name) >= 0)
				url_hdr =
					"https://viewer.shapediver.com/v3/envmaps/custom/" +
					name +
					".hdr";
			else if (this._environmentMapNamesHDRKhronos.indexOf(name) >= 0)
				url_hdr =
					"https://viewer.shapediver.com/v3/envmaps/khronos/" +
					name +
					".hdr";

			return url_hdr;
		} else if (name.startsWith("https://") || name.startsWith("http://")) {
			if (
				name.endsWith(".hdr") ||
				name.endsWith(".jpg") ||
				name.endsWith(".png")
			) {
				return name;
			}
		}
		return "";
	}

	public init(): void {
		this._environmentMaps["null"] = {
			name: "null",
			map: Promise.resolve(null),
			type: ENVIRONMENT_MAP_TYPE.NULL,
		};
		this._environmentMaps["none"] = {
			name: "none",
			map: Promise.resolve(null),
			type: ENVIRONMENT_MAP_TYPE.NONE,
		};

		// its programs are linked by prepare, in the variant the prefilter draws with
		this._pmremGenerator = new ViewerPMREMGenerator(
			this._renderingEngine.renderer,
		);
	}

	/** Dispose the PMREM generators and their programs. Called when the viewport closes. */
	public dispose(): void {
		this._disposed = true;
		this._pmremGenerator?.dispose();
		this._gaussianPmremGenerator?.dispose();
		this._gaussianPmremGenerator = undefined;
	}

	/**
	 * SS-10504: after a loss of the WebGL context, prefilter every loaded
	 * `.hdr` map again into the target the materials already use. Six-image
	 * maps keep their images and are prefiltered again by three.js itself.
	 * Maps that are still loading prefilter on the restored context anyway.
	 */
	public async restorePrefilteredMaps(): Promise<void> {
		if (this._disposed) return;
		const refills: Promise<void>[] = [];
		for (const name in this._environmentMaps) {
			const refill = this._environmentMaps[name].refill;
			if (refill) refills.push(refill());
		}
		const results = await Promise.allSettled(refills);
		const failed = results.find(
			(result): result is PromiseRejectedResult =>
				result.status === "rejected",
		);
		if (failed) throw failed.reason;
	}

	public async load(name: string | string[]): Promise<boolean> {
		if (this._disposed) return false;
		const eventId = this._uuidGenerator.create();
		const loadId = ++this._loadCount;
		// SS-10802: the load counts to the loading progress of the viewport
		this._renderingEngine.loadingProgressManager.addWork(
			LOADING_PHASE.ENVIRONMENT,
			1,
			0,
		);
		try {
			const res = this.loadEnvMap(name, eventId);
			await this.assignEnvironmentMap(
				res.name,
				res.type,
				eventId,
				loadId,
			);
		} catch (e) {
			this._renderingEngine.loadingProgressManager.addWork(
				LOADING_PHASE.ENVIRONMENT,
				0,
				1,
			);
			// the viewport closed while the map was loading: nothing to report
			if (this._disposed) return false;
			// The viewport map failed and no newer load replaced it: settle the
			// promise, so that waiting settings still apply without a map.
			// Gem and material maps do not load through here.
			const viewportEngine =
				this._stateEngine.viewportEngines[this._renderingEngine.id];
			if (loadId === this._loadCount && viewportEngine) {
				viewportEngine.environmentMapLoaded.resolve(false);
				viewportEngine.environmentMapLoaded = new StatePromise();
			}
			if (e instanceof ShapeDiverViewerEnvironmentMapError) {
				throw e;
			} else {
				const reason = e instanceof Error ? e.message : String(e);
				throw new ShapeDiverViewerEnvironmentMapError(
					`EnvironmentMapLoader.load: Was not able to load environment map ${Array.isArray(name) ? JSON.stringify(name) : name}: ${reason}`,
					name,
					e,
				);
			}
		}
		this._renderingEngine.loadingProgressManager.addWork(
			LOADING_PHASE.ENVIRONMENT,
			0,
			1,
		);
		return true;
	}

	public loadEnvMap(
		name: string | string[],
		eId?: string,
	): {
		name: string;
		map: Promise<THREE.CubeTexture | THREE.Texture | null>;
		type: ENVIRONMENT_MAP_TYPE;
	} {
		const eventId = eId || this._uuidGenerator.create();
		const event: ITaskEvent = {
			type: TASK_TYPE.ENVIRONMENT_MAP_LOADING,
			id: eventId,
			data: {input: name},
			progress: 0,
			status: "Loading EnvironmentMap",
		};
		this._eventEngine.emitEvent(EVENTTYPE.TASK.TASK_START, event);

		if (name === "none" || name === "null")
			return this._environmentMaps[name];

		let name_internal: string, name_caching: string, url: string[];

		// check if name is a JSON.stringified version of an array of urls
		if (
			!Array.isArray(name) &&
			name.startsWith('["https') &&
			name.endsWith('"]')
		)
			try {
				name = JSON.parse(name);
			} catch (e) {
				this.notify(eventId, true);
				throw new ShapeDiverViewerEnvironmentMapError(
					"EnvironmentMapLoader.load: Was not able to load environment map.",
					name,
				);
			}

		// deal with string or array, define names for loading and caching
		if (!Array.isArray(name)) {
			name_internal = name.toLowerCase().replace(/ /g, "_");
			name_caching =
				name_internal + this._renderingEngine.environmentMapResolution;
			// HDR maps are prefiltered on load, so each filtering is cached on its own
			const isHDR =
				this._environmentMapNamesHDR.indexOf(name_internal) >= 0 ||
				((name.startsWith("https://") || name.startsWith("http://")) &&
					name.endsWith(".hdr"));
			if (
				isHDR &&
				this._renderingEngine.environmentMapFiltering ===
					ENVIRONMENT_MAP_FILTERING.GAUSSIAN
			)
				name_caching += "_" + ENVIRONMENT_MAP_FILTERING.GAUSSIAN;
		} else {
			if (name.length !== 6) {
				this.notify(eventId, true);
				throw new ShapeDiverViewerEnvironmentMapError(
					"EnvironmentMapLoader.load: Was not able to load environment map, exactly 6 files are needed in the array.",
					name,
				);
			}
			name_internal = JSON.stringify(name, null, 0);
			name_caching = name_internal;
		}

		// check if environment map is already cached
		for (const environmentMap in this._environmentMaps)
			if (environmentMap === name_caching)
				return this._environmentMaps[environmentMap];

		try {
			// define urls for 6 cube images ourselves
			if (!Array.isArray(name)) {
				url = [];
				let i;
				if (this._environmentMapNamesHDR.indexOf(name_internal) >= 0) {
					let url_hdr =
						"https://viewer.shapediver.com/v3/envmaps/1k/" +
						name_internal +
						"_1k.hdr";
					if (this._environmentMapNamesHDRCustom.indexOf(name) >= 0)
						url_hdr =
							"https://viewer.shapediver.com/v3/envmaps/custom/" +
							name +
							".hdr";
					else if (
						this._environmentMapNamesHDRKhronos.indexOf(
							name_internal,
						) >= 0
					)
						url_hdr =
							"https://viewer.shapediver.com/v3/envmaps/khronos/" +
							name_internal +
							".hdr";

					this._environmentMapHDR.push(url_hdr);
					return this.loadEnvironmentMap(
						name_caching,
						url_hdr,
						eventId,
					);
				} else if (
					this._environmentMapNamesJPG.indexOf(name_internal) >= 0
				) {
					// found in list of available environment maps with file type jpg
					for (i = 0; i < this._environmentMapFilenames.length; i++)
						url.push(
							"https://viewer.shapediver.com/v2/envmaps/" +
								this._renderingEngine.environmentMapResolution +
								"/" +
								name_internal +
								"/" +
								this._environmentMapFilenames[i] +
								".jpg",
						);
				} else if (
					name.startsWith("https://") ||
					name.startsWith("http://")
				) {
					if (name.endsWith(".hdr")) {
						this._environmentMapHDR.push(name);
						return this.loadEnvironmentMap(
							name_caching,
							name,
							eventId,
						);
					} else {
						if (!name.endsWith("/")) name += "/";

						for (
							i = 0;
							i < this._environmentMapFilenames.length;
							i++
						)
							url.push(
								name +
									this._environmentMapFilenames[i] +
									".jpg",
							);
					}
				} else {
					this.notify(eventId, true);
					throw new ShapeDiverViewerEnvironmentMapError(
						"EnvironmentMapLoader.load: Was not able to load environment map, format not supported.",
						name,
					);
				}
			} else {
				url = name;
			}

			return this.loadEnvironmentMap(name_caching, url, eventId);
		} catch (e) {
			this.notify(eventId, true);
			throw e;
		}
	}

	/**
	 * Creates the id of a loading task that the caller ends with {@link endTask}.
	 */
	public createTaskId(): string {
		const id = this._uuidGenerator.create();
		this._externalTaskIds.set(id, false);
		return id;
	}

	/**
	 * Ends the loading task of a {@link loadEnvMap} call whose map is not the
	 * map of the viewport (for example the gem environment map). Never signals
	 * that the environment map of the viewport is loaded.
	 *
	 * @param eventId the id that was passed to {@link loadEnvMap}
	 * @param failed the load failed: cancels the task, unless a failure path of
	 * {@link loadEnvMap} has cancelled it already
	 */
	public endTask(eventId: string, failed = false) {
		const cancelled = this._externalTaskIds.get(eventId) === true;
		this._externalTaskIds.delete(eventId);
		if (cancelled) return;
		if (failed) {
			this.notify(eventId, true);
		} else {
			this.notify(eventId, false, false);
		}
	}

	/**
	 * In case one of our new custom HDR environment maps is loaded, the content is an url to the HDR file.
	 * We extract the name of the environment map from the url and return it.
	 *
	 * @param input
	 * @returns
	 */
	public reconstructSavedEnvironmentMapContent(
		input: string | string[],
	): string | string[] {
		if (
			!Array.isArray(input) &&
			input.startsWith(
				"https://viewer.shapediver.com/v3/envmaps/custom/",
			) &&
			input.endsWith(".hdr")
		) {
			const parts = input.split("/");
			const name = parts[parts.length - 1].split(".")[0];
			if (this._environmentMapNamesHDRCustom.indexOf(name) >= 0)
				return name;
		}
		return input;
	}

	// #endregion Public Methods (4)

	// #region Private Methods (4)

	private async assignEnvironmentMap(
		name: string,
		type: ENVIRONMENT_MAP_TYPE,
		eventId: string,
		loadId: number,
	) {
		if (name in this._environmentMaps === false) return;
		const isBuiltIn = this._environmentMaps[name].isBuiltIn === true;
		const map = await this._environmentMaps[name].map;
		// the viewport closed while the map was loading: its task was cancelled
		if (this._disposed) return;
		// a newer load was started while this one was loading, for example by a change
		// of the filtering right after the map: the newer one is assigned, not this one
		if (loadId !== this._loadCount) {
			// end the task, but only the newer load signals that the map is ready
			this.notify(eventId, false, false);
			return;
		}
		// set after the map resolved, so that type and flag always match the assigned map
		this._type = type;
		this._isBuiltInEnvironmentMap = isBuiltIn;
		// set the environment map in the material loader
		this._renderingEngine.materialLoader.assignEnvironmentMapIrradianceMirror(
			!this._renderingEngine.threeJsOrientationApplied,
		);
		this._renderingEngine.materialLoader.assignEnvironmentMap(map, type);
		// the background rotation has to be updated even if there are no materials
		this._renderingEngine.materialLoader.assignEnvironmentMapRotation(
			this._renderingEngine.effectiveEnvironmentMapRotation,
		);
		// set the currently used environment map for all ThreejsData in the scene tree
		assignEnvironmentMapForThreeJsData(
			map,
			type,
			this._renderingEngine.environmentMapIntensity,
			this._renderingEngine.effectiveEnvironmentMapRotation,
		);
		this._envMap = map;
		this._renderingEngine.sceneTreeManager.recordChannel("environment");
		this.notify(eventId);
		// Trigger a render to ensure the newly assigned environment map is drawn.
		// The beauty render countdown may have already expired by the time the map
		// resolves (especially with Fetch, which adds async microtask hops compared
		// to Axios), so without this the viewport would not update until the next
		// camera movement or scene change.
		this._renderingEngine.renderingManager.render();
	}

	private assignTextureEncoding() {
		for (const e in this._environmentMaps) {
			if (this._environmentMaps[e]) {
				if (this._environmentMaps[e].resolved === true) {
					this._environmentMaps[e].map.then((m) => {
						if (m instanceof THREE.Texture) {
							m.dispose();
							m.colorSpace = this._textureEncoding;
							m.needsUpdate = true;
						}
					});
				}
			}
		}
	}

	/**
	 * The PMREM generator for the given filtering. The Gaussian one is only
	 * created when it is first used.
	 */
	private getPmremGenerator(
		filtering: ENVIRONMENT_MAP_FILTERING,
	): ViewerPMREMGenerator {
		// after close, the disposed generator rejects every prepare
		if (filtering !== ENVIRONMENT_MAP_FILTERING.GAUSSIAN || this._disposed)
			return this._pmremGenerator;
		if (!this._gaussianPmremGenerator)
			this._gaussianPmremGenerator = new GaussianPMREMGenerator(
				this._renderingEngine.renderer,
			);
		return this._gaussianPmremGenerator;
	}

	private loadEnvironmentMap(
		name: string,
		url: string | string[],
		eventId: string,
	): {
		name: string;
		map: Promise<THREE.CubeTexture | THREE.Texture | null>;
		type: ENVIRONMENT_MAP_TYPE;
	} {
		// read now: the cache entry is named after the filtering at the time of the call
		const filtering = this._renderingEngine.environmentMapFiltering;
		this._environmentMaps[name] = {
			name,
			type: !Array.isArray(url)
				? ENVIRONMENT_MAP_TYPE.HDR
				: ENVIRONMENT_MAP_TYPE.LDR,
			isBuiltIn:
				!Array.isArray(url) &&
				url.startsWith("https://viewer.shapediver.com/v3/envmaps/"),
			map: new Promise<THREE.CubeTexture | THREE.Texture | null>(
				async (resolve, reject) => {
					try {
						if (!Array.isArray(url)) {
							const pmremGenerator =
								this.getPmremGenerator(filtering);
							// the programs link while the file downloads and decodes
							pmremGenerator
								.prepare(expectedHdrCubeSize(url), "equirect")
								.catch(() => {});
							const response: HttpResponse<ArrayBuffer> =
								(await this._httpClient.get(
									url,
									undefined,
									true,
								)) as HttpResponse<ArrayBuffer>;
							// in a worker where possible; the cached response stays intact
							const decoded = await getRgbeDecoder().decode(
								response.data,
							);
							// resolves at once if the size was guessed right
							await pmremGenerator.prepare(
								decoded.width / 4,
								"equirect",
							);
							const texture = createHdrTexture(decoded);
							const target =
								pmremGenerator.fromEquirectangular(texture);
							const map = target.texture;
							texture.dispose();
							pmremGenerator.releaseTargets();
							// SS-10504: the prefiltered map is the content of
							// a render target, which a context loss empties.
							// The source is not kept: the HTTP client usually
							// still caches the response, else it is fetched.
							this._environmentMaps[name].refill = async () => {
								const response: HttpResponse<ArrayBuffer> =
									(await this._httpClient.get(
										url,
										undefined,
										true,
									)) as HttpResponse<ArrayBuffer>;
								const decoded = await getRgbeDecoder().decode(
									response.data,
								);
								// the viewport closed meanwhile
								if (this._disposed) return;
								const source = createHdrTexture(decoded);
								try {
									pmremGenerator.refill(source, target);
								} finally {
									source.dispose();
									pmremGenerator.releaseTargets();
								}
							};
							this._environmentMaps[name].resolved = true;
							resolve(map);
						} else {
							const promises: Promise<
								HttpResponse<ArrayBuffer>
							>[] = [];
							url.forEach((u) =>
								promises.push(
									this._httpClient.get(
										u,
										undefined,
										true,
									) as Promise<HttpResponse<ArrayBuffer>>,
								),
							);
							const responses = await Promise.all(promises);

							const urls = responses.map((response) => {
								const arrayBufferView = new Uint8Array(
									response.data,
								);
								const blob = new Blob([arrayBufferView], {
									type: response.headers["content-type"],
								});
								return URL.createObjectURL(blob);
							});

							new THREE.CubeTextureLoader().load(
								urls,
								(map: THREE.CubeTexture) => {
									map.colorSpace = THREE.SRGBColorSpace;
									map.format = THREE.RGBAFormat;
									map.mapping = THREE.CubeReflectionMapping;
									urls.forEach((u) => URL.revokeObjectURL(u));
									// three.js prefilters six-image maps in the first frame
									// that uses them; its programs are linked before that
									this._pmremGenerator
										.prepare(
											(map.images[0] as {width: number})
												.width,
											"cubemap",
										)
										.then(
											() => {
												// prepare created the intermediate
												// target object; three.js prefilters
												// with its own generator
												this._pmremGenerator.releaseTargets();
												this._environmentMaps[
													name
												].resolved = true;
												resolve(map);
											},
											(e) => {
												this.notify(eventId, true);
												// closed viewport: nothing to report
												if (this._disposed) {
													map.dispose();
													resolve(null);
												} else reject(e);
											},
										);
								},
								() => {},
								(error) => reject(error),
							);
						}
					} catch (e) {
						this.notify(eventId, true);
						// the viewport closed meanwhile: nothing to report, and
						// material maps (MaterialLoader) do not reject unhandled
						if (this._disposed) resolve(null);
						else reject(e);
					}
				},
			),
		};
		// Counted until the map arrived or failed. Registered first, so the
		// count is down before the map is assigned to the scene or a material.
		this._pendingMaps++;
		const settled = () => {
			this._pendingMaps--;
		};
		this._environmentMaps[name].map.then(settled, settled);
		return this._environmentMaps[name];
	}

	private notify(eventId: string, failed = false, mapAssigned = true) {
		let event: ITaskEvent;
		if (failed) {
			if (this._externalTaskIds.has(eventId))
				this._externalTaskIds.set(eventId, true);
			event = {
				type: TASK_TYPE.ENVIRONMENT_MAP_LOADING,
				id: eventId,
				progress: 1,
				status: "Loading of EnvironmentMap failed",
			};
			this._eventEngine.emitEvent(EVENTTYPE.TASK.TASK_CANCEL, event);
		} else {
			event = {
				type: TASK_TYPE.ENVIRONMENT_MAP_LOADING,
				id: eventId,
				progress: 1,
				status: "Loaded EnvironmentMap",
			};
			if (
				mapAssigned &&
				this._stateEngine.viewportEngines[this._renderingEngine.id]
			) {
				this._stateEngine.viewportEngines[
					this._renderingEngine.id
				]!.environmentMapLoaded.resolve(true);
				this._stateEngine.viewportEngines[
					this._renderingEngine.id
				]!.environmentMapLoaded = new StatePromise();
			}
			this._eventEngine.emitEvent(EVENTTYPE.TASK.TASK_END, event);
		}
	}

	// #endregion Private Methods (4)
}
