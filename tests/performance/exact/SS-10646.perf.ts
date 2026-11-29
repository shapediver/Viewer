import {expect} from "@playwright/test";
import {open, skipOnSoftwareRenderer, test} from "./harness";

/**
 * SS-10646: the first frame after a load waits only for the shader programs
 * it draws. Objects that are not drawn (the hidden ground plane, grid and
 * their shadow helpers) are compiled when they are switched on, without a
 * blocking program link.
 *
 * Counted in the page:
 * - `waited`: programs that exist when the first canvas frame starts and
 *   did not exist before the scene update (the programs that frame waited
 *   for);
 * - `drawn`: distinct programs the first canvas frame uses (`useProgram`).
 */
test("SS-10646 the first frame waits only for programs it draws", async ({
	page,
}) => {
	await open(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});
		await new Promise((resolve) => setTimeout(resolve, 300));
		const programs = () =>
			new Set<WebGLProgram>(
				(perf.renderer.info.programs ?? []).map(
					(item: any) => item.program,
				),
			);
		const atCreation = programs();

		const gl = perf.gl;
		let capture = false;
		const drawn = new Set<WebGLProgram>();
		const useProgram = gl.useProgram.bind(gl);
		gl.useProgram = (program: WebGLProgram | null) => {
			if (capture && program) drawn.add(program);
			return useProgram(program);
		};
		let waited = -1;
		const render = perf.renderer.render.bind(perf.renderer);
		perf.renderer.render = (scene: any, camera: any) => {
			const first =
				waited < 0 && perf.renderer.getRenderTarget() === null;
			if (first) {
				waited = 0;
				for (const program of programs())
					if (!atCreation.has(program)) waited++;
				capture = true;
			}
			try {
				return render(scene, camera);
			} finally {
				if (first) capture = false;
			}
		};

		perf.addBoxes(3, new SDV.MaterialStandardData({color: "#66cc88"}));
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.nextFrame();
		return {
			atCreation: atCreation.size,
			waited,
			drawn: drawn.size,
			total: programs().size,
		};
	});
	const note = JSON.stringify(result);
	expect(result.waited, note).toBeGreaterThan(0);
	expect(result.waited, note).toBe(result.drawn);
	// Programs of the hidden helpers: only the two environment map ones
	expect(result.atCreation, note).toBeLessThanOrEqual(2);
});

test("SS-10646 switching on the ground plane and grid does not block", async ({
	page,
}) => {
	await skipOnSoftwareRenderer(
		page,
		"the test asserts a hardware renderer; SwiftShader compiles differently",
	);
	await open(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});
		perf.addBoxes(3, new SDV.MaterialStandardData({color: "#66cc88"}));
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.nextFrame();
		const gl = perf.gl;
		const COMPLETION_STATUS_KHR = 0x91b1;
		const query = gl.getProgramParameter.bind(gl);
		const before = new Set(
			(perf.renderer.info.programs ?? []).map(
				(item: any) => item.program,
			),
		);
		const created = new Set<WebGLProgram>();
		let blockingQueries = 0;
		gl.getProgramParameter = (program: WebGLProgram, pname: number) => {
			if (!before.has(program)) {
				created.add(program);
				if (
					pname !== COMPLETION_STATUS_KHR &&
					!query(program, COMPLETION_STATUS_KHR)
				)
					blockingQueries++;
			}
			return query(program, pname);
		};
		perf.viewport.groundPlaneVisibility = true;
		perf.viewport.gridVisibility = true;
		await perf.nextFrame();
		await perf.nextFrame();
		return {created: created.size, blockingQueries};
	});
	const note = JSON.stringify(result);
	expect(result.created, note).toBeGreaterThan(0);
	expect(result.blockingQueries, note).toBe(0);
});
