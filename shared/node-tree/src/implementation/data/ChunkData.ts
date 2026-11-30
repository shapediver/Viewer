import {ResOutputChunk} from "@shapediver/sdk.geometry-api-sdk-v2";
import {type IChunkData} from "@shapediver/viewer.shared.types";
import {AbstractTreeNodeData} from "../AbstractTreeNodeData";

export class ChunkData extends AbstractTreeNodeData implements IChunkData {
	private readonly _chunk: ResOutputChunk;

	constructor(chunk: ResOutputChunk) {
		super(chunk.id);
		this._chunk = chunk;
	}

	/** @internal Chunk information is not drawn by WebGL: no change kind. */
	public get changeKind(): undefined {
		return undefined;
	}

	get id(): string {
		return this._chunk.id;
	}

	get name(): string {
		return this._chunk.name;
	}

	get typeHint(): string {
		return this._chunk.typeHint;
	}

	get tooltip(): string | undefined {
		return this._chunk.tooltip;
	}

	get displayname(): string {
		return this._chunk.displayname;
	}

	get hidden(): boolean {
		return this._chunk.hidden;
	}

	clone(): IChunkData {
		return new ChunkData(this._chunk);
	}
}
