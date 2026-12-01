import {ResOutput} from "@shapediver/sdk.geometry-api-sdk-v2";
import {GlobalAccessObjects} from "@shapediver/viewer.shared.global-access-objects";
import {
	AbstractMaterialData,
	GeometryData,
	type ITreeNode,
	Tree,
	TreeNode,
} from "@shapediver/viewer.shared.node-tree";
import {
	EventEngine,
	EVENTTYPE,
	type IEvent,
	PerformanceEvaluator,
} from "@shapediver/viewer.shared.services";
import {
	type IMaterialAbstractData,
	type ITaskEvent,
	type ITaskEventDescription,
} from "@shapediver/viewer.shared.types";

import {type ISessionTreeNode} from "../interfaces/ISessionTreeNode";
import {OutputManager} from "./managers/OutputManager";
import {OutputDelayException} from "./OutputDelayException";
import {SessionOutputData} from "./SessionOutputData";
import {SessionTreeNode} from "./SessionTreeNode";

/** The result of loading the outputs of a session. */
export interface ILoadedResult {
	/** The ids of the outputs that were loaded now, not taken from the last result. */
	newOutputIds: string[];
	/** The id of the material output of each output. */
	materialOf: {[outputId: string]: string | undefined};
	/** The material database output was loaded now. */
	materialDatabaseChanged: boolean;
	/** The output nodes by output id: the node of the last result for an unchanged output. */
	outputNodes: {[outputId: string]: ISessionTreeNode};
}

export class OutputLoader {
	private readonly _eventEngine: EventEngine = EventEngine.instance;
	private readonly _globalAccessObjects: GlobalAccessObjects =
		GlobalAccessObjects.instance;
	private readonly _lastOutputNodes: {
		[key: string]: {
			[key: string]: ISessionTreeNode;
		};
	} = {};
	private readonly _loadedOutputNodes: {
		[key: string]: {
			[key: string]: ISessionTreeNode;
		};
	} = {};
	private readonly _performanceEvaluator: PerformanceEvaluator =
		PerformanceEvaluator.instance;

	private _reloadSdtf = false;

	/**
	 * The output loader takes care of loading the outputs of a session, storing them and returning stored or newly loaded nodes.
	 *
	 * @param _session the session for this output loader
	 */
	constructor(private readonly _outputManager: OutputManager) {}

	public set reloadSdtf(value: boolean) {
		this._reloadSdtf = value;
	}

	public getCurrentOutputVersions(): {[key: string]: string} {
		const versions: {[key: string]: string} = {};
		for (const o in this._lastOutputNodes)
			versions[o] = Object.keys(this._lastOutputNodes[o])[0];

		return versions;
	}

	/**
	 * Load the outputs and return the scene graph node of the result.
	 * In case the outputs have a delay property, it throws an OutputDelayException.
	 *
	 * @param outputs the outputs to load
	 * @returns promise with a scene graph node
	 */
	public async loadOutputs(
		nodeName: string,
		outputs: {[key: string]: ResOutput},
		outputsFreeze: {[key: string]: boolean},
		taskEventInfo: ITaskEventDescription,
		throwDelay = true,
		cloneNodes = false,
	): Promise<SessionTreeNode> {
		const result = await this.loadResult(
			outputs,
			outputsFreeze,
			taskEventInfo,
			throwDelay,
		);
		const node = this.createNode(
			nodeName,
			result.outputNodes,
			cloneNodes,
			true,
		);
		// The materials go to the nodes of the new session node: they may be
		// clones, and the nodes of the live session are not changed.
		const nodes: {[key: string]: ITreeNode} = {};
		for (const child of node.children) nodes[child.name] = child;
		await this.applyMaterials(
			nodes,
			Object.keys(nodes),
			result.materialOf,
			result.materialDatabaseChanged,
		);
		return node;
	}

	/**
	 * Puts the output nodes of a result into a new session node. A node can
	 * only have one parent: with `cloneNodes` every node is cloned, with
	 * `cloneAttached` the nodes that still have a parent (the cached output
	 * of the live session node) are. The others are moved.
	 */
	public createNode(
		nodeName: string,
		outputNodes: {[key: string]: ISessionTreeNode},
		cloneNodes: boolean,
		cloneAttached = false,
	): SessionTreeNode {
		const node = new SessionTreeNode(nodeName);
		for (const outputID in outputNodes) {
			const outputNode = outputNodes[outputID];
			node.addChild(
				cloneNodes || (cloneAttached && outputNode.parent)
					? outputNode.clone()
					: outputNode,
			);
		}
		return node;
	}

	/**
	 * Load the outputs and return the output nodes of the result. A node of
	 * an output that did not change is the node of the last result; no node
	 * is moved out of its parent.
	 * In case the outputs have a delay property, it throws an OutputDelayException.
	 *
	 * @param outputs the outputs to load
	 * @returns promise with the output nodes by output id and the ids of the outputs that were created now
	 */
	public async loadResult(
		outputs: {[key: string]: ResOutput},
		outputsFreeze: {[key: string]: boolean},
		taskEventInfo: ITaskEventDescription,
		throwDelay = true,
	): Promise<ILoadedResult> {
		this._performanceEvaluator.startSection(
			"outputLoading." +
				JSON.stringify(
					Object.values(outputs).map((o) => o.id + "_" + o.version),
				),
		);
		const currentNodes: {
			[key: string]: {
				[key: string]: ISessionTreeNode;
			};
		} = {};
		const outputInfo: {
			[key: string]: {
				version: string;
				contentFormat: string[];
				material?: string;
			};
		} = {};
		const promises: Promise<ITreeNode>[] = [];
		const promisesNodes: ISessionTreeNode[] = [];
		let maxDelay = 0;
		let changeOfMaterialDatabase = false;
		const createdNow = new Set<ITreeNode>();

		const progress: {
			[key: string]: number;
		} = {};

		const outputIDs = Object.keys(outputs);

		const cb = (e: IEvent) => {
			const taskEvent = e as ITaskEvent;
			if (outputIDs.find((oId) => taskEvent.id.startsWith(oId))) {
				progress[taskEvent.id] = taskEvent.progress;

				let sum = 0;
				Object.values(progress).forEach((p) => {
					sum += p;
				});

				const outputLoadingProgress =
					(taskEventInfo.progressRange.max -
						taskEventInfo.progressRange.min) *
						(sum / outputIDs.length) +
					taskEventInfo.progressRange.min;
				const eventProgressUpdate: ITaskEvent = {
					...taskEventInfo,
					progress: outputLoadingProgress,
					status: "Output content loading progress.",
				};
				this._eventEngine.emitEvent(
					EVENTTYPE.TASK.TASK_PROCESS,
					eventProgressUpdate,
				);
			}
		};

		const listenerTokens = [];
		listenerTokens.push(
			this._eventEngine.addListener(EVENTTYPE.TASK.TASK_START, cb),
		);
		listenerTokens.push(
			this._eventEngine.addListener(EVENTTYPE.TASK.TASK_PROCESS, cb),
		);
		listenerTokens.push(
			this._eventEngine.addListener(EVENTTYPE.TASK.TASK_CANCEL, cb),
		);
		listenerTokens.push(
			this._eventEngine.addListener(EVENTTYPE.TASK.TASK_END, cb),
		);

		for (const outputID in outputs) {
			// we store some necessary information as this data may have been changed after the await (see warning below)
			outputInfo[outputID] = {
				version: outputs[outputID].version,
				material: outputs[outputID].material,
				contentFormat: outputs[outputID].content
					? outputs[outputID].content!.map((c) => c.format)
					: [],
			};

			currentNodes[outputID] = {};
			if (!this._loadedOutputNodes[outputID])
				this._loadedOutputNodes[outputID] = {};

			if (this._reloadSdtf && outputs[outputID].content) {
				const sdtfContents = outputs[outputID].content?.filter(
					(c) => c.format === "sdtf",
				);
				if (sdtfContents && sdtfContents.length > 0)
					delete this._loadedOutputNodes[outputID][
						outputInfo[outputID].version
					];
			}

			if (outputsFreeze[outputID]) {
				currentNodes[outputID][outputInfo[outputID].version] =
					this._lastOutputNodes[outputID][
						outputInfo[outputID].version
					];
				// no loading necessary, progress done
				progress[outputID] = 1;
			} else if (outputs[outputID].delay) {
				maxDelay = Math.max(maxDelay, outputs[outputID].delay!);
			} else if (
				!this._loadedOutputNodes[outputID][outputInfo[outputID].version]
			) {
				currentNodes[outputID][outputInfo[outputID].version] =
					new SessionTreeNode(outputID);
				createdNow.add(
					currentNodes[outputID][outputInfo[outputID].version],
				);
				currentNodes[outputID][outputInfo[outputID].version].data.push(
					new SessionOutputData(outputs[outputID]),
				);
				if (outputs[outputID].content) {
					for (
						let i = 0, len = outputs[outputID].content!.length;
						i < len;
						i++
					) {
						if (
							outputs[outputID].content![i].format === "sdtf" &&
							!this._outputManager.loadSdtf
						)
							continue;

						if (
							outputs[outputID].content![i].format === "data" &&
							(outputs[outputID].name?.toLowerCase() ===
								"materialdatabase" ||
								outputs[outputID].displayname?.toLowerCase() ===
									"materialdatabase")
						)
							changeOfMaterialDatabase = true;

						if (this._globalAccessObjects.loadContent)
							promises.push(
								this._globalAccessObjects.loadContent(
									outputs[outputID].content![i],
									{
										id: outputs[outputID].id,
										name: outputs[outputID].name,
										displayname:
											outputs[outputID].displayname,
										version: outputs[outputID].version,
									},
									this._outputManager.jwtToken,
									outputID +
										"_" +
										outputInfo[outputID].version +
										"_" +
										i,
									this._outputManager.sessionId,
								),
							);
						promisesNodes.push(
							currentNodes[outputID][
								outputInfo[outputID].version
							],
						);
					}
				}
			} else {
				currentNodes[outputID][outputInfo[outputID].version] =
					this._loadedOutputNodes[outputID][
						outputInfo[outputID].version
					];
				// no loading necessary, progress done
				progress[outputID] = 1;
			}
		}

		if (maxDelay && throwDelay) throw new OutputDelayException(maxDelay);

		/**
		 * WARNING: After this point outputs object cannot be used anymore.
		 * This can happen when fast consecutive scene updates are done.
		 * Therefore, we stored the data in the outputInfo.
		 */

		await Promise.all(promises);

		listenerTokens.forEach((t) => this._eventEngine.removeListener(t));

		// all promises are resolved, await in the next lines is just for structural purposes
		for (let i = 0; i < promises.length; i++)
			promisesNodes[i].addChild(await promises[i]);

		// the output nodes of the result, none of them is moved
		const outputNodes: {[key: string]: ISessionTreeNode} = {};
		const newOutputIds: string[] = [];
		for (const outputID in outputInfo) {
			const outputNode =
				currentNodes[outputID][outputInfo[outputID].version];
			if (!outputNode) continue;
			outputNodes[outputID] = outputNode;
			if (createdNow.has(outputNode)) newOutputIds.push(outputID);
		}

		// save the nodes as the last available version
		for (const outputID in outputInfo) {
			if (!currentNodes[outputID][outputInfo[outputID].version]) continue;
			this._loadedOutputNodes[outputID] = {};
			this._loadedOutputNodes[outputID][outputInfo[outputID].version] =
				currentNodes[outputID][outputInfo[outputID].version];
			this._lastOutputNodes[outputID] = {};
			this._lastOutputNodes[outputID][outputInfo[outputID].version] =
				currentNodes[outputID][outputInfo[outputID].version];
		}

		for (const outputID in outputInfo) {
			if (!currentNodes[outputID][outputInfo[outputID].version]) continue;
			if (
				currentNodes[outputID][outputInfo[outputID].version].children
					.length > 1
			) {
				for (
					let i = 0, len = outputInfo[outputID].contentFormat!.length;
					i < len;
					i++
				) {
					if (
						outputInfo[outputID].contentFormat[i] === "sdtf" &&
						this._outputManager.loadSdtf === true
					) {
						this.mergeContentNodes(
							currentNodes[outputID][
								outputInfo[outputID].version
							],
						);
						break;
					}
				}
			}
		}

		// we assign materials if there are any in the output
		const materialOf: {[key: string]: string | undefined} = {};
		for (const outputID in outputNodes)
			materialOf[outputID] = outputInfo[outputID].material;
		this._performanceEvaluator.endSection(
			"outputLoading." +
				JSON.stringify(
					Object.values(outputs).map((o) => o.id + "_" + o.version),
				),
		);
		return {
			outputNodes,
			newOutputIds,
			materialOf,
			materialDatabaseChanged: changeOfMaterialDatabase,
		};
	}

	/**
	 * Applies the material outputs and the material database to the output
	 * nodes of a result. Call it once the result is not cancelled: it changes
	 * the nodes of unchanged outputs whose material output is new.
	 *
	 * @param outputNodes the output nodes by output id
	 * @param newOutputIds the ids of the outputs that were loaded now
	 * @param materialOf the id of the material output of each output
	 * @param materialDatabaseChanged whether the material database was loaded now
	 */
	public async applyMaterials(
		outputNodes: {[key: string]: ITreeNode},
		newOutputIds: string[],
		materialOf: {[key: string]: string | undefined},
		materialDatabaseChanged: boolean,
	): Promise<void> {
		this.assignMaterials(outputNodes, new Set(newOutputIds), materialOf);

		if (!this._globalAccessObjects.assignMaterialFromDatabase) return;
		if (materialDatabaseChanged) {
			// if the material database changed, we apply it to the scene
			await this._globalAccessObjects.assignMaterialFromDatabase(
				Tree.instance.root,
			);
		}

		// the newly loaded output nodes are not part of the scene yet
		for (const outputID of newOutputIds)
			await this._globalAccessObjects.assignMaterialFromDatabase(
				outputNodes[outputID],
			);
	}

	/**
	 * Assigns the materials of the material outputs to the geometry of the
	 * outputs. Only the outputs that were loaded now are looked at, and the
	 * outputs whose material output was loaded now: the others have their
	 * material already, and are not read.
	 *
	 * @param outputNodes the output nodes by output id
	 * @param newOutputIds the ids of the outputs that were loaded now
	 * @param materialOf the id of the material output of each output
	 */
	private assignMaterials(
		outputNodes: {[key: string]: ITreeNode},
		newOutputIds: Set<string>,
		materialOf: {[key: string]: string | undefined},
	) {
		const addMaterialToGeometry = (
			node: ITreeNode,
			material: IMaterialAbstractData,
		) => {
			for (let i = 0; i < node.data.length; i++) {
				if (node.data[i] instanceof GeometryData) {
					const geometry = <GeometryData>node.data[i];
					const currentMaterial = geometry.material;
					if (
						(currentMaterial === null ||
							currentMaterial.materialOutput === true) &&
						currentMaterial !== material
					) {
						geometry.material = material;
						// a reused output is not converted again with its
						// session: it needs a version to get the material
						geometry.updateVersion();
					}
				}
			}

			for (let i = 0; i < node.children.length; i++) {
				const child = node.children[i];
				if (child) addMaterialToGeometry(child, material);
			}
		};

		const getMaterialData = (
			node: ITreeNode,
			materials: IMaterialAbstractData[] = [],
		): IMaterialAbstractData[] => {
			for (let k = 0; k < node.data.length; k++) {
				if (node.data[k] instanceof AbstractMaterialData) {
					const material = <IMaterialAbstractData>node.data[k];
					material.materialOutput = true;
					materials.push(material);
				}
			}

			for (let k = 0; k < node.children.length; k++) {
				const child = node.children[k];
				if (!child) continue;
				materials.push(...getMaterialData(child));
			}

			return materials;
		};

		for (const outputId in outputNodes) {
			const materialId = materialOf[outputId];
			if (
				!newOutputIds.has(outputId) &&
				!(materialId && newOutputIds.has(materialId))
			)
				continue;
			// per output node, we go through the material assignment process
			const outputNode = outputNodes[outputId];
			if (!outputNode) continue;

			// we go through all data properties, normally, there should ony one, but we just make sure
			for (let i = 0; i < outputNode.data.length; i++) {
				if (!(outputNode.data[i] instanceof SessionOutputData))
					continue;

				// the session output data contains information about this Output
				// most importantly the SessionOutput property with the material and content in it
				const sessionOutputData = <SessionOutputData>outputNode.data[i];

				// case 1: we have a specific material id defined, let's use that
				if (sessionOutputData.responseOutput.material) {
					// now we have id
					// get material with it
					const materialNodes: ITreeNode[] =
						outputNodes[sessionOutputData.responseOutput.material]
							?.children ?? [];

					const geometryNodes = outputNode.children;

					if (materialNodes.length >= geometryNodes.length) {
						for (let n = 0; n < geometryNodes.length; n++) {
							addMaterialToGeometry(
								geometryNodes[n],
								getMaterialData(materialNodes[n])[0],
							);
						}
					} else {
						if (materialNodes.length >= 1)
							for (let n = 0; n < geometryNodes.length; n++) {
								addMaterialToGeometry(
									geometryNodes[n],
									getMaterialData(materialNodes[0])[0],
								);
							}
					}
				}
				// case 2: there is no specific material id defined, maybe in the content we can match geometries to ids
				else {
					// now we hope that in our content, there are exactly the amount of geometries and material, this will be interesting :)

					const sessionOutputContent =
						sessionOutputData.responseOutput.content;
					if (sessionOutputContent === undefined) continue;

					const materialNodes = [];
					const geometryNodes = [];
					for (let i = 0; i < sessionOutputContent.length; i++) {
						if (sessionOutputContent[i].format === "material") {
							if (outputNode.children[i])
								materialNodes.push(outputNode.children[i]);
						} else {
							if (outputNode.children[i])
								geometryNodes.push(outputNode.children[i]);
						}
					}

					if (materialNodes.length >= geometryNodes.length) {
						for (let n = 0; n < geometryNodes.length; n++) {
							addMaterialToGeometry(
								geometryNodes[n],
								getMaterialData(materialNodes[n])[0],
							);
						}
					} else {
						if (materialNodes.length >= 1)
							for (let n = 0; n < geometryNodes.length; n++) {
								addMaterialToGeometry(
									geometryNodes[n],
									getMaterialData(materialNodes[0])[0],
								);
							}
					}
				}
			}
		}
	}

	private mergeContentNodes(node: ISessionTreeNode) {
		if (!(node.children.length > 1)) return;

		const children = [];
		while (node.children.length > 0) {
			children.push(...node.children[0].children);
			node.removeChild(node.children[0]);
		}

		const mergeNodes = (node1: ITreeNode, node2: ITreeNode) => {
			for (let i = 0; i < node1.data.length; i++)
				node2.data.push(node1.data[i]);

			for (let i = 0; i < node1.children.length; i++) {
				let childNode;
				for (let j = 0; j < node2.children.length; j++) {
					if (node1.children[i].name === node2.children[j].name) {
						childNode = node2.children[j];
						break;
					}
				}
				if (!childNode) {
					childNode = new TreeNode(node1.children[i].name);
					childNode.originalName =
						node1.children[i].originalName ||
						node1.children[i].name;
					node2.addChild(childNode);
				}

				mergeNodes(node1.children[i], childNode);
			}
		};

		const newChild = new TreeNode("content_array");
		node.addChild(newChild);
		for (let i = 0; i < children.length; i++)
			mergeNodes(children[i], newChild);
	}
}
