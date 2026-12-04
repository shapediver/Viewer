/**
 * Build a JSON-only sdTF v1 file (no binary body) with one chunk and one data
 * item per index, so that no binary fixture is committed. Layout as written by
 * `@shapediver/sdk.sdtf-v1`: a 20 byte header (`sdtf`, version 1, total
 * length, JSON length, content format 0) and the JSON content.
 *
 * Each item is a string and carries two attributes: `layer` (string) and
 * `height` (double, the item index). The viewer names the item nodes "0" to
 * "items-1" and the chunk node by `chunkName`, so with `syntheticGlb`'s
 * `rootName` option the chunk matches the root node and the items match the
 * mesh groups.
 */
export function syntheticSdtf(options: {
	chunkName: string;
	items: number;
}): Buffer {
	const {chunkName, items} = options;
	const json = {
		asset: {generator: "syntheticSdtf", version: "1.0"},
		chunks: [
			{
				items: Array.from({length: items}, (_, i) => i),
				name: chunkName,
			},
		],
		nodes: [],
		items: Array.from({length: items}, (_, i) => ({
			attributes: i,
			typeHint: 0,
			value: `item${i}`,
		})),
		attributes: Array.from({length: items}, (_, i) => ({
			layer: {typeHint: 0, value: i % 2 ? "odd" : "even"},
			height: {typeHint: 1, value: i + 0.5},
		})),
		typeHints: [{name: "string"}, {name: "double"}],
		accessors: [],
		bufferViews: [],
		buffers: [],
	};
	const content = Buffer.from(JSON.stringify(json));
	const header = Buffer.alloc(20);
	header.write("sdtf", 0, "ascii");
	header.writeUInt32LE(1, 4);
	header.writeUInt32LE(20 + content.length, 8);
	header.writeUInt32LE(content.length, 12);
	header.writeUInt32LE(0, 16);
	return Buffer.concat([header, content]);
}
