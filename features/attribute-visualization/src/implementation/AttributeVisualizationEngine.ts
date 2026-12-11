/* eslint-disable no-case-declarations */
import {
	addListener,
	type ITreeNode,
	type IViewportApi,
	sceneTree,
} from "@shapediver/viewer";
import {
	MaterialGemData,
	MaterialShadowData,
	MaterialSpecularGlossinessData,
	MaterialStandardData,
	MaterialUnlitData,
	SDTFItemData,
	SDTFOverviewData,
} from "@shapediver/viewer.shared.node-tree";
import {
	callListener,
	EVENTTYPE,
	UuidGenerator,
} from "@shapediver/viewer.shared.services";
import {
	type IMaterialAbstractData,
	type ISDTFItemData,
	type ISDTFOverview,
	SdtfPrimitiveTypeGuard,
} from "@shapediver/viewer.shared.types";
import {mat4} from "gl-matrix";
import {
	type IAttribute,
	type IDefaultAttribute,
	type INumberAttribute,
	type IStringAttribute,
} from "../interfaces/IAttribute";
import {type IAttributeVisualizationEngine} from "../interfaces/IAttributeVisualizationEngine";
import {type ILayer} from "../interfaces/ILayer";
import {AttributeVisualizationUtils} from "./AttributeVisualizationUtils";

/** Shared identity matrix — never mutate this. */
const IDENTITY_MATRIX: mat4 = mat4.create();

type SDTFOverviewEntry = ISDTFOverview[string][number];

/**
 * What a part of the scene tree contributes to the overview: the sdTF
 * overview items below it and the nodes that carry sdTF item data. A part is
 * read again only when its node got a new version or a structure change.
 */
interface IContribution {
	attributedNodes: ITreeNode[];
	overviewItems: SDTFOverviewData[];
	serial: number;
	structureVersion: number;
}

/** The node of a session, with the `sessionNode` flag of the session engine. */
const isSessionNode = (node: ITreeNode): boolean =>
	(node as ITreeNode & {sessionNode?: boolean}).sessionNode === true;

export class AttributeVisualizationEngine implements IAttributeVisualizationEngine {
	// #region Properties (7)

	readonly #uuidGenerator: UuidGenerator = UuidGenerator.instance;
	readonly #viewport: IViewportApi;

	#attributes: IAttribute[] = [];
	#defaultMaterial: IMaterialAbstractData = new MaterialUnlitData({
		color: "#000000",
		opacity: 1,
	});
	#defaultLayer: ILayer = {
		color: "#000000",
		opacity: 1,
		enabled: true,
	};
	#layers: {
		[key: string]: ILayer;
	} = {};
	#overview: ISDTFOverview;
	#listeners: {
		[key: string]: () => void;
	} = {};
	#visualizedMaterialType: "unlit" | "standard" = "unlit";
	#layerMaterialType: "unlit" | "standard" = "unlit";
	/**
	 * The contributions by node: the outputs of the sessions (subtrees), the
	 * other children of the root, and the data of the root and of each session
	 * node alone.
	 */
	#contributions: Map<ITreeNode, IContribution> = new Map();
	#ownContributions: Map<ITreeNode, IContribution> = new Map();
	/** Pre-cached overview lookups keyed by "attributeKey:typeHint" */
	#overviewCache: Map<string, SDTFOverviewEntry> = new Map();
	#updateScheduled: boolean = false;
	/**
	 * The materials handed out since the settings last changed, by look. Parts
	 * that look the same share one material, so a scene pass that visits them
	 * again finds it in the material cache instead of building a new one.
	 */
	#materials: Map<string, IMaterialAbstractData> = new Map();
	/**
	 * The materials of the previous pass. A pass takes the unlit and standard
	 * materials from here when the look is the same, so those items keep their
	 * material.
	 */
	#previousMaterials: Map<string, IMaterialAbstractData> = new Map();
	/**
	 * The final material of the callback per layer, attribute and value, for
	 * the current pass.
	 */
	#visualized: Map<string, IMaterialAbstractData> = new Map();
	/** The attributes (as JSON) of the last pass that ran. */
	#appliedAttributes: string = "[]";
	// the callback this engine last assigned to the viewport
	#assignedCallback: IViewportApi["visualizeAttributes"] | undefined;
	/** The copies of the default material among the handed out materials. */
	#materialCopies: WeakSet<IMaterialAbstractData> = new WeakSet();

	// #endregion Properties (7)

	// #region Constructors (1)

	constructor(viewport: IViewportApi) {
		this.#viewport = viewport;

		this.#overview = this.#viewport.createSDTFOverview(sceneTree.root);
		this.createLayers();
		this.updateContributions();
		this.buildOverviewCache();
		// The callback is set at once. The items are updated in a microtask, so
		// an `updateAttributes` in the same task converts them once.
		this.assignVisualizationCallback();
		this.scheduleUpdate();

		// A customization changes the outputs that were replaced. Only those
		// are read, and only what they changed is recoloured: the items of
		// the new outputs get their colour when they are converted. Every
		// attributed item is recoloured when the overview of a shown
		// attribute or the set of layers changed, because the colours depend
		// on the value ranges.
		const cb = (forceRecolour = false) => {
			this.updateContributions();
			const overview = this.mergeOverview();
			const changed = !this.sameOverview(this.#overview, overview);
			let recolourAll = forceRecolour;
			if (changed) {
				const previousOverview = this.#overview;
				const previousLayers = this.layerValues(previousOverview);
				this.#overview = overview;
				if (
					!this.sameList(previousLayers, this.layerValues(overview))
				) {
					const layers = this.#layers;
					this.createLayers();
					for (const l in layers) {
						if (this.#layers[l]) this.#layers[l] = layers[l];
					}
					recolourAll = true;
				}
				recolourAll =
					recolourAll ||
					this.shownAttributesChanged(previousOverview, overview);
				this.buildOverviewCache();
			}

			this.assignVisualizationCallback();
			if (recolourAll) this.constructAttributeVisualization();

			for (const l in this.#listeners)
				callListener(
					"AttributeVisualizationEngine",
					"attribute visualization update",
					this.#listeners[l],
				);
		};

		addListener(EVENTTYPE.SESSION.SESSION_CUSTOMIZED, () => cb());
		// The sdTF data was added to nodes that stay: their serial and structure
		// version did not change, so the cached contributions are stale. The
		// event gives only the session id and session nodes can sit under any
		// group, so all cached contributions are dropped, then everything is
		// recoloured.
		addListener(EVENTTYPE.SESSION.SESSION_SDTF_DELAYED_LOADED, () => {
			this.#contributions.clear();
			this.#ownContributions.clear();
			cb(true);
		});
	}

	// #endregion Constructors (1)

	// #region Public Accessors (3)

	public get defaultMaterial(): IMaterialAbstractData {
		return this.#defaultMaterial;
	}

	public get defaultLayer(): ILayer {
		return this.#defaultLayer;
	}

	public get layers(): {[key: string]: ILayer} {
		return this.#layers;
	}

	public get layerMaterialType(): "unlit" | "standard" {
		return this.#layerMaterialType;
	}

	public get visualizedMaterialType(): "unlit" | "standard" {
		return this.#visualizedMaterialType;
	}

	public get overview(): ISDTFOverview {
		return this.#overview;
	}

	// #endregion Public Accessors (3)

	// #region Public Methods (3)

	public updateAttributes(attributes: IAttribute[]) {
		this.#attributes = attributes;
		// the same attributes as the last pass applied, no pass is pending
		// (a setter or an earlier change would have scheduled one) and the
		// viewport still has this engine's callback: nothing to do
		if (
			!this.#updateScheduled &&
			this.#assignedCallback !== undefined &&
			this.#viewport.visualizeAttributes === this.#assignedCallback
		) {
			let json: string | undefined;
			try {
				json = JSON.stringify(attributes);
			} catch {
				// not serializable: treat as changed
			}
			if (json !== undefined && json === this.#appliedAttributes) return;
		}
		this.buildOverviewCache();
		this.scheduleUpdate();
	}

	public updateDefaultLayer(layer: ILayer) {
		this.#defaultLayer = layer;
		this.scheduleUpdate();
	}

	public updateDefaultMaterial(material: IMaterialAbstractData) {
		this.#defaultMaterial = material;
		this.scheduleUpdate();
	}

	public updateLayerMaterialType(type: "unlit" | "standard") {
		this.#layerMaterialType = type;
		this.createLayers();
		this.scheduleUpdate();
	}

	public updateVisualizedMaterialType(type: "unlit" | "standard") {
		this.#visualizedMaterialType = type;
		this.createLayers();
		this.scheduleUpdate();
	}

	public updateLayers(layers: {[key: string]: ILayer}) {
		this.#layers = layers;
		this.scheduleUpdate();
	}

	public addListener(cb: () => void): string {
		const token = this.#uuidGenerator.create();
		this.#listeners[token] = cb;
		return token;
	}

	public removeListener(token: string): boolean {
		if (!this.#listeners[token]) return false;
		delete this.#listeners[token];
		return true;
	}

	// #endregion Public Methods (3)

	// #region Private Methods

	/**
	 * Coalesce multiple rapid update calls into a single
	 * constructAttributeVisualization + invalidation pass using microtask scheduling.
	 */
	private scheduleUpdate() {
		// the settings changed: what was visualized before may be outdated
		this.#visualized.clear();
		if (this.#updateScheduled) return;
		this.#updateScheduled = true;
		queueMicrotask(() => {
			this.#updateScheduled = false;
			this.constructAttributeVisualization();
		});
	}

	/**
	 * Pre-build a lookup map from "key:typeHint" -> ISDTFAttributeOverview
	 * so the hot-path callback avoids Array.filter() per geometry item.
	 */
	private buildOverviewCache() {
		this.#overviewCache.clear();
		for (const a of this.#attributes) {
			const overviewEntries = this.#overview[a.key];
			if (!overviewEntries) continue;
			for (let j = 0; j < overviewEntries.length; j++) {
				if (overviewEntries[j].typeHint === a.type) {
					this.#overviewCache.set(
						a.key + ":" + a.type,
						overviewEntries[j],
					);
					break;
				}
			}
		}
	}

	private createMaterial(
		type: "unlit" | "standard",
		color: IMaterialAbstractData["color"],
		opacity: number,
	): IMaterialAbstractData {
		return type === "unlit"
			? new MaterialUnlitData({color, opacity})
			: new MaterialStandardData({color, opacity});
	}

	/** The nodes that carry sdTF item data, of all contributions. */
	private attributedNodes(): ITreeNode[] {
		const nodes: ITreeNode[] = [];
		for (const c of this.#ownContributions.values())
			nodes.push(...c.attributedNodes);
		for (const c of this.#contributions.values())
			nodes.push(...c.attributedNodes);
		return nodes;
	}

	/** Reads one node, or only its own data. */
	private readContribution(
		node: ITreeNode,
		ownDataOnly: boolean,
	): IContribution {
		const contribution: IContribution = {
			attributedNodes: [],
			overviewItems: [],
			serial: (node as ITreeNode & {serial?: number}).serial ?? 0,
			structureVersion:
				(node as ITreeNode & {structureVersion?: number})
					.structureVersion ?? 0,
		};
		const read = (n: ITreeNode) => {
			const data = n.data;
			let attributed = false;
			for (let i = 0, len = data.length; i < len; i++) {
				if (data[i] instanceof SDTFItemData) attributed = true;
				else if (data[i] instanceof SDTFOverviewData)
					contribution.overviewItems.push(<SDTFOverviewData>data[i]);
			}
			if (attributed) contribution.attributedNodes.push(n);
		};
		if (ownDataOnly) read(node);
		else node.traverse(read);
		return contribution;
	}

	/**
	 * Reads the scene tree again where it changed. The outputs of a session
	 * are read again when their node got a new version or a structure change
	 * since they were read. The others are not visited.
	 */
	private updateContributions() {
		const previous = this.#contributions;
		const previousOwn = this.#ownContributions;
		this.#contributions = new Map();
		this.#ownContributions = new Map();

		const keep = (
			node: ITreeNode,
			cache: Map<ITreeNode, IContribution>,
			target: Map<ITreeNode, IContribution>,
			ownDataOnly: boolean,
		) => {
			const old = cache.get(node);
			const serial = (node as ITreeNode & {serial?: number}).serial;
			const structure = (node as ITreeNode & {structureVersion?: number})
				.structureVersion;
			// a node of another implementation has no serial: read it again
			target.set(
				node,
				old &&
					serial !== undefined &&
					old.serial === serial &&
					old.structureVersion === structure
					? old
					: this.readContribution(node, ownDataOnly),
			);
		};

		const root = sceneTree.root;
		keep(root, previousOwn, this.#ownContributions, true);
		for (const child of root.children) {
			if (isSessionNode(child)) {
				keep(child, previousOwn, this.#ownContributions, true);
				for (const output of child.children)
					keep(output, previous, this.#contributions, false);
			} else {
				keep(child, previous, this.#contributions, false);
			}
		}
	}

	/** The overview of all contributions. */
	private mergeOverview(): ISDTFOverview {
		const out = new SDTFOverviewData({});
		for (const c of this.#ownContributions.values())
			for (const item of c.overviewItems) out.merge(item);
		for (const c of this.#contributions.values())
			for (const item of c.overviewItems) out.merge(item);
		return out.overview;
	}

	private sameOverview(a: ISDTFOverview, b: ISDTFOverview): boolean {
		return JSON.stringify(a) === JSON.stringify(b);
	}

	/** The values of the string attribute `layer` of an overview. */
	private layerValues(overview: ISDTFOverview): string[] {
		return (
			overview["layer"]?.find((a) => a.typeHint === "string")?.values ??
			[]
		);
	}

	private sameList(a: string[], b: string[]): boolean {
		return a.length === b.length && a.every((v, i) => v === b[i]);
	}

	/**
	 * Whether what the colours of a shown attribute depend on changed: the
	 * value range of a number, the values of a string.
	 */
	private shownAttributesChanged(
		before: ISDTFOverview,
		after: ISDTFOverview,
	): boolean {
		for (const a of this.#attributes) {
			const entry = (overview: ISDTFOverview) =>
				overview[a.key]?.find((e) => e.typeHint === a.type);
			const b = entry(before);
			const n = entry(after);
			if (!b && !n) continue;
			if (!b || !n) return true;
			if (
				b.min !== n.min ||
				b.max !== n.max ||
				!this.sameList(b.values ?? [], n.values ?? [])
			)
				return true;
		}
		return false;
	}

	/**
	 * The material handed out before that looks the same, or this one. The
	 * callback only builds unlit and standard materials from a color and an
	 * opacity, or copies of the default material that differ in opacity.
	 * Gem materials are not shared: the viewer writes the bounds of each
	 * geometry into them.
	 */
	private reuseMaterial(
		material: IMaterialAbstractData,
	): IMaterialAbstractData {
		let key: string;
		if (material instanceof MaterialGemData) return material;
		if (this.#materialCopies.has(material))
			key = "copy|" + material.opacity;
		else if (material instanceof MaterialUnlitData)
			key =
				"unlit|" +
				JSON.stringify(material.color) +
				"|" +
				material.opacity +
				"|" +
				material.depthWrite;
		else if (material instanceof MaterialStandardData)
			key =
				"standard|" +
				JSON.stringify(material.color) +
				"|" +
				material.opacity +
				"|" +
				material.depthWrite;
		else return material;
		const existing = this.#materials.get(key);
		if (existing) return existing;
		// the look of an unlit or standard material is fully in its key; a copy
		// of the default material is not (the default may have changed in place)
		const previous = this.#materialCopies.has(material)
			? undefined
			: this.#previousMaterials.get(key);
		const result = previous ?? material;
		this.#materials.set(key, result);
		return result;
	}

	private constructAttributeVisualization() {
		// the settings may have changed: the materials of this pass start
		// empty and take the ones of the last pass that look the same
		this.#previousMaterials = this.#materials;
		this.#materials = new Map();
		this.#visualized.clear();
		this.#materialCopies = new WeakSet();
		try {
			this.#appliedAttributes = JSON.stringify(this.#attributes);
		} catch {
			// never equal to a serialized value: the next call runs a pass
			this.#appliedAttributes = "";
		}
		this.assignVisualizationCallback();
		// One refresh of all items: the callback runs again and only the
		// materials and colours are applied (no matrices or bounding boxes);
		// the material batches are reconciled once, not once per item.
		this.#viewport.updateAttributeVisualization(this.attributedNodes());
	}

	private assignVisualizationCallback() {
		const visualize = (
			_overview: ISDTFOverview,
			itemData?: ISDTFItemData,
		) => {
			// early out if there are not attributes in this itemData
			if (!itemData || !itemData.attributes) {
				if (this.#attributes.length === 0) {
					return {
						matrix: IDENTITY_MATRIX,
						material: this.createMaterial(
							this.#layerMaterialType,
							this.#defaultLayer.color,
							this.#defaultLayer.enabled
								? this.#defaultLayer.opacity
								: 0,
						),
					};
				} else {
					return {
						matrix: IDENTITY_MATRIX,
						material: this.ghost(
							this.createMaterial(
								this.#layerMaterialType,
								this.#defaultMaterial.color,
								this.#defaultLayer.enabled
									? this.#defaultLayer.opacity *
											this.#defaultMaterial.opacity
									: 0,
							),
						),
					};
				}
			}

			// search for the responsible layer property, if none is found, default layer is assigned
			let layer: ILayer = this.defaultLayer;
			if (
				itemData.attributes["layer"] &&
				SdtfPrimitiveTypeGuard.isStringType(
					itemData.attributes["layer"].typeHint,
				)
			) {
				const layerAttributes = itemData.attributes["layer"];
				layer = this.#layers[layerAttributes.value];
			}

			// early out, layer is not enabled
			if (layer.enabled === false) {
				const mat = this.createMaterialCopy(this.#defaultMaterial);
				mat.opacity = 0;
				return {
					matrix: IDENTITY_MATRIX,
					material: this.ghost(mat),
				};
			}

			if (this.#attributes.length === 0) {
				// no attributes are specified, we go into layer visualization mode
				return {
					matrix: IDENTITY_MATRIX,
					material: this.createMaterial(
						this.#layerMaterialType,
						layer.color,
						layer.opacity,
					),
				};
			} else {
				// attributes are specified, we go into attribute visualization mode
				const material =
					this.#visualizedMaterialType === "unlit"
						? new MaterialUnlitData()
						: new MaterialStandardData();
				for (let i = 0; i < this.#attributes.length; i++) {
					const a = this.#attributes[i];
					if (
						itemData.attributes[a.key] &&
						itemData.attributes[a.key].typeHint === a.type
					) {
						const itemDataAttribute = itemData.attributes[a.key];
						const itemDataAttributeOverview =
							this.#overviewCache.get(a.key + ":" + a.type);

						switch (true) {
							case SdtfPrimitiveTypeGuard.isColorType(a.type):
								// multiply each color values with 255 to convert them to the range [0, 255]
								const convertedValue =
									itemDataAttribute.value.map(
										(v: number) => v * 255,
									);
								material.color = convertedValue;
								material.opacity *= layer.opacity;
								return {
									matrix: IDENTITY_MATRIX,
									material,
								};
							case SdtfPrimitiveTypeGuard.isNumberType(a.type):
								const numberAttribute = <INumberAttribute>a;
								const numberVisualizationData =
									AttributeVisualizationUtils.numberVisualization(
										itemDataAttribute.value,
										(numberAttribute.min !== undefined
											? numberAttribute.min
											: itemDataAttributeOverview?.min)!,
										(numberAttribute.max !== undefined
											? numberAttribute.max
											: itemDataAttributeOverview?.max)!,
										numberAttribute.visualization,
										this.#visualizedMaterialType,
										this.#defaultMaterial,
									);

								if (!numberVisualizationData) {
									return {
										matrix: IDENTITY_MATRIX,
										material,
									};
								} else {
									numberVisualizationData.material.opacity *=
										layer.opacity;
									return numberVisualizationData;
								}
							case SdtfPrimitiveTypeGuard.isStringType(a.type):
								const stringAttribute = <IStringAttribute>a;
								const stringVisualizationData =
									AttributeVisualizationUtils.stringVisualization(
										itemDataAttribute.value,
										stringAttribute.values ||
											itemDataAttributeOverview?.values,
										stringAttribute.visualization,
										this.#visualizedMaterialType,
										this.#defaultMaterial,
									);

								if (!stringVisualizationData) {
									return {
										matrix: IDENTITY_MATRIX,
										material,
									};
								} else {
									stringVisualizationData.material.opacity *=
										layer.opacity;
									return stringVisualizationData;
								}
							default:
								const defaultAttribute = <IDefaultAttribute>a;
								material.color = defaultAttribute.color;
								material.opacity *= layer.opacity;
								return {
									matrix: IDENTITY_MATRIX,
									material,
								};
						}
					}
				}

				// no attributes were found, return the default material adjusted by the layer opacity
				const mat = this.createMaterialCopy(this.#defaultMaterial);
				mat.opacity *= layer.opacity;
				return {
					matrix: IDENTITY_MATRIX,
					material: this.ghost(mat),
				};
			}
		};
		this.#visualized.clear();
		this.#assignedCallback = (overview, itemData) => {
			const key = this.visualizedKey(itemData);
			const known = this.#visualized.get(key);
			if (known) return {matrix: IDENTITY_MATRIX, material: known};
			const result = visualize(overview, itemData);
			const material = this.reuseMaterial(result.material);
			// gem materials are never shared
			if (!(material instanceof MaterialGemData))
				this.#visualized.set(key, material);
			return {matrix: result.matrix, material};
		};
		this.#viewport.visualizeAttributes = this.#assignedCallback;
	}

	/**
	 * What the result of the callback depends on: the layer, the first shown
	 * attribute (in `#attributes` order) the item carries with the matching
	 * type, and that attribute's value.
	 */
	private visualizedKey(itemData?: ISDTFItemData): string {
		if (!itemData || !itemData.attributes) return "none";
		const attributes = itemData.attributes;
		const layerAttribute = attributes["layer"];
		const layer =
			layerAttribute &&
			SdtfPrimitiveTypeGuard.isStringType(layerAttribute.typeHint)
				? "l" + layerAttribute.value
				: "d";
		for (let i = 0; i < this.#attributes.length; i++) {
			const a = this.#attributes[i];
			const attribute = attributes[a.key];
			if (attribute && attribute.typeHint === a.type)
				return (
					layer +
					"\u0000" +
					i +
					"\u0000" +
					JSON.stringify(attribute.value)
				);
		}
		return layer + "\u0000-1";
	}

	/**
	 * A ghost (a part drawn with the default material) whose opacity is
	 * between 0 and 1 takes the default material's `depthWrite`, or `false`
	 * when it is unset. Without depth write, ghosts that reuse one material
	 * (same kind and opacity, see `reuseMaterial`) are drawn in one static
	 * batch instead of one by one (SS-10880). Hidden ghosts (opacity 0, e.g. of a disabled layer) and
	 * ghosts the caller made opaque (`transparent: false`) are left as they were: an opaque material
	 * must write depth, and an attribute refresh does not turn it back on.
	 */
	private ghost(material: IMaterialAbstractData): IMaterialAbstractData {
		if (
			material.opacity > 0 &&
			material.opacity < 1 &&
			material.transparent !== false
		)
			material.depthWrite = this.#defaultMaterial.depthWrite ?? false;
		return material;
	}

	private createMaterialCopy(
		material: IMaterialAbstractData,
	): IMaterialAbstractData {
		const copy = this.copyMaterial(material);
		this.#materialCopies.add(copy);
		return copy;
	}

	private copyMaterial(
		material: IMaterialAbstractData,
	): IMaterialAbstractData {
		if (material instanceof MaterialGemData) {
			const newMaterial = new MaterialGemData();
			newMaterial.copy(material);
			return newMaterial;
		} else if (material instanceof MaterialShadowData) {
			const newMaterial = new MaterialShadowData();
			newMaterial.copy(material);
			return newMaterial;
		} else if (material instanceof MaterialSpecularGlossinessData) {
			const newMaterial = new MaterialSpecularGlossinessData();
			newMaterial.copy(material);
			return newMaterial;
		} else if (material instanceof MaterialStandardData) {
			const newMaterial = new MaterialStandardData();
			newMaterial.copy(material);
			return newMaterial;
		} else if (material instanceof MaterialUnlitData) {
			const newMaterial = new MaterialUnlitData();
			newMaterial.copy(material);
			return newMaterial;
		} else {
			return new MaterialStandardData();
		}
	}

	private createLayers() {
		this.#layers = {};
		if (this.#overview["layer"]) {
			const layerStringAttributeOverview = this.#overview["layer"].find(
				(a) => a.typeHint === "string",
			);
			if (
				layerStringAttributeOverview &&
				layerStringAttributeOverview.values
			) {
				for (
					let i = 0;
					i < layerStringAttributeOverview.values.length;
					i++
				) {
					this.#layers[layerStringAttributeOverview.values[i]] = {
						enabled: true,
						opacity: 1,
						color: this.defaultMaterial.color,
					};
				}
			}
		}
	}

	// #endregion Private Methods (2)
}
