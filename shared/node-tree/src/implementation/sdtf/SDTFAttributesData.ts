import {SdtfTypeHintName} from "@shapediver/sdk.sdtf-v1";
import {
	type ISDTFAttributeData,
	type ISDTFAttributesData,
} from "@shapediver/viewer.shared.types";
import {AbstractTreeNodeData} from "../AbstractTreeNodeData";

export class SDTFAttributeData implements ISDTFAttributeData {
	// #region Properties (2)

	private readonly _typeHint;
	private readonly _value;

	private _resolvedValue: any;

	// #endregion Properties (2)

	// #region Constructors (1)

	constructor(typeHint: SdtfTypeHintName | string, value: any) {
		this._typeHint = typeHint;
		this._value = value;
	}

	// #endregion Constructors (1)

	// #region Public Accessors (2)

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

	// #endregion Public Accessors (2)
}

// export class SDTFAttributeAsyncData {
//     // #region Properties (2)

//     readonly #typeHint;
//     readonly #accessor;
//     private _value: Promise<any> | undefined;
//     private readonly _loadAccessor: (accessorID: number) => Promise<any>

//     // #endregion Properties (2)

//     // #region Constructors (1)

//     constructor(
//             typeHint: string,
//             accessor: number,
//         private readonly _loadAccessor: (accessorID: number) => Promise<any>
//     ) {
//         this._typeHint = typeHint;
//         this._accessor = accessor;
//     }

//     public get value(): Promise<any> {
//         if (this.value !== undefined) {
//             return this._value!;
//         } else {
//             this._value = this._loadAccessor!(this._accessor!);
//             return this._value;
//         }
//     }

//     public get typeHint(): string {
//         return this._typeHint;
//     }

//     // #endregion Constructors (1)
// }

export class SDTFAttributesData
	extends AbstractTreeNodeData
	implements ISDTFAttributesData
{
	// #region Properties (1)

	private readonly _attributes: {
		[key: string]: SDTFAttributeData;
	} = {};

	// #endregion Properties (1)

	// #region Constructors (1)

	constructor(
		attributes: {
			[key: string]: SDTFAttributeData;
		} = {},
		id?: string,
		version?: string,
	) {
		super(id, version);
		this._attributes = attributes;
	}

	// #endregion Constructors (1)

	/** @internal sdTF data is not drawn by WebGL: no change kind. */
	public get changeKind(): undefined {
		return undefined;
	}

	// #region Public Accessors (1)

	public get attributes(): {
		[key: string]: SDTFAttributeData;
	} {
		return this._attributes;
	}

	// #endregion Public Accessors (1)

	// #region Public Methods (1)

	/**
	 * Clones the scene graph data.
	 */
	public clone(): ISDTFAttributesData {
		return new SDTFAttributesData(this.attributes, this.id, this.version);
	}

	// #endregion Public Methods (1)
}
