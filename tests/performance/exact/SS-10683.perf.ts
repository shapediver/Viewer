import {expect, type Page} from "@playwright/test";
import {open, skipOnSoftwareRenderer, test} from "./harness";

/**
 * SS-10683: the cost of a plain shadow (one directional light, softShadows
 * off).
 *
 * 1. softShadows off: the soft-shadow blend is 0 in every frame (it was 0.1
 *    in the interactive frames).
 * 2. softShadows off: no program contains the PCSS kernel. Switching the
 *    setting rebuilds the lit programs once; the camera and the beauty fade
 *    rebuild none.
 * 3. The shadow depth programs are built in the parallel compile: the first
 *    frame links no program.
 * 4. Lines and points do not draw into the shadow map by default.
 *
 * All of it needs the shadow map, which is off on SwiftShader.
 */

interface Counters {
	links: number;
	frames: {links: number; blend: number | null; target: boolean}[];
}

/** Opens the page, creates the viewport and counts program links. */
async function prepare(
	page: Page,
	settings: {softShadows: boolean; beautyDuration?: number},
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
		// one directional light that casts a shadow
		(
			perf.viewport.lightScene ?? perf.viewport.createLightScene()
		).addDirectionalLight({castShadow: true, direction: [-1, -1, -2]});
		const gl = perf.gl;
		const counters: Counters = {links: 0, frames: []};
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
			const before = counters.links;
			const result = render(scene, camera);
			counters.frames.push({
				links: counters.links - before,
				blend: blend(),
				target: renderer.getRenderTarget() !== null,
			});
			return result;
		};
		(window as any).__counters = counters;
	}, settings);
}

test("SS-10683 softShadows off: the soft-shadow blend is 0 in every frame", async ({
	page,
}) => {
	await prepare(page, {softShadows: false});
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const counters: Counters = (window as any).__counters;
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
		// the beauty rendering of the load, so the next frames are interactive
		await new Promise((resolve) => setTimeout(resolve, 400));
		await perf.nextFrame();
		for (let i = 0; i < 5; i++) {
			perf.viewport.render();
			await perf.nextFrame();
		}
		await perf.viewport.camera.zoomTo(undefined, {duration: 0});
		await perf.nextFrame();
		// the beauty rendering after the camera stop
		await new Promise((resolve) => setTimeout(resolve, 400));
		await perf.nextFrame();
		const canvas = counters.frames.filter((frame) => !frame.target);
		return {
			frames: canvas.length,
			blends: [...new Set(canvas.map((frame) => frame.blend))],
		};
	});
	const note = JSON.stringify(result);
	expect(result.frames, note).toBeGreaterThanOrEqual(6);
	expect(result.blends, note).toEqual([0]);
});

test("SS-10683 softShadows on: the interactive frames keep the blend 0.1", async ({
	page,
}) => {
	await prepare(page, {softShadows: true, beautyDuration: 1500});
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const counters: Counters = (window as any).__counters;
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
		counters.frames.length = 0;
		perf.viewport.render();
		await perf.nextFrame();
		const canvas = counters.frames.filter((frame) => !frame.target);
		return {first: canvas[0]?.blend ?? null};
	});
	expect(result.first, JSON.stringify(result)).toBe(0.1);
});

test("SS-10683 softShadows off: no program contains the PCSS kernel", async ({
	page,
}) => {
	await prepare(page, {softShadows: false});
	const result = await page.evaluate(async () => {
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
		const gl = perf.gl;
		const sources = (perf.renderer.info.programs ?? []).map(
			(program: any) => gl.getShaderSource(program.fragmentShader) ?? "",
		);
		return {
			lit: sources.filter((source: string) =>
				source.includes("float getShadow("),
			).length,
			kernel: sources.filter((source: string) =>
				source.includes("#define SDV_SOFT_SHADOWS"),
			).length,
			// the shader chunk that leaves the kernel out
			guarded: sources.filter((source: string) =>
				source.includes("#if defined( SDV_SOFT_SHADOWS )"),
			).length,
		};
	});
	const note = JSON.stringify(result);
	expect(result.lit, note).toBeGreaterThan(0);
	expect(result.guarded, note).toBe(result.lit);
	expect(result.kernel, note).toBe(0);
});

test("SS-10683 softShadows on: the lit programs contain the PCSS kernel", async ({
	page,
}) => {
	await prepare(page, {softShadows: true});
	const result = await page.evaluate(async () => {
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
		const gl = perf.gl;
		const sources = (perf.renderer.info.programs ?? []).map(
			(program: any) => gl.getShaderSource(program.fragmentShader) ?? "",
		);
		const lit = sources.filter((source: string) =>
			source.includes("float getShadow("),
		);
		return {
			lit: lit.length,
			kernel: lit.filter((source: string) =>
				source.includes("#define SDV_SOFT_SHADOWS"),
			).length,
		};
	});
	const note = JSON.stringify(result);
	expect(result.lit, note).toBeGreaterThan(0);
	expect(result.kernel, note).toBe(result.lit);
});

test("SS-10683 switching softShadows rebuilds the lit programs once, the camera and the fade none", async ({
	page,
}) => {
	await prepare(page, {softShadows: false, beautyDuration: 400});
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const counters: Counters = (window as any).__counters;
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
		await perf.nextFrame();
		const gl = perf.gl;
		// whether the program the first box is drawn with has the kernel
		const kernelInUse = (): number => {
			const node = SDV.sceneTree.root.children.find(
				(child: {name: string}) => child.name === "box0",
			);
			const mesh = node.data[0].convertedObject[perf.viewport.id];
			const material =
				mesh.userData.batchedMesh?.material ?? mesh.material;
			const program =
				perf.renderer.properties.get(material).currentProgram;
			return (gl.getShaderSource(program.fragmentShader) ?? "").includes(
				"#define SDV_SOFT_SHADOWS",
			)
				? 1
				: 0;
		};
		const settle = async () => {
			for (let i = 0; i < 3; i++) await perf.nextFrame();
		};
		const out: Record<string, number> = {};
		counters.links = 0;
		perf.viewport.softShadows = true;
		await settle();
		out.switchOn = counters.links;
		out.kernelOn = kernelInUse();
		// camera move and the fade
		counters.links = 0;
		await perf.viewport.camera.zoomTo(undefined, {duration: 0});
		await settle();
		await new Promise((resolve) => setTimeout(resolve, 800));
		await settle();
		out.cameraAndFade = counters.links;
		counters.links = 0;
		perf.viewport.softShadows = false;
		await settle();
		out.switchOff = counters.links;
		out.kernelOff = kernelInUse();
		return out;
	});
	const note = JSON.stringify(result);
	expect(result.switchOn, note).toBeGreaterThan(0);
	expect(result.kernelOn, note).toBe(1);
	expect(result.cameraAndFade, note).toBe(0);
	// going back finds the program of the first state again: no link
	expect(result.switchOff, note).toBe(0);
	expect(result.kernelOff, note).toBe(0);
});

test("SS-10683 the first frame links no shadow depth program", async ({
	page,
}) => {
	await prepare(page, {softShadows: false});
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const counters: Counters = (window as any).__counters;
		// three boxes of one material: a batch, plus one box of another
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
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.nextFrame();
		const canvas = counters.frames.filter((frame) => !frame.target);
		return {
			firstFrameLinks: canvas[0]?.links ?? -1,
			frames: canvas.length,
			depthPrograms: (perf.renderer.info.programs ?? []).filter(
				(program: any) =>
					(
						perf.gl.getShaderSource(program.fragmentShader) ?? ""
					).includes("#define DEPTH_PACKING"),
			).length,
		};
	});
	const note = JSON.stringify(result);
	expect(result.depthPrograms, note).toBeGreaterThan(0);
	expect(result.firstFrameLinks, note).toBe(0);
});

/** Draws into the shadow map per frame, for lines, points and a mesh. */
async function shadowDraws(
	page: Page,
	kind: "lines" | "points" | "explicit",
): Promise<{perFrame: number[]; mesh: number[]}> {
	return page.evaluate(async (kind) => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const gl = perf.gl;
		let inShadowMap = false;
		let draws = 0;
		for (const name of [
			"drawElements",
			"drawArrays",
			"drawElementsInstanced",
			"drawArraysInstanced",
		]) {
			const original = gl[name].bind(gl);
			gl[name] = (...args: unknown[]) => {
				if (inShadowMap) draws++;
				return original(...args);
			};
		}
		const shadowMap = perf.renderer.shadowMap;
		const renderShadowMap = shadowMap.render.bind(shadowMap);
		shadowMap.render = (...args: unknown[]) => {
			inShadowMap = true;
			try {
				return renderShadowMap(...args);
			} finally {
				inShadowMap = false;
			}
		};
		const geometry = (values: number[], mode: number) => {
			const positions = new Float32Array(values);
			return new SDV.GeometryData(
				new SDV.PrimitiveData({
					POSITION: new SDV.AttributeData(
						positions,
						3,
						12,
						0,
						positions.length / 3,
						false,
						positions.length,
					),
				}),
				mode,
			);
		};
		const count = kind === "lines" ? 100 : kind === "points" ? 10 : 1;
		const material =
			kind === "points"
				? new SDV.MaterialPointData({color: "#ffffff"})
				: new SDV.MaterialBasicLineData({color: "#ffffff"});
		for (let i = 0; i < count; i++) {
			const x = (i % 10) * 3;
			const y = Math.floor(i / 10) * 3;
			const data = geometry(
				[x - 0.5, y, 2, x + 0.5, y, 2],
				kind === "points"
					? SDV.PRIMITIVE_MODE.POINTS
					: SDV.PRIMITIVE_MODE.LINES,
			);
			data.material = material;
			if (kind === "explicit") {
				data.castShadow = true;
				data.updateVersion();
			}
			const node = new SDV.TreeNode(`g${i}`);
			node.addData(data);
			SDV.sceneTree.root.addChild(node);
		}
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.nextFrame();
		const perFrame: number[] = [];
		for (let i = 0; i < 3; i++) {
			draws = 0;
			// SS-10566: render() alone does not draw the shadow map again
			perf.renderer.shadowMap.needsUpdate = true;
			perf.viewport.render();
			await perf.nextFrame();
			perFrame.push(draws);
		}
		// the same frames with one mesh added
		perf.addBoxes(
			1,
			new SDV.MaterialStandardData({
				color: "#dddddd",
				side: SDV.MATERIAL_SIDE.FRONT,
			}),
		);
		perf.viewport.update();
		await perf.nextFrame();
		const mesh: number[] = [];
		for (let i = 0; i < 3; i++) {
			draws = 0;
			// SS-10566: render() alone does not draw the shadow map again
			perf.renderer.shadowMap.needsUpdate = true;
			perf.viewport.render();
			await perf.nextFrame();
			mesh.push(draws);
		}
		return {perFrame, mesh};
	}, kind);
}

test("SS-10683 lines do not draw into the shadow map by default", async ({
	page,
}) => {
	await prepare(page, {softShadows: false});
	const result = await shadowDraws(page, "lines");
	const note = JSON.stringify(result);
	expect(result.perFrame, note).toEqual([0, 0, 0]);
	// only the mesh draws: one box, one draw
	expect(result.mesh, note).toEqual([1, 1, 1]);
});

test("SS-10683 points do not draw into the shadow map by default", async ({
	page,
}) => {
	await prepare(page, {softShadows: false});
	const result = await shadowDraws(page, "points");
	const note = JSON.stringify(result);
	expect(result.perFrame, note).toEqual([0, 0, 0]);
	expect(result.mesh, note).toEqual([1, 1, 1]);
});

test("SS-10683 a line with castShadow true still draws into the shadow map", async ({
	page,
}) => {
	await prepare(page, {softShadows: false});
	const result = await shadowDraws(page, "explicit");
	const note = JSON.stringify(result);
	expect(result.perFrame, note).toEqual([1, 1, 1]);
	expect(result.mesh, note).toEqual([2, 2, 2]);
});
