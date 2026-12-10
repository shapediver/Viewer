import {UuidGenerator} from "@shapediver/viewer.shared.services";
import {
	type ITreeNodeData,
	type SceneNodeChangeKind,
} from "@shapediver/viewer.shared.types";
import {nextVersion} from "./version";

export abstract class AbstractTreeNodeData implements ITreeNodeData {
	private readonly _dataId: string;
	private readonly _dataUuidGenerator: UuidGenerator = UuidGenerator.instance;

	private _dataConvertedObject: {[key: string]: unknown} = {};
	private _dataParentsUpdateVersions: {
		[key: string]: () => void;
	} = {};
	private _dataUpdateCallback:
		| ((newVersion: string, oldVersion: string) => void)
		| null = null;
	private _dataUpdateCallbackConvertedObject:
		| ((newObj: unknown, oldObj: unknown, viewport: string) => void)
		| null = null;
	private _dataVersion: string;

	/**
	 * Creates a tree node data object.
	 *
	 * @param id Id of this data object
	 */
	constructor(id?: string, version?: string) {
		this._dataId = id || this._dataUuidGenerator.create();
		this._dataVersion = version || nextVersion();
	}

	/**
	 * What a change of this data item (added to a node, removed from it, or
	 * given a new version) changes on the nodes that hold it. `undefined`:
	 * nothing that a viewport draws.
	 *
	 * @internal
	 */
	public get changeKind(): SceneNodeChangeKind | undefined {
		return "geometry";
	}

	public get convertedObject(): {[key: string]: unknown} {
		return this._dataConvertedObject;
	}

	public set convertedObject(value: {[key: string]: unknown}) {
		this._dataConvertedObject = value;
	}

	public get id(): string {
		return this._dataId;
	}

	public get parentsUpdateVersions(): {
		[key: string]: () => void;
	} {
		return this._dataParentsUpdateVersions;
	}

	public get updateCallback():
		| ((newVersion: string, oldVersion: string) => void)
		| null {
		return this._dataUpdateCallback;
	}

	public set updateCallback(
		value: ((newVersion: string, oldVersion: string) => void) | null,
	) {
		this._dataUpdateCallback = value;
	}

	public get updateCallbackConvertedObject():
		| ((newObj: unknown, oldObj: unknown, viewport: string) => void)
		| null {
		return this._dataUpdateCallbackConvertedObject;
	}

	public set updateCallbackConvertedObject(
		value:
			| ((newObj: unknown, oldObj: unknown, viewport: string) => void)
			| null,
	) {
		this._dataUpdateCallbackConvertedObject = value;
	}

	public get version(): string {
		return this._dataVersion;
	}

	/**
	 * Clones the tree node data.
	 */
	public clone(): ITreeNodeData {
		const clone = new (this.constructor as new () => ITreeNodeData)();
		return clone;
	}

	/**
	 * Records a change of `kind` on every node that holds this item, without
	 * a new version (for example an effect material that a viewport applies
	 * directly).
	 *
	 * @internal
	 */
	public noteParentsChange(kind: SceneNodeChangeKind): void {
		for (const callback of Object.values(this._dataParentsUpdateVersions))
			(callback as (changeOnly?: SceneNodeChangeKind) => void)(kind);
	}

	/**
	 * A data item serializes as an empty object. Its fields are plain
	 * properties, so without this `JSON.stringify` would also copy the
	 * geometry arrays and the parent callbacks' closures it can reach.
	 */
	public toJSON(): Record<string, never> {
		return {};
	}

	/**
	 * Update the version
	 */
	public updateVersion(): void {
		const oldVersion = this._dataVersion;
		this._dataVersion = nextVersion();

		// notify all parents about the version change
		Object.values(this._dataParentsUpdateVersions).forEach((cb) => cb());
		if (this._dataUpdateCallback)
			this._dataUpdateCallback(this._dataVersion, oldVersion);
	}
}
