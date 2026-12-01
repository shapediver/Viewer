/**
 * Unbuffered file body for uploadFileStream.
 *
 * `stream` is the PUT body. `size` is its declared length in bytes.
 * `format` is the MIME type, including any parameters such as charset.
 * `filename` is left off the slot request when it is undefined, and sent
 * as an empty string when the caller passed one.
 */
export interface IFileStreamUpload {
	stream: ReadableStream<Uint8Array>;
	size: number;
	format: string;
	filename?: string;
}
