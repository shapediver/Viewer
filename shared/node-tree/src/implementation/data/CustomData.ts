import {type ICustomData} from "@shapediver/viewer.shared.types";
import {AbstractTreeNodeData} from "../AbstractTreeNodeData";

export class CustomData extends AbstractTreeNodeData implements ICustomData {
	// #region Properties (1)

	private _data: {[key: string]: any};

	// #endregion Properties (1)

	// #region Constructors (1)

	/**
	 * Creates a custom data node.
	 *
	 * @param _data the data as key- value pairs
	 * @param id the id
	 */
	constructor(data: {[key: string]: any}, id?: string, version?: string) {
		super(id, version);
		this._data = data;
	}

	// #endregion Constructors (1)

	// #region Public Accessors (2)

	public get data(): {[key: string]: any} {
		return this._data;
	}

	public set data(value: {[key: string]: any}) {
		this._data = value;
	}

	// #endregion Public Accessors (2)

	// #region Public Methods (1)

	/**
	 * Clones the scene graph data.
	 */
	public clone(): ICustomData {
		return new CustomData({...this.data}, this.id, this.version);
	}

	// #endregion Public Methods (1)
}
