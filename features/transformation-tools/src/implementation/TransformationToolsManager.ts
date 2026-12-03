import * as THREE from "three";

import {Box, type IViewportApi, SessionApiData} from "@shapediver/viewer";
import {
	type IRestrictionManager,
	RestrictionManager,
	type RestrictionProperties,
} from "@shapediver/viewer.rendering-engine.intersection-restriction-engine";
import {type IBox} from "@shapediver/viewer.shared.math";
import {
	GeometryData,
	type ITreeNode,
} from "@shapediver/viewer.shared.node-tree";
import {
	EventEngine,
	EVENTTYPE,
	EVENTTYPE_TRANSFORMATION_TOOLS,
	UuidGenerator,
} from "@shapediver/viewer.shared.services";
import {FLAG_TYPE, type IViewportEvent} from "@shapediver/viewer.shared.types";

import {mat4, vec3} from "gl-matrix";

import {type ITransformationToolsEvent} from "../interfaces/events/ITransformationToolsEvent";
import {
	type ITransformationToolsManager,
	type SettingsOptional,
} from "../interfaces/ITransformationToolsManager";

/**
 * Entries of a matrix closer to the identity than this count as the identity.
 * Computing the matrix of a tool at rest leaves rounding errors, e.g. up to
 * 4e-5 for a rectangle transform on a slanted plane, and a listener would
 * take them for a move.
 */
const IDENTITY_TOLERANCE = 1e-4;

/**
 * Translation tolerance per unit of distance of the object from the origin.
 * The translation of a tool at rest is off by about 2-3e-8 times that
 * distance (float32 coordinates), so 1e-6 leaves a margin of more than 30
 * and still lets a move of 0.015 units at 15,000 units through.
 */
const TRANSLATION_TOLERANCE = 1e-6;

/**
 * The identity matrix if the given matrix is the identity up to rounding
 * errors (see {@link IDENTITY_TOLERANCE}), the given matrix otherwise.
 * The matrix is snapped as a whole: one entry outside its tolerance returns
 * the given matrix.
 *
 * @param extent The distance of the object from the origin: the rounding
 * errors of the translation grow with it (the rotation errors applied around
 * the position of the object, float32 coordinates). The translation
 * tolerance is (TRANSLATION_TOLERANCE + linear deviation) * max(1, extent):
 * the linear deviation is the largest distance of an entry of the 3x3 part
 * from the identity, because rotation noise around a far pivot shows up as
 * a translation of about that deviation times the distance.
 */
const snapToIdentity = (matrix: mat4, extent: number): mat4 => {
	const identity = mat4.create();
	let linearDeviation = 0;
	for (const i of [0, 1, 2, 4, 5, 6, 8, 9, 10])
		linearDeviation = Math.max(
			linearDeviation,
			Math.abs(matrix[i] - identity[i]),
		);
	for (let i = 0; i < 16; i++) {
		// the translation (identity 0) against the distance of the object,
		// the other entries relative to their value
		const tolerance =
			i >= 12 && i <= 14
				? (TRANSLATION_TOLERANCE + linearDeviation) *
					Math.max(1, extent)
				: IDENTITY_TOLERANCE * Math.max(1, Math.abs(matrix[i]));
		if (Math.abs(matrix[i] - identity[i]) > tolerance) return matrix;
	}
	return identity;
};

/**
 * The largest absolute coordinate of the bounding box of the node, 0 if the
 * node has no bounding box.
 */
const extentOf = (node: ITreeNode): number => {
	const box = node.boundingBox;
	if (!box || box.isEmpty()) return 0;
	return Math.max(...[...box.min, ...box.max].map(Math.abs));
};

export abstract class TransformationToolsManager implements ITransformationToolsManager {
	readonly #eventEngine: EventEngine = EventEngine.instance;
	#id: string;
	readonly #keysPressed: {[key: string]: boolean} = {};
	readonly #matrixId: string = "SD_transformation_tools_matrix";
	readonly #nodes: ITreeNode[] = [];
	readonly #parentObject: THREE.Object3D = new THREE.Object3D();
	readonly #restrictionManager?: IRestrictionManager;
	#singleNode: boolean;
	readonly #uuidGenerator: UuidGenerator = UuidGenerator.instance;
	readonly #viewport: IViewportApi;

	#cameraFreezeFlag?: string;
	#canvasEventListenerToken: string;
	#closed: boolean = false;
	// the effective pause: paused by pause(), or while busy (pauseWhileBusy)
	#paused: boolean = false;
	#pausedManually: boolean = false;
	// pauseLogic ran for the current pause (it runs after the call stack)
	#pauseApplied: boolean = false;
	#pauseWhileBusy: boolean = false;
	#busy: boolean = false;
	readonly #busyModeTokens: string[] = [];
	#continuousRenderingFlag?: string;
	#continuousShadowMapUpdateFlag?: string;
	#initialOffset: vec3 = vec3.create();
	#initialObjectWorldMatrices: (THREE.Matrix4 | undefined)[] = [];
	#initialPlaceholderWorldMatrix?: THREE.Matrix4;
	#initialTransform: mat4[] = [];
	#instanceTransform: mat4[] = [];
	#pivotOffset: mat4 = mat4.create();
	#previousTransformationToolsMatrix: mat4[] = [];
	#reuseTransformation: boolean = true;
	#settings?: SettingsOptional;
	#show: boolean = true;

	protected abstract transformationToolsPlaceholderMatrix: mat4;

	constructor(
		id: string | undefined,
		viewport: IViewportApi,
		nodes: ITreeNode[],
		settings?: SettingsOptional,
	) {
		this.#id = id ?? this.#uuidGenerator.create();
		this.#viewport = viewport;
		this.#canvasEventListenerToken =
			this.#viewport.addCanvasEventListener(this);
		this.#nodes = nodes;
		this.#singleNode = nodes.length === 1;
		this.#settings = settings;

		if (this.#singleNode && settings?.restrictions !== undefined) {
			const restrictionsArray: RestrictionProperties[] = [];
			for (const restrictionId in settings.restrictions) {
				const restriction = settings.restrictions[restrictionId];
				if (!restriction) continue;
				if (!restriction.id) restriction.id = restrictionId;
				restrictionsArray.push(restriction);
			}
			this.#restrictionManager = new RestrictionManager(
				viewport,
				undefined,
				restrictionsArray,
			);
		}

		// we don't allow to change the reuseTransformation for now
		this.#reuseTransformation = settings?.reuseTransformation ?? true;

		// follow the busy mode of the viewport (see pauseWhileBusy)
		this.#pauseWhileBusy = settings?.pauseWhileBusy ?? false;
		this.#busy = this.#viewport.isBusy;
		this.#busyModeTokens.push(
			this.#eventEngine.addListener(
				EVENTTYPE.VIEWPORT.BUSY_MODE_ON,
				(e) => this.onBusyModeChange(e as IViewportEvent, true),
			),
			this.#eventEngine.addListener(
				EVENTTYPE.VIEWPORT.BUSY_MODE_OFF,
				(e) => this.onBusyModeChange(e as IViewportEvent, false),
			),
		);
		// the implementation is set up once its constructor ran
		queueMicrotask(() => this.updatePauseState());
	}

	public get closed(): boolean {
		return this.#closed;
	}

	public get id(): string {
		return this.#id;
	}

	public get paused(): boolean {
		return this.#paused;
	}

	public get pauseWhileBusy(): boolean {
		return this.#pauseWhileBusy;
	}

	public set pauseWhileBusy(value: boolean) {
		this.#pauseWhileBusy = value;
		this.updatePauseState();
	}

	public get settings(): SettingsOptional | undefined {
		return this.#settings;
	}

	public get show(): boolean {
		return this.#show;
	}

	public set show(value: boolean) {
		if (this.#show === value) return;
		this.#show = value;
		if (!this.#closed) this.showLogic(value);
	}

	protected get canvasEventListenerToken(): string {
		return this.#canvasEventListenerToken;
	}

	protected get initialOffset(): vec3 {
		return this.#initialOffset;
	}

	protected get initialTransform(): mat4[] {
		return this.#initialTransform;
	}

	protected get instanceTransform(): mat4[] {
		return this.#instanceTransform;
	}

	protected get keysPressed(): {[key: string]: boolean} {
		return this.#keysPressed;
	}

	protected get nodes(): ITreeNode[] {
		return this.#nodes;
	}

	protected get parentObject(): THREE.Object3D {
		return this.#parentObject;
	}

	protected get pivotOffset(): mat4 {
		return this.#pivotOffset;
	}

	protected get previousTransformationToolsMatrix(): mat4[] {
		return this.#previousTransformationToolsMatrix;
	}

	protected get restrictionManager(): IRestrictionManager | undefined {
		return this.#restrictionManager;
	}

	protected get reuseTransformation(): boolean {
		return this.#reuseTransformation;
	}

	protected get singleNode(): boolean {
		return this.#singleNode;
	}

	protected abstract get type(): "gumball" | "rectangleTransform";

	protected get viewport(): IViewportApi {
		return this.#viewport;
	}

	public close(): void {
		this.#closed = true;
		this.#busyModeTokens.forEach((token) =>
			this.#eventEngine.removeListener(token),
		);
		this.closeLogic();

		this.#viewport.removeCanvasEventListener(
			this.#canvasEventListenerToken,
		);
		if (this.#continuousRenderingFlag)
			this.#viewport.removeFlag(this.#continuousRenderingFlag);
		if (this.#continuousShadowMapUpdateFlag)
			this.#viewport.removeFlag(this.#continuousShadowMapUpdateFlag);
		if (this.#cameraFreezeFlag)
			this.#viewport.removeFlag(this.#cameraFreezeFlag);
	}

	public pause(): void {
		if (this.#closed) return;
		this.#pausedManually = true;
		this.updatePauseState();
	}

	public continue(): void {
		if (this.#closed) return;
		this.#pausedManually = false;
		this.updatePauseState();
	}

	/** Follow the busy mode of the viewport (see {@link pauseWhileBusy}). */
	private onBusyModeChange(event: IViewportEvent, busy: boolean): void {
		if (event.viewportId !== this.#viewport.id) return;
		this.#busy = busy;
		this.updatePauseState();
	}

	/**
	 * Evaluate the effective pause (see {@link pause} and {@link pauseWhileBusy}).
	 * The events are ignored right away, a transformation in progress is
	 * cancelled after the current call stack: a pause from within the end of
	 * a transformation (e.g. a listener of its matrix change computing a
	 * session) must not cancel the transformation which is being ended.
	 */
	private updatePauseState(): void {
		if (this.#closed) return;
		const paused =
			this.#pausedManually || (this.#pauseWhileBusy && this.#busy);
		if (paused === this.#paused) return;
		this.#paused = paused;
		if (!paused) {
			// only a pause which was applied is ended
			if (!this.#pauseApplied) return;
			this.#pauseApplied = false;
			this.continueLogic();
			return;
		}
		queueMicrotask(() => {
			if (this.#closed || !this.#paused || this.#pauseApplied) return;
			this.#pauseApplied = true;
			this.pauseLogic();
			this.toggleCameraFreeze(false);
			this.#viewport.removeRestrictedCanvasListenerToken(
				this.#canvasEventListenerToken,
			);
			this.#viewport.render();
		});
	}

	public keyPressed(key: string | string[]): boolean {
		if (Array.isArray(key)) {
			// check if one of the keys is pressed
			let result = false;
			for (let i = 0; i < key.length; i++) {
				result = result || this.keyPressCheck(key[i]);
			}
			return result;
		} else {
			return this.keyPressCheck(key);
		}
	}

	public onKeyDown(event: KeyboardEvent, pointerInCanvas: boolean): void {
		if (this.closed || this.#paused) return;
		if (!pointerInCanvas) return;
		this.#keysPressed[event.key] = true;

		this.onKeyDownLogic(event, pointerInCanvas);
	}

	public onKeyUp(event: KeyboardEvent, pointerInCanvas: boolean): void {
		if (this.closed) return;
		delete this.#keysPressed[event.key];

		this.onKeyUpLogic(event, pointerInCanvas);
	}

	public onMouseWheel(event: WheelEvent): void {}

	public onPointerCancel(event: PointerEvent): void {
		if (this.closed || this.#paused) return;

		this.onPointerCancelLogic(event);
	}

	public onPointerDown(event: PointerEvent): void {
		if (this.closed || this.#paused) return;

		this.onPointerDownLogic(event);
	}

	public onPointerEnd(event: PointerEvent): void {
		if (this.closed || this.#paused) return;

		this.onPointerEndLogic(event);
	}

	public onPointerMove(event: PointerEvent): void {
		if (this.closed || this.#paused) return;

		if (!this.#continuousRenderingFlag)
			this.#continuousRenderingFlag = this.#viewport.addFlag(
				FLAG_TYPE.CONTINUOUS_RENDERING,
			);
		if (!this.#continuousShadowMapUpdateFlag)
			this.#continuousShadowMapUpdateFlag = this.#viewport.addFlag(
				FLAG_TYPE.CONTINUOUS_SHADOW_MAP_UPDATE,
			);

		this.onPointerMoveLogic(event);
	}

	public onPointerOut(event: PointerEvent): void {
		if (this.closed) return;

		if (this.#continuousRenderingFlag) {
			this.#viewport.removeFlag(this.#continuousRenderingFlag);
			this.#continuousRenderingFlag = undefined;
		}
		if (this.#continuousShadowMapUpdateFlag) {
			this.#viewport.removeFlag(this.#continuousShadowMapUpdateFlag);
			this.#continuousShadowMapUpdateFlag = undefined;
		}
		this.#viewport.render();

		this.onPointerOutLogic(event);
	}

	public onPointerUp(event: PointerEvent): void {
		if (this.closed || this.#paused) return;

		this.onPointerUpLogic(event);
	}

	protected abstract closeLogic(): void;

	/**
	 * Called by {@link pause}: cancel a transformation in progress, the nodes
	 * return to their placement before it.
	 */
	protected pauseLogic(): void {}

	/**
	 * Called by {@link continue}.
	 */
	protected continueLogic(): void {}

	/**
	 * Called when {@link show} changes.
	 */
	protected showLogic(_show: boolean): void {}

	/** Change the id reported by the events of this instance. */
	protected changeId(id: string): void {
		this.#id = id;
	}

	/**
	 * Replace the transformed nodes, the implementation places itself on them
	 * again (see {@link initialize}).
	 */
	protected replaceNodes(nodes: ITreeNode[]): void {
		this.#nodes.splice(0, this.#nodes.length, ...nodes);
		this.#singleNode = nodes.length === 1;
		this.#previousTransformationToolsMatrix = [];
		this.#initialTransform = [];
		this.#instanceTransform = [];
		this.#initialOffset = vec3.create();
	}

	protected getMatrix(previousMatrix: mat4, instanceMatrix: mat4): mat4 {
		const placeholderMatrix = mat4.copy(
			mat4.create(),
			this.transformationToolsPlaceholderMatrix,
		);
		const initialOffsetCorrectionMatrix = mat4.fromTranslation(
			mat4.create(),
			vec3.negate(vec3.create(), this.initialOffset),
		);

		const placeholderMatrixWithoutInitialOffset = mat4.multiply(
			mat4.create(),
			placeholderMatrix,
			initialOffsetCorrectionMatrix,
		);

		const matrix = mat4.clone(placeholderMatrixWithoutInitialOffset);
		if (this.singleNode === true) {
			if (this.reuseTransformation === true) {
				const finalMatrix = mat4.create();
				mat4.multiply(
					finalMatrix,
					placeholderMatrixWithoutInitialOffset,
					mat4.invert(mat4.create(), this.#pivotOffset)!,
				);
				return finalMatrix;
			} else {
				const finalMatrix = mat4.create();
				mat4.multiply(
					finalMatrix,
					placeholderMatrixWithoutInitialOffset,
					mat4.invert(mat4.create(), this.#pivotOffset)!,
				);
				mat4.multiply(finalMatrix, finalMatrix, previousMatrix);
				return finalMatrix;
			}
		} else {
			const finalMatrix = mat4.create();

			mat4.multiply(
				placeholderMatrixWithoutInitialOffset,
				placeholderMatrixWithoutInitialOffset,
				instanceMatrix,
			);

			mat4.multiply(
				finalMatrix,
				placeholderMatrixWithoutInitialOffset,
				mat4.invert(mat4.create(), this.#pivotOffset)!,
			);
			mat4.multiply(finalMatrix, finalMatrix, previousMatrix);
			return finalMatrix;
		}
	}

	/**
	 * Bounds of the geometry in the space of its node. Baked-transform
	 * instances share the source geometry and are placed by their offset.
	 */
	protected geometryBoundingBox(data: GeometryData): IBox {
		if (!data.instanceOffsetMatrix) return data.boundingBox;
		return data.boundingBox
			.clone()
			.applyMatrix(data.instanceOffsetMatrix as unknown as mat4);
	}

	protected initialize(): mat4 {
		const transformationPlaceholderMatrix = mat4.create();

		// assign the position to the transformation tools objects
		if (this.#singleNode) {
			const index = this.#nodes[0].transformations.findIndex(
				(t) => t.id === "SD_transformation_tools_matrix",
			);
			if (index !== -1) {
				this.#previousTransformationToolsMatrix[0] = mat4.clone(
					this.#nodes[0].transformations[index].matrix,
				);
			} else {
				this.#previousTransformationToolsMatrix[0] = mat4.create();
			}

			if (this.reuseTransformation === true) {
				const trueBB = new Box();
				this.#nodes[0].traverseData((d) => {
					if (d instanceof GeometryData) {
						trueBB.union(this.geometryBoundingBox(d));
					}
				});

				vec3.copy(this.#initialOffset, trueBB.boundingSphere.center);
				mat4.fromTranslation(
					transformationPlaceholderMatrix,
					this.#initialOffset,
				);
				{
					const transformations: {[key: string]: mat4} = {};
					this.#nodes[0].traverse((c) => {
						if (c.data.find((d) => d instanceof GeometryData))
							// the node's own matrix is part of its world matrix already
							transformations[c.name] =
								c === this.#nodes[0]
									? mat4.create()
									: mat4.clone(c.nodeMatrix);
					});

					if (
						Object.keys(transformations).length === 1 &&
						Object.keys(transformations)[0] !== "no_transformations"
					) {
						this.#initialTransform[0] = mat4.clone(
							transformations[Object.keys(transformations)[0]],
						);
						const initialWorldTransform = mat4.multiply(
							mat4.create(),
							this.#nodes[0].worldMatrix,
							this.#initialTransform[0],
						);
						mat4.multiply(
							transformationPlaceholderMatrix,
							initialWorldTransform,
							transformationPlaceholderMatrix,
						);
					} else {
						this.#initialTransform[0] = mat4.create();
						mat4.multiply(
							transformationPlaceholderMatrix,
							this.#nodes[0].worldMatrix,
							transformationPlaceholderMatrix,
						);
					}
				}
				{
					// the structure is as follows:
					// sessionNode -> instanceNode -> transformations
					// therefore we first find the the node with the name "transformations[*]"
					// and then check if the parent of its parent is the sessionNode
					let currentNode = this.#nodes[0];
					this.#instanceTransform[0] = mat4.create();
					while (currentNode.parent) {
						// we have found the transformations node
						if (
							new RegExp(/^transformations\[\d+\]$/).test(
								currentNode.name,
							)
						) {
							if (
								currentNode.parent &&
								currentNode.parent.parent &&
								currentNode.parent.parent.data.find(
									(d) => d instanceof SessionApiData,
								)
							) {
								// we confirm that this is a proper transformations node of an instance
								this.#instanceTransform[0] = mat4.clone(
									currentNode.transformations[0].matrix,
								);
								break;
							}
						}
						currentNode = currentNode.parent;
					}
				}
			} else {
				this.#initialTransform[0] = mat4.create();
				vec3.copy(
					this.#initialOffset,
					this.#nodes[0].boundingBox.boundingSphere.center,
				);
				mat4.multiply(
					transformationPlaceholderMatrix,
					mat4.fromTranslation(mat4.create(), this.#initialOffset),
					transformationPlaceholderMatrix,
				);
			}
		} else {
			const boundingBox = new Box();
			this.#previousTransformationToolsMatrix = [];
			for (let i = 0; i < this.#nodes.length; i++) {
				const node = this.#nodes[i];
				boundingBox.union(node.boundingBox);

				const index = node.transformations.findIndex(
					(t) => t.id === "SD_transformation_tools_matrix",
				);
				if (index !== -1) {
					this.#previousTransformationToolsMatrix.push(
						mat4.clone(node.transformations[index].matrix),
					);
				} else {
					this.#previousTransformationToolsMatrix.push(mat4.create());
				}
				{
					const transformations: {[key: string]: mat4} = {};
					node.traverse((c) => {
						if (c.data.find((d) => d instanceof GeometryData)) {
							transformations[c.name] = mat4.clone(c.nodeMatrix);
						}
					});
					if (
						Object.keys(transformations).length === 1 &&
						Object.keys(transformations)[0] !== "no_transformations"
					) {
						this.#initialTransform[i] = mat4.clone(
							transformations[Object.keys(transformations)[0]],
						);
					} else {
						this.#initialTransform[i] = mat4.create();
					}
				}

				{
					// the structure is as follows:
					// sessionNode -> instanceNode -> transformations
					// therefore we first find the the node with the name "transformations[*]"
					// and then check if the parent of its parent is the sessionNode
					let currentNode = node;
					this.#instanceTransform[i] = mat4.create();
					while (currentNode.parent) {
						// we have found the transformations node
						if (
							new RegExp(/^transformations\[\d+\]$/).test(
								currentNode.name,
							)
						) {
							if (
								currentNode.parent &&
								currentNode.parent.parent &&
								currentNode.parent.parent.data.find(
									(d) => d instanceof SessionApiData,
								)
							) {
								// we confirm that this is a proper transformations node of an instance
								this.#instanceTransform[i] = mat4.clone(
									currentNode.transformations[0].matrix,
								);
								break;
							}
						}
						currentNode = currentNode.parent;
					}
				}
			}
			vec3.copy(this.#initialOffset, boundingBox.boundingSphere.center);

			mat4.multiply(
				transformationPlaceholderMatrix,
				mat4.fromTranslation(mat4.create(), this.#initialOffset),
				transformationPlaceholderMatrix,
			);
		}

		return transformationPlaceholderMatrix;
	}

	protected onKeyDownLogic(
		_event: KeyboardEvent,
		_pointerInCanvas: boolean,
	): void {}

	protected onKeyUpLogic(
		_event: KeyboardEvent,
		_pointerInCanvas: boolean,
	): void {}

	protected onPointerCancelLogic(_event: PointerEvent): void {}

	protected onPointerDownLogic(_event: PointerEvent): void {}

	protected onPointerEndLogic(_event: PointerEvent): void {}

	protected onPointerMoveLogic(_event: PointerEvent): void {}

	protected onPointerOutLogic(_event: PointerEvent): void {}

	protected onPointerUpLogic(_event: PointerEvent): void {}

	protected toggleCameraFreeze(freeze: boolean): void {
		if (freeze) {
			if (!this.#cameraFreezeFlag)
				this.#cameraFreezeFlag = this.#viewport.addFlag(
					FLAG_TYPE.CAMERA_FREEZE,
				);
		} else {
			if (this.#cameraFreezeFlag) {
				this.#viewport.removeFlag(this.#cameraFreezeFlag);
				this.#cameraFreezeFlag = undefined;
			}
		}
	}

	protected captureInitialWorldMatrices(): void {
		this.#initialPlaceholderWorldMatrix = new THREE.Matrix4().fromArray(
			this.transformationToolsPlaceholderMatrix,
		);

		this.#initialObjectWorldMatrices = this.nodes.map((node) => {
			const threeJsObject = node.convertedObject[this.viewport.id] as
				| THREE.Object3D
				| undefined;
			if (!threeJsObject) return;

			threeJsObject.updateWorldMatrix(true, false);
			return threeJsObject.matrixWorld.clone();
		});
	}

	/**
	 * Write the tool matrix onto the nodes.
	 *
	 * @param emit Report `MATRIX_CHANGED` and publish a new node version.
	 * A drag omits both and applies the matrix with
	 * `updateNodeTransformation`, so the object moves without rebuilding
	 * its descendants. The event is sent once the gesture ends.
	 */
	protected updateObjectMatrices(emit = true): void {
		const eventData: ITransformationToolsEvent = {
			viewportId: this.viewport.id,
			transformations: [],
			localTransformations: [],
			nodes: [],
			id: this.id,
			type: this.type,
		};

		const targetLocalObjectMatrices =
			this.calculateTargetLocalObjectMatrices();
		const localTransformationMatrices = this.nodes.map((node, i) =>
			targetLocalObjectMatrices?.[i]
				? this.calculateLocalTransformationMatrix(
						node,
						targetLocalObjectMatrices[i]!,
					)
				: undefined,
		);

		this.nodes.forEach((node, i) => {
			const localTransformationMatrix = localTransformationMatrices[i];

			eventData.nodes.push(node);
			const extent = extentOf(node);

			if (localTransformationMatrix) {
				// Compute the event transformation using the same formula
				// as the old path, derived from the placeholder matrix.
				const eventMatrix = this.getMatrix(
					this.previousTransformationToolsMatrix[i],
					this.instanceTransform[i],
				);

				if (this.singleNode) {
					mat4.multiply(
						eventMatrix,
						mat4.invert(mat4.create(), this.instanceTransform[i])!,
						eventMatrix,
					);
					eventData.transformations.push(
						snapToIdentity(mat4.clone(eventMatrix), extent),
					);
				} else {
					const eventDataMatrix = mat4.clone(eventMatrix);
					mat4.multiply(
						eventDataMatrix,
						eventDataMatrix,
						this.initialTransform[i],
					);
					mat4.multiply(
						eventDataMatrix,
						mat4.invert(mat4.create(), this.instanceTransform[i])!,
						eventDataMatrix,
					);
					eventData.transformations.push(
						snapToIdentity(eventDataMatrix, extent),
					);
				}

				// Use the localTransformationMatrix as the new matrixId value
				// (this is what gets stored in node.transformations).
				const matrix = snapToIdentity(
					mat4.clone(localTransformationMatrix),
					extent,
				);

				const transformation = node.transformations.find(
					(t) => t.id === this.#matrixId,
				);
				eventData.localTransformations.push(mat4.clone(matrix));
				if (transformation) {
					transformation.matrix = matrix;
				} else {
					node.transformations.push({
						id: this.#matrixId,
						matrix,
					});
				}
			} else if (this.singleNode) {
				const matrix = this.getMatrix(
					this.previousTransformationToolsMatrix[i],
					this.instanceTransform[i],
				);
				mat4.multiply(
					matrix,
					mat4.invert(mat4.create(), this.instanceTransform[i])!,
					matrix,
				);
				eventData.transformations.push(
					snapToIdentity(mat4.clone(matrix), extent),
				);
				mat4.multiply(
					matrix,
					matrix,
					mat4.invert(mat4.create(), this.initialTransform[i])!,
				);
				mat4.copy(matrix, snapToIdentity(matrix, extent));

				const transformation = node.transformations.find(
					(t) => t.id === this.#matrixId,
				);
				eventData.localTransformations.push(mat4.clone(matrix));
				if (transformation) {
					transformation.matrix = matrix;
				} else {
					node.transformations.push({
						id: this.#matrixId,
						matrix,
					});
				}
			} else {
				const matrix = this.getMatrix(
					this.previousTransformationToolsMatrix[i],
					this.instanceTransform[i],
				);
				const eventDataMatrix = mat4.clone(matrix);
				mat4.multiply(
					eventDataMatrix,
					eventDataMatrix,
					this.initialTransform[i],
				);
				mat4.multiply(
					eventDataMatrix,
					mat4.invert(mat4.create(), this.instanceTransform[i])!,
					eventDataMatrix,
				);
				eventData.transformations.push(
					snapToIdentity(eventDataMatrix, extent),
				);

				mat4.multiply(
					matrix,
					mat4.invert(mat4.create(), this.instanceTransform[i])!,
					matrix,
				);
				mat4.copy(matrix, snapToIdentity(matrix, extent));

				const transformation = node.transformations.find(
					(t) => t.id === this.#matrixId,
				);
				eventData.localTransformations.push(mat4.clone(matrix));
				if (transformation) {
					transformation.matrix = matrix;
				} else {
					node.transformations.push({
						id: this.#matrixId,
						matrix,
					});
				}
			}

			// updateVersion rebuilds this node and its descendants. A drag only
			// needs the matrix on screen; the committed gesture is the one
			// that publishes a new node version.
			if (emit) node.updateVersion();
			else this.#viewport.updateNodeTransformation(node);
		});

		// A drag writes the matrix and applies that transformation. Emitting
		// here would report every move as a committed transformation.
		if (!emit) return;

		this.#eventEngine.emitEvent(
			EVENTTYPE_TRANSFORMATION_TOOLS.MATRIX_CHANGED,
			eventData,
		);
	}

	protected updateObjects() {
		const targetLocalObjectMatrices =
			this.calculateTargetLocalObjectMatrices();

		this.nodes.forEach((node, i) => {
			const threeJsObject: THREE.Object3D | undefined = node
				.convertedObject[this.viewport.id] as THREE.Object3D;
			if (threeJsObject) {
				const targetLocalObjectMatrix = targetLocalObjectMatrices?.[i];
				if (targetLocalObjectMatrix) {
					threeJsObject.matrixAutoUpdate = false;
					threeJsObject.matrix.copy(targetLocalObjectMatrix);
					threeJsObject.matrixWorldNeedsUpdate = true;
					return;
				}

				const matrix = this.getMatrix(
					this.previousTransformationToolsMatrix![i] as mat4,
					this.instanceTransform[i],
				);

				if (this.singleNode) {
					mat4.multiply(
						matrix,
						mat4.invert(mat4.create(), this.instanceTransform[i])!,
						matrix,
					);
					mat4.multiply(
						matrix,
						matrix,
						mat4.invert(mat4.create(), this.initialTransform[i])!,
					);
				} else {
					mat4.multiply(
						matrix,
						mat4.invert(mat4.create(), this.instanceTransform[i])!,
						matrix,
					);
				}

				// `matrix` is now the new matrixId value — what updateObjectMatrices
				// would commit. The Three.js SDObject's matrix must equal the full
				// nodeMatrix that a scene-tree rebuild would produce:
				//   nodeMatrix = [other transforms] × matrixId
				// Since matrixId is always the last transformation appended to
				// node.transformations, we recover [other transforms] by dividing out
				// the currently-committed matrixId:
				//   desired = node.nodeMatrix × inv(committedMatrixId) × matrix
				// This preserves any transforms higher up in the node's transformation
				// list (e.g. a scale/rotation applied by a parent node) that are baked
				// into nodeMatrix but absent from `matrix` alone.
				const committedTransform = node.transformations.find(
					(t) => t.id === this.#matrixId,
				);
				const committedMatrix = committedTransform
					? new THREE.Matrix4().fromArray(committedTransform.matrix)
					: new THREE.Matrix4();
				const nodeMatrixM4 = new THREE.Matrix4().fromArray(
					node.nodeMatrix,
				);
				const newMatrixM4 = new THREE.Matrix4().fromArray(matrix);
				const m4 = nodeMatrixM4
					.multiply(committedMatrix.invert())
					.multiply(newMatrixM4);

				threeJsObject.matrixAutoUpdate = false;
				threeJsObject.matrix.copy(m4);
				threeJsObject.matrixWorldNeedsUpdate = true;
			}
		});
	}

	private calculateLocalTransformationMatrix(
		node: ITreeNode,
		targetLocalObjectMatrix: THREE.Matrix4,
	): mat4 | undefined {
		const committedTransformation = node.transformations.find(
			(transformation) => transformation.id === this.#matrixId,
		);
		const committedMatrix = committedTransformation
			? new THREE.Matrix4().fromArray(committedTransformation.matrix)
			: new THREE.Matrix4();
		const committedMatrixInverse = this.invertMatrix(committedMatrix);
		if (!committedMatrixInverse) return;

		const baseMatrix = new THREE.Matrix4()
			.fromArray(node.nodeMatrix)
			.multiply(committedMatrixInverse);
		const baseMatrixInverse = this.invertMatrix(baseMatrix);
		if (!baseMatrixInverse) return;

		const localTransformationMatrix = baseMatrixInverse.multiply(
			targetLocalObjectMatrix,
		);
		return mat4.fromValues(...localTransformationMatrix.toArray());
	}

	private calculateTargetLocalObjectMatrices():
		| (THREE.Matrix4 | undefined)[]
		| undefined {
		if (!this.#initialPlaceholderWorldMatrix) return;

		const initialPlaceholderWorldMatrixInverse = this.invertMatrix(
			this.#initialPlaceholderWorldMatrix,
		);
		if (!initialPlaceholderWorldMatrixInverse) return;

		const worldDelta = new THREE.Matrix4()
			.fromArray(this.transformationToolsPlaceholderMatrix)
			.multiply(initialPlaceholderWorldMatrixInverse);
		const targetWorldMatrices = this.#initialObjectWorldMatrices.map(
			(initialObjectWorldMatrix) =>
				initialObjectWorldMatrix
					? worldDelta.clone().multiply(initialObjectWorldMatrix)
					: undefined,
		);
		const selectedObjectWorldMatrices = new Map<
			THREE.Object3D,
			THREE.Matrix4
		>();

		this.nodes.forEach((node, i) => {
			const threeJsObject = node.convertedObject[this.viewport.id] as
				| THREE.Object3D
				| undefined;
			const targetWorldMatrix = targetWorldMatrices[i];
			if (threeJsObject && targetWorldMatrix)
				selectedObjectWorldMatrices.set(
					threeJsObject,
					targetWorldMatrix,
				);
		});

		return this.nodes.map((node, i) => {
			const threeJsObject = node.convertedObject[this.viewport.id] as
				| THREE.Object3D
				| undefined;
			const targetWorldMatrix = targetWorldMatrices[i];
			if (!threeJsObject || !targetWorldMatrix) return;

			let parentWorldMatrix = new THREE.Matrix4();
			if (threeJsObject.parent) {
				const selectedParentWorldMatrix =
					selectedObjectWorldMatrices.get(threeJsObject.parent);
				if (selectedParentWorldMatrix) {
					parentWorldMatrix = selectedParentWorldMatrix;
				} else {
					threeJsObject.parent.updateWorldMatrix(true, false);
					parentWorldMatrix = threeJsObject.parent.matrixWorld;
				}
			}

			const parentWorldMatrixInverse =
				this.invertMatrix(parentWorldMatrix);
			if (!parentWorldMatrixInverse) return;

			return parentWorldMatrixInverse.multiply(targetWorldMatrix);
		});
	}

	private invertMatrix(matrix: THREE.Matrix4): THREE.Matrix4 | undefined {
		const determinant = matrix.determinant();
		if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12)
			return;

		return matrix.clone().invert();
	}

	private keyPressCheck(key: string): boolean {
		const pressedKeys = Object.keys(this.#keysPressed).filter(
			(key) => this.#keysPressed[key] === true,
		);

		// check if it the only key that is pressed
		if (key.includes("+") && key.length > 1) {
			const keys = key.split("+");

			// there are more keys pressed than the keys in the combination
			if (keys.length !== pressedKeys.length) return false;
			let result = true;
			for (let i = 0; i < keys.length; i++)
				result = result && (this.#keysPressed[keys[i]] || false);

			return result;
		} else {
			// there are also other keys pressed
			if (pressedKeys.length > 1) return false;

			return this.#keysPressed[key] || false;
		}
	}
}
