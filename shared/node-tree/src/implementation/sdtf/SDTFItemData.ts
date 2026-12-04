import {SdtfTypeHintName} from "@shapediver/sdk.sdtf-v1";
import {
	type ISDTFAttributeData,
	type ISDTFItemData,
} from "@shapediver/viewer.shared.types";
import {AbstractTreeNodeData} from "../AbstractTreeNodeData";

export class SDTFItemData
	extends AbstractTreeNodeData
	implements ISDTFItemData
{
	// #region Properties (3)

	private readonly _typeHint;
	private readonly _value;

	private _attributes: {
		[key: string]: ISDTFAttributeData;
	} = {};
	private _resolvedValue: any;

	// #endregion Properties (3)

	// #region Constructors (1)

	constructor(
		typeHint: SdtfTypeHintName | string,
		value: any,
		attributes: {
			[key: string]: ISDTFAttributeData;
		},
		id?: string,
		version?: string,
	) {
		super(id, version);
		this._attributes = attributes;
		this._typeHint = typeHint;
		this._value = value;
	}

	// #endregion Constructors (1)

	/** @internal sdTF data is not drawn by WebGL: no change kind. */
	public get changeKind(): undefined {
		return undefined;
	}

	// #region Public Accessors (3)

	public get attributes(): {
		[key: string]: ISDTFAttributeData;
	} {
		return this._attributes;
	}

	public get typeHint(): SdtfTypeHintName | string {
		return this._typeHint;
	}

	public get value(): any {
		if (this._value instanceof Function && !this._resolvedValue) {
			this._resolvedValue = this._value();
			return this._resolvedValue;
		} else if (this._value instanceof Function) {
			return this._resolvedValue;
		}
		return this._value;
	}

	// #endregion Public Accessors (3)

	// #region Public Methods (1)

	/**
	 * Clones the scene graph data.
	 */
	public clone(): ISDTFItemData {
		return new SDTFItemData(
			this.typeHint,
			this.value,
			this.attributes,
			this.id,
			this.version,
		);
	}

	// #endregion Public Methods (1)
}
