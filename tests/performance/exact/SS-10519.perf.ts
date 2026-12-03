import {expect, type Page} from "@playwright/test";
import {open, test} from "./harness";

/**
 * SS-10519: the post-processing programs are compiled before the frame that
 * draws them, with the scene programs (SS-10384), and the render targets of
 * the chain are allocated in the same step.
 *
 * A program linked inside `renderer.render` makes that frame wait for the
 * driver (`load.programsCompiledInRender` of the budgets). Every case counts
 * those links, by program name:
 *
 * 1. Ambient occlusion added before the scene: the post-processing programs
 *    link with the scene update (the chain is built at the first scene
 *    bounds), outside a frame, and the first frame links none.
 * 2. Ambient occlusion added after the scene (the budget order): none.
 * 3. An AO option that builds a new program (`spp`, `samples`, `rings`,
 *    `resolutionScale`): none.
 * 4. A rebuilt chain (anti-aliasing technique, tone mapping): none.
 * 5. A canvas resize: none (the denoise program no longer depends on the
 *    size).
 * 6. HBAO as in case 1.
 * 7. A batch and a double-sided mesh: no normal pass program.
 * 8. No framebuffer of the chain is created while the first frame is
 *    drawn: the hidden viewport sizes its targets before the compile.
 *    (A resize of a shown viewport sizes them inside the frame; that is
 *    not part of this ticket.)
 *
 * A program first used inside a frame before the driver reported it
 * finished blocks that frame as well; every case counts those too, and
 * that a frame was drawn at all.
 *
 * Without KHR_parallel_shader_compile (SwiftShader) the compile links the
 * programs at once, still outside the draw, so the cases hold there too.
 */

interface Counters {
	/** Programs linked inside `renderer.render`, by name. */
	inRender: string[];
	/** Programs linked anywhere else, by name. */
	outside: string[];
	/** Framebuffers created for a target larger than 1x1 outside a compile. */
	framebuffers: number;
	/**
	 * Programs first used inside `renderer.render` before the driver
	 * reported them finished (KHR_parallel_shader_compile): the frame
	 * blocked on the link. Always 0 without the extension.
	 */
	stalls: number;
	/** Draws to the canvas, to know that frames were drawn at all. */
	canvasDraws: number;
}

test.describe.configure({timeout: 300_000});

/** No link and no blocked first use inside a frame, and a frame was drawn. */
function expectNoLinkInFrame(counters: Counters, note: string) {
	expect(counters.canvasDraws, note).toBeGreaterThan(0);
	expect(counters.inRender, note).toEqual([]);
	expect(counters.stalls, note).toBe(0);
}

/** Opens the page, creates the viewport and counts links and framebuffers. */
async function prepare(page: Page) {
	await open(page);
	await page.evaluate(async () => {
		const perf = (window as any).__perf;
		await perf.create({beautyDelay: 50});
		const gl = perf.gl;
		const renderer = perf.renderer;
		const counters: Counters = {
			inRender: [],
			outside: [],
			framebuffers: 0,
			stalls: 0,
			canvasDraws: 0,
		};
		let rendering = 0;
		let preparing = 0;
		let target: any = null;
		// the scenes drawn, to check what the scene was converted to
		const scenes = new Set<any>();

		// the material type three.js puts into every shader it builds
		const shaderNames = new WeakMap<WebGLShader, string>();
		const programNames = new WeakMap<WebGLProgram, string>();
		const shaderSource = gl.shaderSource.bind(gl);
		gl.shaderSource = (shader: WebGLShader, source: string) => {
			const name = /#define SHADER_TYPE (\S+)/.exec(source)?.[1];
			if (name) shaderNames.set(shader, name);
			return shaderSource(shader, source);
		};
		const attachShader = gl.attachShader.bind(gl);
		gl.attachShader = (program: WebGLProgram, shader: WebGLShader) => {
			const name = shaderNames.get(shader);
			if (name) programNames.set(program, name);
			return attachShader(program, shader);
		};
		const linkProgram = gl.linkProgram.bind(gl);
		gl.linkProgram = (program: WebGLProgram) => {
			const name = programNames.get(program) ?? "?";
			(rendering > 0 ? counters.inRender : counters.outside).push(name);
			return linkProgram(program);
		};
		// On the first use of a program three.js reads its info log (or its
		// uniforms), which blocks until the driver has linked it. Asking for
		// COMPLETION_STATUS_KHR first does not block.
		const parallel = gl.getExtension("KHR_parallel_shader_compile");
		const getProgramParameter = gl.getProgramParameter.bind(gl);
		const queried = new WeakSet<WebGLProgram>();
		const firstQuery = (program: WebGLProgram) => {
			if (queried.has(program)) return;
			queried.add(program);
			if (
				parallel &&
				rendering > 0 &&
				!getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)
			)
				counters.stalls++;
		};
		gl.getProgramParameter = (program: WebGLProgram, pname: number) => {
			if (!parallel || pname !== parallel.COMPLETION_STATUS_KHR)
				firstQuery(program);
			return getProgramParameter(program, pname);
		};
		const getProgramInfoLog = gl.getProgramInfoLog.bind(gl);
		gl.getProgramInfoLog = (program: WebGLProgram) => {
			firstQuery(program);
			return getProgramInfoLog(program);
		};
		const createFramebuffer = gl.createFramebuffer.bind(gl);
		gl.createFramebuffer = () => {
			// the 1x1 targets the compile binds are released right after
			if (preparing === 0 && target && target.width * target.height > 1)
				counters.framebuffers++;
			return createFramebuffer();
		};

		const wrap = (
			name: string,
			before: (...args: any[]) => void,
			after: () => void,
		) => {
			const original = renderer[name].bind(renderer);
			renderer[name] = (...args: unknown[]) => {
				before(...args);
				try {
					return original(...args);
				} finally {
					after();
				}
			};
		};
		wrap(
			"render",
			(scene: any) => {
				rendering++;
				scenes.add(scene);
			},
			() => {
				rendering--;
				if (renderer.getRenderTarget() === null) counters.canvasDraws++;
			},
		);
		wrap(
			"compile",
			() => preparing++,
			() => preparing--,
		);
		const initRenderTarget = renderer.initRenderTarget.bind(renderer);
		renderer.initRenderTarget = (renderTarget: any) => {
			preparing++;
			try {
				return initRenderTarget(renderTarget);
			} finally {
				preparing--;
			}
		};
		const setRenderTarget = renderer.setRenderTarget.bind(renderer);
		renderer.setRenderTarget = (renderTarget: any, ...rest: unknown[]) => {
			target = renderTarget;
			return setRenderTarget(renderTarget, ...rest);
		};
		(window as any).__counters = counters;
		(window as any).__scenes = scenes;
	});
}

/** Adds the boxes of the cases: a batch of three and one double-sided box. */
async function addScene(page: Page) {
	await page.evaluate(() => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		perf.addBoxes(
			3,
			new SDV.MaterialStandardData({
				color: "#dddddd",
				side: SDV.MATERIAL_SIDE.FRONT,
			}),
		);
		const single = perf.boxGeometry([5, 0, 0], [6, 1, 1]);
		single.material = new SDV.MaterialStandardData({
			color: "#aa5544",
			side: SDV.MATERIAL_SIDE.DOUBLE,
		});
		const node = new SDV.TreeNode("single");
		node.addData(single);
		SDV.sceneTree.root.addChild(node);
		SDV.sceneTree.root.updateVersion();
	});
}

/** Adds an AO effect and waits two animation frames. */
async function addAO(page: Page, type: "SSAO" | "HBAO" = "SSAO") {
	await page.evaluate(async (type) => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		perf.viewport.postProcessing.addEffect({
			type: SDV.POST_PROCESSING_EFFECT_TYPE[type],
		});
		for (let i = 0; i < 2; i++)
			await new Promise((resolve) => requestAnimationFrame(resolve));
	}, type);
}

/** Shows the scene and waits for the first frame and a settled one. */
async function show(page: Page) {
	await page.evaluate(async () => {
		const perf = (window as any).__perf;
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.nextFrame();
		await perf.nextFrame();
	});
}

/** Renders frames until a new canvas frame was drawn, twice. */
async function frames(page: Page) {
	await page.evaluate(async () => {
		const perf = (window as any).__perf;
		for (let i = 0; i < 2; i++) {
			perf.viewport.render();
			await perf.nextFrame();
		}
	});
}

/** The counters, cleared afterwards. */
async function take(page: Page): Promise<Counters> {
	return page.evaluate(() => {
		const counters: Counters = (window as any).__counters;
		const result = {
			inRender: [...counters.inRender],
			outside: [...counters.outside],
			framebuffers: counters.framebuffers,
			stalls: counters.stalls,
			canvasDraws: counters.canvasDraws,
		};
		counters.inRender.length = 0;
		counters.outside.length = 0;
		counters.framebuffers = 0;
		counters.stalls = 0;
		counters.canvasDraws = 0;
		return result;
	});
}

/** Sets an option on the AO effect of the viewport. */
async function setAOOption(page: Page, key: string, value: number) {
	await page.evaluate(
		([key, value]) => {
			const perf = (window as any).__perf;
			const postProcessing = perf.viewport.postProcessing;
			const tokens = postProcessing.getEffectTokens();
			const token = Object.keys(tokens)[0];
			postProcessing.getEffect(token)[key] = value;
		},
		[key, value] as const,
	);
}

for (const type of ["SSAO", "HBAO"] as const) {
	test(`SS-10519 ${type} added before the scene: the programs link with the scene update, none in the first frame`, async ({
		page,
	}) => {
		await prepare(page);
		await addAO(page, type);
		const early = await take(page);
		await addScene(page);
		await show(page);
		const load = await take(page);
		const note = JSON.stringify({early, load});
		// The chain is built at the first scene bounds, so its programs are
		// compiled with the scene update, before the first frame: the AO,
		// the denoise, the AO composite, the SMAA edges and weights, and the
		// SMAA blend with the tone mapping (all of type ShaderMaterial).
		expect(
			load.outside.filter((name) => name === "ShaderMaterial").length,
			note,
		).toBeGreaterThanOrEqual(6);
		expectNoLinkInFrame(load, note);
		// the normal pass programs are compiled with the scene
		expect(load.outside, note).toContain("MeshNormalMaterial");
	});
}

test("SS-10519 SSAO added after the scene: no program links in a frame", async ({
	page,
}) => {
	await prepare(page);
	await addScene(page);
	await show(page);
	await take(page);
	await addAO(page);
	await frames(page);
	const result = await take(page);
	const note = JSON.stringify(result);
	expect(result.outside, note).toContain("MeshNormalMaterial");
	expectNoLinkInFrame(result, note);
});

test("SS-10519 an AO option that builds a new program: no program links in a frame", async ({
	page,
}) => {
	await prepare(page);
	await addAO(page);
	await addScene(page);
	await show(page);
	await take(page);
	const result: Record<string, Counters> = {};
	for (const [key, value] of [
		["spp", 12],
		["samples", 8],
		["rings", 5],
		// full size AO: the denoise no longer upsamples
		["resolutionScale", 1],
	] as const) {
		await setAOOption(page, key, value);
		await frames(page);
		result[key] = await take(page);
	}
	const note = JSON.stringify(result);
	for (const counters of Object.values(result)) {
		// the option built a new program, outside the frame
		expect(counters.outside.length, note).toBeGreaterThan(0);
		expectNoLinkInFrame(counters, note);
	}
});

test("SS-10519 a rebuilt chain (anti-aliasing, tone mapping): no program links in a frame", async ({
	page,
}) => {
	await prepare(page);
	await addAO(page);
	await addScene(page);
	await show(page);
	await take(page);
	const result: Record<string, Counters> = {};
	await page.evaluate(() => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		perf.viewport.postProcessing.antiAliasingTechnique =
			SDV.ANTI_ALIASING_TECHNIQUE.FXAA;
	});
	await frames(page);
	result.fxaa = await take(page);
	await page.evaluate(() => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		perf.viewport.toneMapping =
			perf.viewport.toneMapping === SDV.TONE_MAPPING.AGX
				? SDV.TONE_MAPPING.NEUTRAL
				: SDV.TONE_MAPPING.AGX;
	});
	await frames(page);
	result.toneMapping = await take(page);
	const note = JSON.stringify(result);
	// the FXAA pass is a new program, compiled outside the frame
	expect(result.fxaa.outside.length, note).toBeGreaterThan(0);
	expectNoLinkInFrame(result.fxaa, note);
	// the tone mapping is a define of the last effect pass
	expect(result.toneMapping.outside.length, note).toBeGreaterThan(0);
	expectNoLinkInFrame(result.toneMapping, note);
});

test("SS-10519 a canvas resize: no program links", async ({page}) => {
	await prepare(page);
	await addAO(page);
	await addScene(page);
	await show(page);
	await take(page);
	const result: Record<string, Counters> = {};
	for (const [label, size] of [
		["smaller", {width: 1000, height: 700}],
		["back", {width: 1280, height: 720}],
	] as const) {
		await page.setViewportSize(size);
		await frames(page);
		result[label] = await take(page);
	}
	const note = JSON.stringify(result);
	for (const counters of Object.values(result)) {
		expectNoLinkInFrame(counters, note);
		// the denoise program is the same for every size
		expect(counters.outside, note).toEqual([]);
	}
});

test("SS-10519 SSAO on a batch and a double-sided mesh: the first frame links no normal pass program", async ({
	page,
}) => {
	await prepare(page);
	await addAO(page);
	await addScene(page);
	await show(page);
	const result = await take(page);
	const note = JSON.stringify(result);
	// the three boxes are drawn by a batch, so its normal program is covered
	const batched = await page.evaluate(() => {
		let found = false;
		for (const scene of (window as any).__scenes as Set<any>)
			scene.traverse((object: any) => {
				if (object.isBatchedMesh) found = true;
			});
		return found;
	});
	expect(batched, "the boxes were not batched").toBe(true);
	// one per side and kind of object: the batch and the double-sided box
	expect(
		result.outside.filter((name) => name === "MeshNormalMaterial").length,
		note,
	).toBeGreaterThanOrEqual(2);
	expectNoLinkInFrame(result, note);
});

test("SS-10519 SSAO: no framebuffer of the chain is created in a frame", async ({
	page,
}) => {
	await prepare(page);
	await take(page);
	await addAO(page);
	await addScene(page);
	await show(page);
	const result = await take(page);
	expect(result.framebuffers, JSON.stringify(result)).toBe(0);
});
