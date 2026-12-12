/**
 * check-settings-package.ts
 *
 * Release check for utils/settings (@shapediver/viewer.settings). That package
 * is not part of the pnpm workspace or lerna, so no workflow publishes it.
 * The check fails when:
 *   1. a workspace package pins another version than utils/settings/package.json,
 *   2. that version is not published on npmjs,
 *   3. utils/settings/src changed after the version was last set.
 *
 * Usage:
 *   npx ts-node -T scripts/release/check-settings-package.ts
 *
 * Exits with 1 and one message per problem, or prints one OK line.
 */

import {execFileSync} from "child_process";
import * as fs from "fs";
import * as path from "path";

const ROOT = path.resolve(__dirname, "../..");
const SETTINGS_NAME = "@shapediver/viewer.settings";
const SETTINGS_DIR = "utils/settings";
const REGISTRY = "https://registry.npmjs.org/";

function run(cmd: string, args: string[]): string {
	return execFileSync(cmd, args, {
		cwd: ROOT,
		encoding: "utf8",
		stdio: "pipe",
		// npm is npm.cmd on Windows, which needs a shell
		shell: cmd === "npm" && process.platform === "win32",
	}).trim();
}

function readJson(file: string): any {
	return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Directories of all workspace packages, from the globs in pnpm-workspace.yaml. */
function workspaceDirs(): string[] {
	const yaml = fs.readFileSync(
		path.join(ROOT, "pnpm-workspace.yaml"),
		"utf8",
	);
	const section = yaml.split(/^packages:\s*$/m)[1] || "";
	const dirs: string[] = [];
	for (const line of section.split(/\r?\n/)) {
		const match = /^\s+-\s+["']?([^"']+?)["']?\s*$/.exec(line);
		if (!match) {
			if (line.trim() !== "") break;
			continue;
		}
		const glob = match[1];
		if (glob.endsWith("/*")) {
			const base = glob.slice(0, -2);
			const baseDir = path.join(ROOT, base);
			if (!fs.existsSync(baseDir)) continue;
			for (const entry of fs.readdirSync(baseDir)) {
				dirs.push(`${base}/${entry}`);
			}
		} else {
			dirs.push(glob);
		}
	}
	return dirs;
}

function main(): void {
	const problems: string[] = [];
	const version: string = readJson(
		path.join(ROOT, SETTINGS_DIR, "package.json"),
	).version;

	// 1. every workspace package pins the current version
	for (const dir of workspaceDirs()) {
		const file = path.join(ROOT, dir, "package.json");
		if (!fs.existsSync(file)) continue;
		const pkg = readJson(file);
		for (const field of [
			"dependencies",
			"devDependencies",
			"peerDependencies",
		]) {
			const pinned = pkg[field]?.[SETTINGS_NAME];
			if (pinned !== undefined && pinned !== version) {
				problems.push(
					`${dir}: pins ${pinned}, ${SETTINGS_DIR} is ${version}`,
				);
			}
		}
	}

	// 2. the version is published on npmjs
	let published = "";
	try {
		published = run("npm", [
			"view",
			`${SETTINGS_NAME}@${version}`,
			"version",
			"--registry",
			REGISTRY,
		]);
	} catch {
		// not published, or npm failed
	}
	if (published !== version) {
		problems.push(
			`${SETTINGS_NAME} ${version} is not published on npmjs. Publish ${SETTINGS_DIR} by hand first.`,
		);
	}

	// 3. the source did not change after the last version bump
	try {
		const bump = run("git", [
			"log",
			"-1",
			"--format=%H",
			// matches the "version": line (dots stand for the quotes)
			"-G.version.:",
			"--",
			`${SETTINGS_DIR}/package.json`,
		]);
		if (!bump) {
			throw new Error("no commit found that sets the version");
		}
		const changed = run("git", [
			"rev-list",
			`${bump}..HEAD`,
			"--",
			`${SETTINGS_DIR}/src`,
		]);
		if (changed) {
			const list = run("git", [
				"log",
				"--oneline",
				"-10",
				`${bump}..HEAD`,
				"--",
				`${SETTINGS_DIR}/src`,
			]);
			problems.push(
				`${SETTINGS_DIR}/src changed after its version was set to ${version}: give ${SETTINGS_DIR} a new version and publish it.\n${list}`,
			);
		}
	} catch (e) {
		problems.push(
			`Could not check ${SETTINGS_DIR}/src history with git (shallow clone?): ${
				e instanceof Error ? e.message : String(e)
			}`,
		);
	}

	if (problems.length > 0) {
		console.error(
			`Settings package check failed:\n- ${problems.join("\n- ")}`,
		);
		process.exit(1);
	}
	console.log(`OK: ${SETTINGS_NAME} ${version} is published and up to date.`);
}

main();
