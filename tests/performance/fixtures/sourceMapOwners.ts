import * as fs from "fs";
import * as path from "path";

/**
 * Says which source file a function of the built bundle comes from, so a
 * count of JavaScript calls can be split by package. V8 precise coverage
 * names a function by its offset in the bundle; the bundle's source map
 * (`bundle.js.map`, written by the production build) maps that offset to a
 * file. The bundle is one line, so an offset is a column.
 *
 * The Viewer packages are bundled from their `dist/` files, so a source
 * looks like `../../shared/node-tree/dist/implementation/TreeNode.js`.
 */

const BASE64 =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const DIGITS = new Map([...BASE64].map((c, i) => [c, i]));

interface Segment {
	column: number;
	source: number;
}

/** The segments of the first (only) line of a source map's `mappings`. */
function segmentsOf(mappings: string): Segment[] {
	const segments: Segment[] = [];
	let column = 0;
	let source = 0;
	let line = 0;
	let name = 0;
	let sourceLine = 0;
	let sourceColumn = 0;
	for (const part of mappings.split(/(?=[;,])/)) {
		const text = part.replace(/^[;,]/, "");
		if (part.startsWith(";")) {
			line++;
			column = 0;
		}
		if (line > 0) break;
		if (!text) continue;
		const values: number[] = [];
		let shift = 0;
		let value = 0;
		for (const char of text) {
			const digit = DIGITS.get(char)!;
			value += (digit & 31) << shift;
			if (digit & 32) {
				shift += 5;
				continue;
			}
			values.push(value & 1 ? -(value >> 1) : value >> 1);
			shift = 0;
			value = 0;
		}
		column += values[0];
		if (values.length < 4) continue;
		source += values[1];
		sourceLine += values[2];
		sourceColumn += values[3];
		if (values.length > 4) name += values[4];
		segments.push({column, source});
	}
	void sourceLine;
	void sourceColumn;
	void name;
	return segments;
}

export interface SourceOwners {
	/** The source file of the function that starts at `offset`, or "". */
	sourceOf(offset: number): string;
}

/** Reads `<bundle>.map` next to the bundle file. */
export function sourceOwners(bundleFile: string): SourceOwners {
	const map = JSON.parse(fs.readFileSync(bundleFile + ".map", "utf8")) as {
		sources: string[];
		mappings: string;
	};
	const segments = segmentsOf(map.mappings);
	return {
		sourceOf(offset: number) {
			// The segment at or before `offset`; a function's first
			// characters can be unmapped, so look a few characters in.
			for (const delta of [0, 1, 2, 4, 8, 16, 32]) {
				let low = 0;
				let high = segments.length - 1;
				if (high < 0 || segments[0].column > offset + delta) continue;
				while (low < high) {
					const middle = (low + high + 1) >> 1;
					if (segments[middle].column <= offset + delta) low = middle;
					else high = middle - 1;
				}
				const source = map.sources[segments[low].source];
				if (source) return source;
			}
			return "";
		},
	};
}

/** The package folder of a source, such as `shared/node-tree`. */
export function packageOf(source: string): string {
	const clean = source.replace(/\\/g, "/");
	const dist = clean.match(/([^/]+\/[^/]+)\/dist\//);
	if (dist) return dist[1];
	const modules = clean.match(
		/node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)/,
	);
	return modules ? `nm:${modules[1]}` : path.basename(clean);
}
