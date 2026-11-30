import {expect, type Page} from "@playwright/test";
import {open, skipOnSoftwareRenderer, test} from "./harness";

/**
 * SS-10690: the opt-in hard shadow, viewport.shadowFilter = "hard".
 *
 * 1. "hard": the shadow lookup of a lit pixel reads the shadow map once (the
 *    default "smooth" reads it 16 times), and no PCSS kernel is in the
 *    program, also with softShadows on.
 * 2. Switching the filter rebuilds the lit programs once; the camera and the
 *    beauty fade rebuild none, and going back finds the earlier programs.
 * 3. "hard": the soft-shadow blend is 0 in every frame.
 *
 * The reads are counted in the source of the linked fragment shader: the
 * lines of `getShadow` that are active under the defines of the program.
 * All of it needs the shadow map, which is off on SwiftShader.
 */

interface Counters {
	links: number;
	blends: (number | null)[];
}

/** Opens the page, creates the viewport and counts program links. */
async function prepare(
	page: Page,
	settings: {
		softShadows: boolean;
		shadowFilter?: "smooth" | "hard";
		beautyDuration?: number;
	},
) {
	await skipOnSoftwareRenderer(page, "the shadow map is off on SwiftShader");
	await open(page);
	await page.evaluate(async (settings) => {
		const perf = (window as any).__perf;
		await perf.create({
			shadows: true,
			softShadows: settings.softShadows,
			beautyDelay: 50,
			beautyDuration: settings.beautyDuration ?? 0,
		});
		if (settings.shadowFilter)
			perf.viewport.shadowFilter = settings.shadowFilter;
		(
			perf.viewport.lightScene ?? perf.viewport.createLightScene()
		).addDirectionalLight({castShadow: true, direction: [-1, -1, -2]});
		const gl = perf.gl;
		const counters: Counters = {links: 0, blends: []};
		const linkProgram = gl.linkProgram.bind(gl);
		gl.linkProgram = (program: WebGLProgram) => {
			counters.links++;
			return linkProgram(program);
		};
		// the soft-shadow blend uniform of the first lit material
		const blend = (): number | null => {
			const SDV = (window as any).SDV;
			const node = SDV.sceneTree.root.children.find(
				(child: {name: string}) => child.name === "box0",
			);
			const mesh = node?.data[0]?.convertedObject[perf.viewport.id];
			const own = mesh?.material;
			const candidates: any[] = [
				mesh?.userData?.batchedMesh?.material,
				...(Array.isArray(own) ? own : [own]),
			];
			for (const material of candidates) {
				const uniform = material?.userData?.shader?.uniforms?.blending;
				if (uniform) return uniform.value;
			}
			return null;
		};
		const renderer = perf.renderer;
		const render = renderer.render.bind(renderer);
		renderer.render = (scene: any, camera: any) => {
			const result = render(scene, camera);
			if (renderer.getRenderTarget() === null)
				counters.blends.push(blend());
			return result;
		};
		(window as any).__counters = counters;
	}, settings);
}

/** Adds two lit boxes and draws the first frame. */
async function addBoxes(page: Page) {
	await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		perf.addBoxes(
			2,
			new SDV.MaterialStandardData({
				color: "#dddddd",
				side: SDV.MATERIAL_SIDE.FRONT,
			}),
		);
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.nextFrame();
	});
}

/**
 * Per lit program: the shadow-map reads of one `getShadow` call and whether
 * the PCSS kernel is defined. Evaluated in the page.
 */
async function readPrograms(page: Page) {
	return page.evaluate(() => {
		const perf = (window as any).__perf;
		const gl = perf.gl;
		const sources: string[] = (perf.renderer.info.programs ?? []).map(
			(program: any) => gl.getShaderSource(program.fragmentShader) ?? "",
		);
		// the lines of getShadow that are active under the program's defines
		const reads = (source: string): number => {
			const defined = new Set<string>();
			for (const line of source.split("\n")) {
				const define = /^\s*#define\s+(\w+)/.exec(line);
				if (define) defined.add(define[1]);
			}
			const start = source.lastIndexOf("float getShadow(");
			const lines = source.slice(start).split("\n");
			const active: boolean[] = [true];
			let count = 0;
			let depth = 0;
			let entered = false;
			for (const line of lines) {
				const text = line.trim();
				const on = active[active.length - 1];
				const ifdef = /^#ifdef\s+(\w+)/.exec(text);
				const ifndef = /^#ifndef\s+(\w+)/.exec(text);
				const ifdefined = /^#if\s+defined\(\s*(\w+)\s*\)\s*$/.exec(
					text,
				);
				if (ifdef) active.push(on && defined.has(ifdef[1]));
				else if (ifndef) active.push(on && !defined.has(ifndef[1]));
				else if (ifdefined)
					active.push(on && defined.has(ifdefined[1]));
				else if (text.startsWith("#if")) active.push(false);
				else if (text.startsWith("#else")) {
					const top = active.pop() as boolean;
					const parent = active[active.length - 1];
					active.push(parent && !top);
				} else if (text.startsWith("#endif")) active.pop();
				else if (on) {
					count += (text.match(/getPCSSDepthCompare\(/g) ?? [])
						.length;
					for (const char of text) {
						if (char === "{") {
							depth++;
							entered = true;
						} else if (char === "}") depth--;
					}
					if (entered && depth === 0) break;
				}
			}
			return count;
		};
		const lit = sources.filter((source) =>
			source.includes("float getShadow("),
		);
		return {
			lit: lit.length,
			reads: [...new Set(lit.map(reads))],
			kernel: lit.filter((source) =>
				source.includes("#define SDV_SOFT_SHADOWS"),
			).length,
			hard: lit.filter((source) =>
				source.includes("#define SDV_HARD_SHADOWS"),
			).length,
		};
	});
}

test("SS-10690 shadowFilter hard: the shadow lookup reads the shadow map once, without the PCSS kernel", async ({
	page,
}) => {
	// softShadows on: the hard filter wins and leaves the kernel out
	await prepare(page, {softShadows: true, shadowFilter: "hard"});
	await addBoxes(page);
	const result = await readPrograms(page);
	const note = JSON.stringify(result);
	expect(result.lit, note).toBeGreaterThan(0);
	expect(result.reads, note).toEqual([1]);
	expect(result.kernel, note).toBe(0);
	expect(result.hard, note).toBe(result.lit);
});

test("SS-10690 shadowFilter smooth (default): the shadow lookup reads the shadow map 16 times", async ({
	page,
}) => {
	await prepare(page, {softShadows: false});
	await addBoxes(page);
	const result = await readPrograms(page);
	const note = JSON.stringify(result);
	expect(result.lit, note).toBeGreaterThan(0);
	expect(result.reads, note).toEqual([16]);
	expect(result.hard, note).toBe(0);
	expect(
		await page.evaluate(() => (window as any).__perf.viewport.shadowFilter),
		note,
	).toBe("smooth");
});

test("SS-10690 switching shadowFilter rebuilds the lit programs once, the camera and the fade none", async ({
	page,
}) => {
	await prepare(page, {softShadows: true, beautyDuration: 400});
	await addBoxes(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const counters: Counters = (window as any).__counters;
		const settle = async () => {
			for (let i = 0; i < 3; i++) await perf.nextFrame();
		};
		await settle();
		const out: Record<string, number> = {};
		counters.links = 0;
		perf.viewport.shadowFilter = "hard";
		await settle();
		out.switchHard = counters.links;
		counters.links = 0;
		await perf.viewport.camera.zoomTo(undefined, {duration: 0});
		await settle();
		await new Promise((resolve) => setTimeout(resolve, 800));
		await settle();
		out.cameraAndFade = counters.links;
		counters.links = 0;
		perf.viewport.shadowFilter = "smooth";
		await settle();
		// going back finds the programs of the first state again
		out.switchSmooth = counters.links;
		return out;
	});
	const note = JSON.stringify(result);
	expect(result.switchHard, note).toBeGreaterThan(0);
	expect(result.cameraAndFade, note).toBe(0);
	expect(result.switchSmooth, note).toBe(0);
	// the programs in use follow the setting
	const after = await readPrograms(page);
	expect(after.lit, JSON.stringify(after)).toBeGreaterThan(0);
	expect(after.reads, JSON.stringify(after)).toContain(16);
});

test("SS-10690 shadowFilter hard: the soft-shadow blend is 0 in every frame", async ({
	page,
}) => {
	await prepare(page, {softShadows: true, shadowFilter: "hard"});
	await addBoxes(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const counters: Counters = (window as any).__counters;
		await new Promise((resolve) => setTimeout(resolve, 400));
		await perf.nextFrame();
		for (let i = 0; i < 5; i++) {
			perf.viewport.render();
			await perf.nextFrame();
		}
		await perf.viewport.camera.zoomTo(undefined, {duration: 0});
		await perf.nextFrame();
		await new Promise((resolve) => setTimeout(resolve, 400));
		await perf.nextFrame();
		return {
			frames: counters.blends.length,
			blends: [...new Set(counters.blends)],
		};
	});
	const note = JSON.stringify(result);
	expect(result.frames, note).toBeGreaterThanOrEqual(6);
	expect(result.blends, note).toEqual([0]);
});
