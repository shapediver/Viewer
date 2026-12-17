import {
	addListener,
	AttributeData,
	EVENTTYPE_DRAWING_TOOLS,
	GeometryData,
	type ITreeNode,
	type IViewportApi,
	MapData,
	MaterialBasicLineData,
	MaterialEngine,
	MaterialMultiPointData,
	PrimitiveData,
	removeListener,
} from "@shapediver/viewer";
import {type RayTraceResult} from "@shapediver/viewer.rendering-engine.intersection-restriction-engine";
import {MultiPointsMaterial} from "@shapediver/viewer.rendering-engine.rendering-engine-threejs";
import {EventEngine, type IEvent} from "@shapediver/viewer.shared.services";
import {
	type IGeometryData,
	type IMapData,
	type IMaterialBasicLineDataProperties,
	type IMaterialMultiPointDataProperties,
	MATERIAL_ALPHA,
	PRIMITIVE_MODE,
} from "@shapediver/viewer.shared.types";
import {vec3} from "gl-matrix";
import * as THREE from "three";
import {type DrawingToolsEventResponseMapping} from "../../../interfaces/events/EventResponseMapping";
import {type IDrawingToolsEvent} from "../../../interfaces/events/IDrawingToolsEvent";
import {
	type DefaultTextures,
	MATERIAL_INDEX,
	type PointsData,
	type Settings,
} from "../../../interfaces/IDrawingToolsManager";
import {DrawingToolsManager} from "../../DrawingToolsManager";
import {GeometryManager} from "./GeometryManager";
import {removeClosingPoint} from "./helpers/removeClosingPoint";
export class GeometryState {
	// #region Properties (16)

	readonly #drawingToolsId: string;
	readonly #drawingToolsManager: DrawingToolsManager;
	readonly #eventListenerTokens: string[] = [];
	readonly #eventEngine: EventEngine = EventEngine.instance;
	readonly #geometryManager: GeometryManager;
	readonly #parentNode: ITreeNode;
	readonly #settings: Settings;
	readonly #viewport: IViewportApi;

	#closeLoop: boolean = false;
	#defaultTextures: DefaultTextures;
	#geometryDataLines?: IGeometryData;
	#geometryDataPoints!: IGeometryData;
	#indicesArrayLines?: Uint8Array | null;
	#materialIndexArray: number[] = [];
	#positionArray!: Float32Array;
	#metadataArray: (RayTraceResult | undefined)[] = [];
	#positionIndexArray!: Float32Array;
	#temporaryIndices: number[] = [];
	#wasWithinMinimumMaximumPointsRange: boolean = false;

	// #endregion Properties (16)

	// #region Constructors (1)

	constructor(
		drawingToolsManager: DrawingToolsManager,
		geometryManager: GeometryManager,
	) {
		this.#geometryManager = geometryManager;

		this.#drawingToolsId = drawingToolsManager.uuid;
		this.#drawingToolsManager = drawingToolsManager;
		this.#settings = drawingToolsManager.settings;
		this.#viewport = drawingToolsManager.viewport;
		this.#parentNode = geometryManager.parentNode;

		this.#defaultTextures = drawingToolsManager.defaultTextures;

		this.#eventListenerTokens.push(
			addListener(EVENTTYPE_DRAWING_TOOLS.ADDED, (e: IEvent) => {
				const event =
					e as DrawingToolsEventResponseMapping[EVENTTYPE_DRAWING_TOOLS.ADDED];
				if (event.drawingToolsId !== this.#parentNode.id) return;
				if (event.temporary === false) {
					if (event.index !== undefined) {
						// shift the temporary indices
						this.#temporaryIndices = this.#temporaryIndices.map(
							(i) => (i > event.index! ? i + 1 : i),
						);
					} else if (event.indices !== undefined) {
						this.#temporaryIndices = this.#temporaryIndices.map(
							(i) => {
								let shift = 0;
								for (const index of event.indices!) {
									if (i > index) shift++;
								}
								return i + shift;
							},
						);
					}
				} else if (event.temporary === true) {
					if (event.index !== undefined) {
						this.#temporaryIndices.push(event.index!);
					} else if (event.indices !== undefined) {
						this.#temporaryIndices.push(...event.indices!);
					}
				}
			}),
		);

		this.#eventListenerTokens.push(
			addListener(EVENTTYPE_DRAWING_TOOLS.REMOVED, (e: IEvent) => {
				const event =
					e as DrawingToolsEventResponseMapping[EVENTTYPE_DRAWING_TOOLS.REMOVED];
				if (event.drawingToolsId !== this.#parentNode.id) return;
				if (event.temporary === false) {
					if (event.index !== undefined) {
						// shift the temporary indices
						this.#temporaryIndices = this.#temporaryIndices.map(
							(i) => (i > event.index! ? i - 1 : i),
						);
					} else if (event.indices !== undefined) {
						this.#temporaryIndices = this.#temporaryIndices.map(
							(i) => {
								let shift = 0;
								for (const index of event.indices!) {
									if (i > index) shift++;
								}
								return i - shift;
							},
						);
					}
				} else if (event.temporary === true) {
					if (event.index !== undefined) {
						this.#temporaryIndices = this.#temporaryIndices.filter(
							(i) => i !== event.index!,
						);
					} else if (event.indices !== undefined) {
						this.#temporaryIndices = this.#temporaryIndices.filter(
							(i) => !event.indices!.includes(i),
						);
					}
				}
			}),
		);
	}

	// #endregion Constructors (1)

	// #region Public Getters And Setters (12)

	public get closeLoop(): boolean {
		return this.#closeLoop;
	}

	public set closeLoop(value: boolean) {
		this.#closeLoop = value;
		this.updateData(this.#positionArray, this.#metadataArray, true);
	}

	public get geometryData(): IGeometryData {
		return this.#geometryDataPoints;
	}

	public get geometryDataLines(): IGeometryData | undefined {
		return this.#geometryDataLines;
	}

	public get geometryDataPoints(): IGeometryData {
		return this.#geometryDataPoints;
	}

	public get indicesArrayLines(): Uint8Array | null | undefined {
		return this.#indicesArrayLines;
	}

	public get materialIndexArray(): number[] {
		return this.#materialIndexArray;
	}

	public get metadataArray(): (RayTraceResult | undefined)[] {
		return this.#metadataArray;
	}

	public get pointsLength(): number {
		return this.#positionArray.length / 3;
	}

	public get positionArray(): Float32Array {
		return this.#positionArray;
	}

	public get positionIndexArray(): Float32Array {
		return this.#positionIndexArray;
	}

	public get wasWithinMinimumMaximumPointsRange(): boolean {
		return this.#wasWithinMinimumMaximumPointsRange;
	}

	public set wasWithinMinimumMaximumPointsRange(value: boolean) {
		this.#wasWithinMinimumMaximumPointsRange = value;
	}

	// #endregion Public Getters And Setters (12)

	// #region Public Methods (17)

	public canAddPoint(number: number = 1): boolean {
		if (
			this.wasWithinMinimumMaximumPointsRange === true &&
			this.#settings.geometry.strictMinMaxPoints === true
		) {
			return (
				this.#settings.geometry.maxPoints !== undefined &&
				this.pointsLength + number <= this.#settings.geometry.maxPoints
			);
		}
		return true;
	}

	public canRemovePoint(number: number = 1): boolean {
		if (
			this.wasWithinMinimumMaximumPointsRange === true &&
			this.#settings.geometry.strictMinMaxPoints === true
		) {
			return (
				this.#settings.geometry.minPoints !== undefined &&
				this.pointsLength - number >= this.#settings.geometry.minPoints
			);
		}
		return true;
	}

	public checkMaximumNumberOfPoints(number?: number): boolean {
		if (number === undefined) number = this.#positionArray.length / 3;
		if (this.#settings.geometry.maxPoints === undefined) return true;
		return number <= this.#settings.geometry.maxPoints;
	}

	public checkMinimumNumberOfPoints(number?: number): boolean {
		if (number === undefined) number = this.#positionArray.length / 3;
		if (this.#settings.geometry.minPoints === undefined) return true;
		return number >= this.#settings.geometry.minPoints;
	}

	public checkNumberOfPoints(number?: number): boolean {
		return (
			this.checkMinimumNumberOfPoints(number) &&
			this.checkMaximumNumberOfPoints(number)
		);
	}

	public close() {
		this.#eventListenerTokens.forEach((token) => removeListener(token));
		this.#eventListenerTokens.length = 0;
		this.#parentNode.removeData(this.#geometryDataPoints);

		if (this.#geometryDataLines)
			this.#parentNode.removeData(this.#geometryDataLines);
	}

	public convertToFloat32Array(points: PointsData): Float32Array {
		const positionArray = new Float32Array(points.length * 3);
		for (let i = 0; i < points.length; i++) {
			positionArray.set(points[i], i * 3);
		}
		return positionArray;
	}

	/**
	 * Creates the indices array for the lines
	 * Each line segment consists of two indices, start and end point
	 *
	 * optionally connect the last point with the first point
	 */
	public createLineIndices(loop: boolean): Uint8Array | undefined {
		if (!this.#geometryDataLines) return;

		const positionArrayLength = this.#positionArray.length / 3;

		if (positionArrayLength < 1) return;

		const segmentCount = positionArrayLength - 1;
		let indicesArrayLines = new Uint8Array(segmentCount * 2);

		// create indices array with direct writes (avoids temp [i, i+1] arrays per iteration)
		for (let i = 0; i < segmentCount; i++) {
			const offset = i * 2;
			indicesArrayLines[offset] = i;
			indicesArrayLines[offset + 1] = i + 1;
		}

		if (loop) {
			// connect the last point with the first point
			const tempIndicesArray = new Uint8Array(
				indicesArrayLines.length + 2,
			);
			tempIndicesArray.set(indicesArrayLines);
			tempIndicesArray[indicesArrayLines.length] =
				positionArrayLength - 1;
			tempIndicesArray[indicesArrayLines.length + 1] = 0;
			indicesArrayLines = tempIndicesArray;
		}

		return indicesArrayLines;
	}

	public getPointCount(): number {
		return this.pointsLength;
	}

	public getPointsData(): PointsData {
		const points = [];
		for (let i = 0; i < this.#positionArray.length; i += 3) {
			points.push([
				this.#positionArray[i],
				this.#positionArray[i + 1],
				this.#positionArray[i + 2],
			]);
		}
		return points;
	}

	public getPosition(index: number): vec3 {
		return vec3.fromValues(
			this.#positionArray[index * 3]!,
			this.#positionArray[index * 3 + 1]!,
			this.#positionArray[index * 3 + 2]!,
		);
	}

	public init() {
		const geometryProperties = this.#settings.geometry!;
		const points = geometryProperties.points;

		if (geometryProperties.points.length > 0) {
			if (geometryProperties.mode === "lines") {
				// as in Rhino a closed line is a polyline with the first and last
				// point being the same, the closing point is not stored
				if (removeClosingPoint(points).length !== points.length)
					points.pop();
			}

			this.#positionArray = new Float32Array(points.length * 3);
			// Build a map of all incoming points so applyConstraints can evaluate
			// size constraints against other points without touching geometryState
			// (which is not yet available at this point in construction).
			const allIncoming = new Map<number, vec3>(
				points.map(
					(p, i) =>
						[i, vec3.fromValues(p[0], p[1], p[2])] as [
							number,
							vec3,
						],
				),
			);
			const constrained = ([] as number[]).concat(
				...points.map((p, i) => {
					const overrides = new Map(allIncoming);
					overrides.delete(i);
					return Array.from(
						this.#drawingToolsManager.applyConstraints(
							vec3.fromValues(p[0], p[1], p[2]),
							i,
							overrides,
						),
					);
				}),
			);
			this.#positionArray.set(constrained);
			this.#metadataArray = new Array(points.length).fill(undefined);
		} else {
			this.#positionArray = new Float32Array();
		}

		this.#geometryDataPoints = new GeometryData(
			new PrimitiveData({
				POSITION: new AttributeData(
					this.#positionArray,
					3,
					12,
					0,
					4,
					false,
					this.#positionArray.length,
				),
			}),
			PRIMITIVE_MODE.POINTS,
		);
		this.#geometryDataPoints.renderOrder = 1000;

		if (geometryProperties.mode !== "points") {
			this.#indicesArrayLines = new Uint8Array();
			this.#geometryDataLines = new GeometryData(
				new PrimitiveData(
					{
						POSITION: new AttributeData(
							this.#positionArray,
							3,
							12,
							0,
							4,
							false,
							this.#positionArray.length,
						),
					},
					new AttributeData(
						this.#indicesArrayLines,
						1,
						2,
						0,
						2,
						false,
						0,
					),
				),
				PRIMITIVE_MODE.LINES,
			);
			this.#geometryDataLines.renderOrder = 999;
			// a temporary move writes the vertices of the drawn lines in
			// place, which a static batch would not see
			this.#geometryDataLines.batchable = false;
			this.#parentNode.addData(this.#geometryDataLines);

			if (
				this.#settings.geometry.close &&
				this.checkNumberOfPoints(points.length)
			)
				this.#closeLoop = true;
			this.#indicesArrayLines = this.createLineIndices(
				this.#closeLoop ||
					(this.#settings.geometry.close &&
						this.#settings.geometry.autoClose),
			);
		}

		this.#parentNode.addData(this.#geometryDataPoints);

		// create material index array
		this.#materialIndexArray = new Array(1024).fill(0);

		// Apply DISABLED material for any disabled points
		const disabledPoints = this.#settings.geometry.disabledPoints;
		if (disabledPoints) {
			for (const idx of disabledPoints) {
				this.#materialIndexArray[idx] = MATERIAL_INDEX.DISABLED;
			}
		}

		this.#geometryDataPoints.material = new MaterialMultiPointData(
			Object.assign(
				{
					materialIndexDataMap: new MapData(new Image(), {
						asData: true,
						data: this.#materialIndexArray,
					}),
					materialIndexDataMapSize: 1024,
					alphaMode: MATERIAL_ALPHA.BLEND,
					depthTest: false,
					depthWrite: false,
					transparent: true,
				},
				this.#settings.visualization.points,
			) as unknown as IMaterialMultiPointDataProperties,
		);
		const updateMaterialVariation = (
			variations: string[],
			map: IMapData,
		) => {
			for (const v of variations) {
				(
					this.#geometryDataPoints.material as unknown as {
						[key: string]: unknown;
					}
				)[v as keyof MaterialMultiPointData] = map;
			}
			(
				this.#geometryDataPoints.material as MaterialMultiPointData
			).updateVersion();
			this.#geometryDataPoints.updateVersion();
		};

		const variations = [
			"map_0",
			"map_1",
			"map_2",
			"map_3",
			"map_4",
			"map_5",
			"map_6",
			"map_7",
		];

		if (this.#defaultTextures.variation_0 instanceof MapData) {
			updateMaterialVariation(
				variations,
				this.#defaultTextures.variation_0,
			);
		} else {
			(this.#defaultTextures.variation_0 as Promise<IMapData>).then(
				(map) => {
					updateMaterialVariation(variations, map);
				},
			);
		}

		// Override specific map slots with any URL strings supplied in the settings.
		// Object.assign above copies the raw string values but they are overwritten
		// by the default-texture pass above, so we need to load and re-apply them.
		const pointSettings = this.#settings.visualization.points as Record<
			string,
			unknown
		>;

		// if a single "map" property is provided, use it for all variations
		if (pointSettings["map"]) {
			const mapValue = pointSettings["map"];
			if (typeof mapValue === "string") {
				MaterialEngine.instance.loadMap(mapValue).then((map) => {
					if (map) updateMaterialVariation(variations, map);
				});
			}
		}

		// if specific "map_0" to "map_7" properties are provided, use them for the corresponding variations
		for (const key of variations) {
			const settingValue = pointSettings[key];
			if (typeof settingValue === "string") {
				MaterialEngine.instance.loadMap(settingValue).then((map) => {
					if (map) updateMaterialVariation([key], map);
				});
			}
		}

		if (this.#geometryDataLines) {
			this.#geometryDataLines.material = new MaterialBasicLineData(
				Object.assign(
					{
						alphaMode: MATERIAL_ALPHA.BLEND,
						depthTest: false,
						depthWrite: false,
						transparent: true,
					},
					this.#settings.visualization.lines,
				) as unknown as IMaterialBasicLineDataProperties,
			);
		}

		this.updateData(this.#positionArray, this.#metadataArray);
	}

	public makePointPersistent(index: number, recordHistory = true): void {
		// check if the number of points is within the minimum and maximum range
		this.wasWithinMinimumMaximumPointsRange = this.checkNumberOfPoints();

		// remove from the temporary indices
		this.#temporaryIndices = this.#temporaryIndices.filter(
			(i) => i !== index,
		);

		this.#eventEngine.emitEvent(EVENTTYPE_DRAWING_TOOLS.GEOMETRY_CHANGED, {
			viewportId: this.#viewport.id,
			drawingToolsId: this.#drawingToolsId,
			points: this.getPointsData(),
			metaData: this.#metadataArray,
			temporary: false,
			recordHistory,
		} as IDrawingToolsEvent);
	}

	public updateData(
		positionArray: Float32Array,
		metadataArray: (RayTraceResult | undefined)[],
		temporary: boolean = false,
		fromHistory: boolean = false,
		recordHistory?: boolean,
	): void {
		this.#positionArray = positionArray;
		this.#metadataArray = metadataArray;
		this.#positionIndexArray = this.createAndSetPositionIndexArray();
		// Note: createAndSetPositionIndexArray() above already creates and assigns
		// POSITION_INDEX AttributeData for both points and lines, so we only need
		// to update the POSITION attribute here.

		this.geometryDataPoints.primitive.attributes["POSITION"] =
			new AttributeData(
				this.#positionArray,
				this.geometryDataPoints.primitive.attributes["POSITION"]
					.itemSize,
				this.geometryDataPoints.primitive.attributes["POSITION"]
					.itemBytes,
				this.geometryDataPoints.primitive.attributes["POSITION"]
					.byteOffset,
				this.geometryDataPoints.primitive.attributes["POSITION"]
					.elementBytes,
				this.geometryDataPoints.primitive.attributes["POSITION"]
					.normalized,
				this.geometryDataPoints.primitive.attributes["POSITION"].count -
					1,
			);
		this.geometryDataPoints.updateVersion();
		this.geometryDataPoints.primitive.updateVersion();

		if (this.geometryDataLines) {
			this.#indicesArrayLines = this.createLineIndices(
				this.#closeLoop ||
					(this.#settings.geometry.close &&
						this.#settings.geometry.autoClose),
			);
			if (this.#indicesArrayLines) {
				this.geometryDataLines.primitive.indices = new AttributeData(
					this.#indicesArrayLines,
					this.geometryDataLines.primitive.indices!.itemSize,
					this.geometryDataLines.primitive.indices!.itemBytes,
					this.geometryDataLines.primitive.indices!.byteOffset,
					this.geometryDataLines.primitive.indices!.elementBytes,
					this.geometryDataLines.primitive.indices!.normalized,
					this.#indicesArrayLines.length,
				);
			}
			this.geometryDataLines.primitive.attributes["POSITION"] =
				new AttributeData(
					this.#positionArray,
					this.geometryDataLines.primitive.attributes["POSITION"]
						.itemSize,
					this.geometryDataLines.primitive.attributes["POSITION"]
						.itemBytes,
					this.geometryDataLines.primitive.attributes["POSITION"]
						.byteOffset,
					this.geometryDataLines.primitive.attributes["POSITION"]
						.elementBytes,
					this.geometryDataLines.primitive.attributes["POSITION"]
						.normalized,
					this.geometryDataLines.primitive.attributes["POSITION"]
						.count - 1,
				);
			// Note: POSITION_INDEX for lines is already set by createAndSetPositionIndexArray()
			this.geometryDataLines.updateVersion();
			this.geometryDataLines.primitive.updateVersion();
		}

		if (temporary === false) {
			// check if the number of points is within the minimum and maximum range
			this.wasWithinMinimumMaximumPointsRange =
				this.checkNumberOfPoints();
		}

		this.#eventEngine.emitEvent(EVENTTYPE_DRAWING_TOOLS.GEOMETRY_CHANGED, {
			viewportId: this.#viewport.id,
			drawingToolsId: this.#drawingToolsId,
			points: this.getPointsData(),
			metaData: this.#metadataArray,
			temporary,
			fromHistory,
			recordHistory,
		} as IDrawingToolsEvent);
	}

	public updateDataFromHistory(
		points: PointsData,
		metadataArray: RayTraceResult[],
	): void {
		const positionArray = this.convertToFloat32Array(points);
		this.updateData(positionArray, metadataArray, false, true);
	}

	public updateMaterialIndexArray(materialIndexArray: number[]): void {
		this.#materialIndexArray = materialIndexArray;

		// the THREE object only exists once the viewport converted the scene,
		// before that the material data below is the only state
		const threeJsPointsGeometry = this.#geometryDataPoints.convertedObject[
			this.#viewport.id
		] as THREE.Points | undefined;
		const material = threeJsPointsGeometry?.material as
			| MultiPointsMaterial
			| undefined;
		const materialIndexDataTexture = material?.materialIndexDataTexture;
		const materialIndexData = materialIndexDataTexture?.image.data;
		if (material && materialIndexDataTexture && materialIndexData) {
			for (let i = 0; i < this.#materialIndexArray.length; i++)
				materialIndexData[i] = this.#materialIndexArray[i];
			materialIndexDataTexture.needsUpdate = true;
			material.needsUpdate = true;
		}

		(((
			this.#geometryDataPoints.material as MaterialMultiPointData
		).materialIndexDataMap = new MapData(new Image(), {
			asData: true,
			data: this.#materialIndexArray,
		})),
			this.#geometryDataPoints.material!.updateVersion());
	}

	// #endregion Public Methods (17)

	// #region Private Methods (1)

	private createAndSetPositionIndexArray(): Float32Array {
		const positionIndexArray = new Float32Array(
			this.#positionArray.length / 3,
		);
		// fill position index array with indices (direct write, avoids temp arrays from set([i], i))
		for (let i = 0; i < positionIndexArray.length; i++) {
			positionIndexArray[i] = i;
		}

		this.#positionIndexArray = positionIndexArray;
		this.#geometryDataPoints.primitive.attributes["POSITION_INDEX"] =
			new AttributeData(
				this.#positionIndexArray,
				1,
				1,
				0,
				1,
				true,
				this.#positionIndexArray.length,
				[0],
				[this.#positionIndexArray.length],
			);
		if (this.#geometryDataLines)
			this.#geometryDataLines.primitive.attributes["POSITION_INDEX"] =
				new AttributeData(
					this.#positionIndexArray,
					1,
					1,
					0,
					1,
					true,
					this.#positionIndexArray.length,
					[0],
					[this.#positionIndexArray.length],
				);
		return positionIndexArray;
	}

	// #endregion Private Methods (1)
}
