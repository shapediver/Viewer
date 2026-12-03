/**
 * Unbuffered file body for uploadFileStream.
 *
 * `stream` is the PUT body. `size` is its declared length in bytes.
 * `format` is the media type. The geometry upload matches it against the
 * parameter MIME list, which has no Content-Type parameters.
 * `filename` is left off the slot request when it is undefined, and sent
 * as an empty string when the caller passed one.
 */
export interface IFileStreamUpload {
	stream: ReadableStream<Uint8Array>;
	size: number;
	format: string;
	filename?: string;
}
