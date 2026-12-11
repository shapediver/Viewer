// Splits the exact performance tests into CI shards of about equal run time.
//
// Playwright's own --shard splits by test count, and the exact tests differ a
// lot in run time, so one shard would take several times as long as another.
// This script assigns whole files instead, by their measured SwiftShader run
// time in exact-durations.json (longest first, each to the shortest shard).
//
//   node tests/performance/exact-shard.mjs <shard> <total>
//     Prints the files of shard <shard> (1-based), one per line, relative to
//     tests/performance. A file without a measured time counts as the median.
//
//   node tests/performance/exact-shard.mjs --update <log> [<log> ...]
//     Rewrites exact-durations.json from the list-reporter output of the exact
//     tests (the CI job logs of all shards, or a local run).

import fs from "fs";
import path from "path";
import {fileURLToPath} from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
const durationsFile = path.join(here, "exact-durations.json");

const listFiles = () =>
	fs
		.readdirSync(path.join(here, "exact"))
		.filter((f) => f.endsWith(".perf.ts"))
		.sort()
		.map((f) => `exact/${f}`);

const fail = (message) => {
	console.error(message);
	process.exit(1);
};

/** Sums the "(1.2s)" / "(750ms)" times of the list reporter per file. */
const update = (logs) => {
	const line =
		/(exact\/[^\s:]+\.perf\.ts):\d+:\d+ .*\((\d+(?:\.\d+)?)(m?s)\)\s*$/;
	const totals = {};
	for (const log of logs) {
		for (const text of fs.readFileSync(log, "utf8").split(/\r?\n/)) {
			const m = line.exec(text);
			if (!m) continue;
			const seconds = Number(m[2]) / (m[3] === "ms" ? 1000 : 1);
			totals[m[1]] = (totals[m[1]] ?? 0) + seconds;
		}
	}
	if (Object.keys(totals).length === 0) fail("No exact test results found.");
	const sorted = Object.fromEntries(
		Object.keys(totals)
			.sort()
			.map((f) => [f, Math.round(totals[f])]),
	);
	fs.writeFileSync(durationsFile, JSON.stringify(sorted, null, "\t") + "\n");
	console.log(
		`Wrote ${Object.keys(sorted).length} files to ${durationsFile}`,
	);
};

const shard = (current, total) => {
	if (!(Number.isInteger(total) && total >= 1)) fail("Invalid total.");
	if (!(Number.isInteger(current) && current >= 1 && current <= total))
		fail("Invalid shard.");
	const durations = JSON.parse(fs.readFileSync(durationsFile, "utf8"));
	const known = Object.values(durations).sort((a, b) => a - b);
	const median = known.length ? known[Math.floor(known.length / 2)] : 1;
	const files = listFiles().map((f) => ({f, d: durations[f] ?? median}));
	files.sort((a, b) => b.d - a.d || a.f.localeCompare(b.f));
	const shards = Array.from({length: total}, () => ({d: 0, files: []}));
	for (const file of files) {
		// The shortest shard; ties go to the lowest index.
		const target = shards.reduce((min, s) => (s.d < min.d ? s : min));
		target.d += file.d;
		target.files.push(file.f);
	}
	const mine = shards[current - 1];
	// Playwright runs every test when it gets no file filter.
	if (mine.files.length === 0) fail(`Shard ${current} has no files.`);
	console.error(
		`Shard ${current}/${total}: ${mine.files.length} files, about ${Math.round(mine.d)} s`,
	);
	console.log(mine.files.sort().join("\n"));
};

const args = process.argv.slice(2);
if (args[0] === "--update") update(args.slice(1));
else shard(Number(args[0]), Number(args[1]));
