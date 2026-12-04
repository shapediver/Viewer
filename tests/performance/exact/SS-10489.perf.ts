import {expect, type Page} from "@playwright/test";
import {open, test} from "./harness";

/**
 * SS-10489: the renderer sorts its draws again (`renderOrder`, then
 * material, then depth), and the instances of an opaque GPU-instanced mesh
 * are drawn nearest first, sorted again after a 30 degree turn.
 */

/**
 * Records the order in which the canvas pass draws the meshes whose
 * material has one of the given opacities (in hundredths).
 */
async function drawOrder(page: Page, opacities: number[]): Promise<number[]> {
	return page.evaluate(async (opacities) => {
		const perf = (window as any).__perf;
		const order: number[] = [];
		const renderer = perf.renderer;
		const original = renderer.render;
		renderer.render = (scene: any, camera: any) => {
			scene.traverse((object: any) => {
				const opacity = Math.round(
					(object.material?.opacity ?? 1) * 100,
				);
				if (!object.isMesh || !opacities.includes(opacity)) return;
				object.onBeforeRender = () => {
					if (renderer.getRenderTarget() === null)
						order.push(opacity);
				};
			});
			order.length = 0;
			return original(scene, camera);
		};
		perf.viewport.update();
		perf.renders.length = 0;
		await perf.nextFrame();
		renderer.render = original;
		return order;
	}, opacities);
}

/** Two blended thin boxes, one behind the other along z, seen from -z. */
async function addPanes(
	page: Page,
	panes: {name: string; z: number; opacity: number; renderOrder: number}[],
): Promise<void> {
	await page.evaluate(async (panes) => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});
		for (const pane of panes) {
			const geometry = perf.boxGeometry(
				[-1, -1, pane.z],
				[1, 1, pane.z + 0.01],
			);
			// a material of its own (opacity): never one batch together
			geometry.material = new SDV.MaterialStandardData({
				color: "#88bbdd",
				opacity: pane.opacity / 100,
				alphaMode: SDV.MATERIAL_ALPHA.BLEND,
				side: SDV.MATERIAL_SIDE.FRONT,
			});
			geometry.renderOrder = pane.renderOrder;
			const node = new SDV.TreeNode(pane.name);
			node.addData(geometry);
			SDV.sceneTree.root.addChild(node);
		}
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		perf.viewport.show = true;
		// after the first frame, which fits the camera to the scene
		await perf.nextFrame();
		await perf.viewport.camera.set([0, 0, -10], [0, 0, 0], {duration: 0});
		perf.viewport.update();
		await perf.nextFrame();
	}, panes);
}

test("SS-10489 a larger renderOrder draws later, wherever it is in the tree", async ({
	page,
}) => {
	await open(page);
	// first in the tree and farther away: tree order and depth order both
	// draw it first, renderOrder 1 draws it last
	await addPanes(page, [
		{name: "far", z: 1, opacity: 50, renderOrder: 1},
		{name: "near", z: 0, opacity: 60, renderOrder: 0},
	]);
	expect(await drawOrder(page, [50, 60])).toEqual([60, 50]);
});

test("SS-10489 separate transparent objects draw far to near", async ({
	page,
}) => {
	await open(page);
	// near first in the tree
	await addPanes(page, [
		{name: "near", z: 0, opacity: 55, renderOrder: 0},
		{name: "far", z: 1, opacity: 65, renderOrder: 0},
	]);
	expect(await drawOrder(page, [55, 65])).toEqual([65, 55]);
});

/**
 * 8 x 8 instanced unit boxes (one instance group) on the xz plane, the rows
 * added far to near for a camera on -z: without the sort their slots are
 * in far-to-near order. Installs `__grid` with the scene helpers.
 */
async function openGrid(page: Page): Promise<void> {
	await open(page);
	await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});
		const primitive = perf.boxGeometry(
			[-0.4, -0.4, -0.4],
			[0.4, 0.4, 0.4],
		).primitive;
		const material = new SDV.MaterialStandardData({
			color: "#66cc88",
			side: SDV.MATERIAL_SIDE.FRONT,
		});
		for (let row = 7; row >= 0; row--)
			for (let column = 0; column < 8; column++) {
				const geometry = new SDV.GeometryData(
					primitive,
					SDV.PRIMITIVE_MODE.TRIANGLES,
				);
				geometry.material = material;
				geometry.instantiable = true;
				geometry.instanceHash = "SS-10489-box";
				const name = `box${row}_${column}`;
				const node = new SDV.TreeNode(name);
				node.addData(geometry);
				node.addTransformation({
					id: name,
					matrix: [
						1,
						0,
						0,
						0,
						0,
						1,
						0,
						0,
						0,
						0,
						1,
						0,
						(column - 3.5) * 1.2,
						0,
						row * 1.2,
						1,
					],
				});
				SDV.sceneTree.root.addChild(node);
			}
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		perf.viewport.show = true;
		/** Camera at `position`, looking at the grid centre, and one frame. */
		const look = async (position: number[]) => {
			await perf.viewport.camera.set(position, [0, 0, 4.2], {
				duration: 0,
			});
			perf.viewport.update();
			await perf.nextFrame();
		};
		/**
		 * As `look`, but only a new frame, no scene update: as an orbit
		 * with the mouse, which changes nothing the picking caches watch.
		 */
		const turn = async (position: number[]) => {
			await perf.viewport.camera.set(position, [0, 0, 4.2], {
				duration: 0,
			});
			perf.viewport.render();
			await perf.nextFrame();
		};
		// after the first frame, which fits the camera to the scene; along
		// the columns, a little to the side: each column hides 7 boxes
		await perf.nextFrame();
		await look([0, 1, -12]);

		/**
		 * Stencil fragment count of the next canvas frame: the canvas draws
		 * go to an own depth-stencil framebuffer whose stencil counts the
		 * fragments that pass the depth test (the ones the GPU shades with
		 * an early depth test). Then fullscreen passes sum the counts.
		 */
		const P = WebGL2RenderingContext.prototype as any;
		const state: any = {on: false, gl: null, fbo: null, appFb: null};
		const bind = P.bindFramebuffer;
		const clear = P.clear;
		const ensureFbo = (gl: WebGL2RenderingContext) => {
			if (state.fbo && state.gl === gl) return state.fbo;
			state.gl = gl;
			const fbo = gl.createFramebuffer();
			bind.call(gl, gl.FRAMEBUFFER, fbo);
			const color = gl.createRenderbuffer();
			gl.bindRenderbuffer(gl.RENDERBUFFER, color);
			gl.renderbufferStorage(
				gl.RENDERBUFFER,
				gl.RGBA8,
				gl.drawingBufferWidth,
				gl.drawingBufferHeight,
			);
			gl.framebufferRenderbuffer(
				gl.FRAMEBUFFER,
				gl.COLOR_ATTACHMENT0,
				gl.RENDERBUFFER,
				color,
			);
			const depth = gl.createRenderbuffer();
			gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
			gl.renderbufferStorage(
				gl.RENDERBUFFER,
				gl.DEPTH24_STENCIL8,
				gl.drawingBufferWidth,
				gl.drawingBufferHeight,
			);
			gl.framebufferRenderbuffer(
				gl.FRAMEBUFFER,
				gl.DEPTH_STENCIL_ATTACHMENT,
				gl.RENDERBUFFER,
				depth,
			);
			state.fbo = fbo;
			return fbo;
		};
		P.bindFramebuffer = function (target: number, fb: any) {
			if (target === this.FRAMEBUFFER || target === this.DRAW_FRAMEBUFFER)
				state.appFb = fb;
			if (state.on && fb === null)
				return bind.call(this, target, ensureFbo(this));
			return bind.call(this, target, fb);
		};
		P.clear = function (mask: number) {
			if (state.on && state.appFb === null) {
				bind.call(this, this.FRAMEBUFFER, ensureFbo(this));
				this.clearStencil(0);
				this.stencilMask(0xff);
				mask |= this.STENCIL_BUFFER_BIT;
			}
			return clear.call(this, mask);
		};
		for (const name of [
			"drawElements",
			"drawArrays",
			"drawElementsInstanced",
			"drawArraysInstanced",
			"drawRangeElements",
		]) {
			const draw = P[name];
			P[name] = function (...args: any[]) {
				if (state.on && state.appFb === null) {
					bind.call(this, this.FRAMEBUFFER, ensureFbo(this));
					this.enable(this.STENCIL_TEST);
					this.stencilFunc(this.ALWAYS, 0, 0xff);
					this.stencilMask(0xff);
					this.stencilOp(this.KEEP, this.KEEP, this.INCR);
				}
				return draw.apply(this, args);
			};
		}
		const resolve = () => {
			const gl: WebGL2RenderingContext = state.gl;
			const vs = gl.createShader(gl.VERTEX_SHADER)!;
			gl.shaderSource(
				vs,
				"#version 300 es\nvoid main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.0-1.0,0.0,1.0);}",
			);
			gl.compileShader(vs);
			const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
			gl.shaderSource(
				fs,
				"#version 300 es\nprecision highp float;out vec4 c;void main(){c=vec4(1.0/255.0,0.0,0.0,1.0);}",
			);
			gl.compileShader(fs);
			const program = gl.createProgram()!;
			gl.attachShader(program, vs);
			gl.attachShader(program, fs);
			gl.linkProgram(program);
			const w = gl.drawingBufferWidth;
			const h = gl.drawingBufferHeight;
			bind.call(gl, gl.FRAMEBUFFER, state.fbo);
			gl.viewport(0, 0, w, h);
			gl.disable(gl.SCISSOR_TEST);
			gl.colorMask(true, true, true, true);
			gl.clearColor(0, 0, 0, 0);
			clear.call(gl, gl.COLOR_BUFFER_BIT);
			gl.useProgram(program);
			gl.bindVertexArray(null);
			gl.disable(gl.DEPTH_TEST);
			gl.disable(gl.CULL_FACE);
			gl.enable(gl.BLEND);
			gl.blendEquation(gl.FUNC_ADD);
			gl.blendFunc(gl.ONE, gl.ONE);
			gl.enable(gl.STENCIL_TEST);
			gl.stencilMask(0);
			gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
			// the k-th pass adds 1 where the count is at least k (8 boxes
			// deep at most, 16 is enough)
			for (let k = 1; k <= 16; k++) {
				gl.stencilFunc(gl.LEQUAL, k, 0xff);
				gl.drawArrays(gl.TRIANGLES, 0, 3);
			}
			const pixels = new Uint8Array(w * h * 4);
			gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
			let fragments = 0;
			let covered = 0;
			for (let i = 0; i < pixels.length; i += 4) {
				fragments += pixels[i];
				if (pixels[i]) covered++;
			}
			gl.deleteProgram(program);
			gl.deleteShader(vs);
			gl.deleteShader(fs);
			bind.call(gl, gl.FRAMEBUFFER, null);
			state.appFb = null;
			return {fragments, covered};
		};

		(window as any).__grid = {
			/** Fragments and draw calls of the next canvas frame. */
			async count() {
				state.on = true;
				perf.viewport.update();
				perf.renders.length = 0;
				await perf.nextFrame();
				state.on = false;
				const pass = perf.renders.find(
					(item: any) => item.target === null && item.triangles > 0,
				);
				// the three.js state no longer matches the GL state
				perf.renderer.state.reset();
				return {...resolve(), calls: pass?.calls ?? null};
			},
			look,
			turn,
			sorts: () => perf.viewport.gpuInstancing.stats.depthOrderSorts,
			/** Names of the boxes a ray along +z through column 2 hits. */
			pick: () =>
				perf.viewport
					.raytraceScene([-1.8, 0, -20], [0, 0, 1])
					.map((hit: any) => hit.node.name),
		};
	});
}

test("SS-10489 instances of an opaque instanced mesh are shaded nearest first", async ({
	page,
}) => {
	await openGrid(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const grid = (window as any).__grid;
		const stats = perf.viewport.gpuInstancing.stats;
		const on = await grid.count();
		perf.viewport.instanceDepthOrder = false;
		// the slots back in tree order (far to near): a new scene
		perf.viewport.gpuInstancing.enabled = false;
		await perf.nextFrame();
		perf.viewport.gpuInstancing.enabled = true;
		await perf.nextFrame();
		const off = await grid.count();
		return {
			on,
			off,
			instances: stats.instanceCount,
			drawCalls: stats.drawCallCount,
		};
	});
	const text = JSON.stringify(result);
	expect(result.instances, text).toBe(64);
	expect(result.drawCalls, text).toBe(1);
	// nearest first: each covered pixel is shaded about once
	expect(result.on.fragments, text).toBeLessThanOrEqual(
		result.on.covered * 1.1,
	);
	// far to near: hidden boxes are shaded before the near ones cover them
	expect(result.off.fragments, text).toBeGreaterThan(result.on.fragments * 2);
	// same picture (a few pixels of the rebuilt grid's frame differ; the
	// cause is not the order: the first fragment of a pixel always passes),
	// same draws
	expect(result.on.calls, text).not.toBeNull();
	expect(
		Math.abs(result.off.covered - result.on.covered),
		text,
	).toBeLessThanOrEqual(result.on.covered * 0.01);
	expect(result.off.calls, text).toBe(result.on.calls);
});

test("SS-10489 an orbit sorts the instances again only every 30 degrees", async ({
	page,
}) => {
	await openGrid(page);
	const orbit = async (enabled: boolean) =>
		page.evaluate(async (enabled) => {
			const perf = (window as any).__perf;
			const grid = (window as any).__grid;
			perf.viewport.instanceDepthOrder = enabled;
			await perf.nextFrame();
			const before = grid.sorts();
			// around the vertical (z) axis through the grid centre
			for (let i = 0; i < 90; i++) {
				const a = (i * 4 * Math.PI) / 180;
				await grid.look([Math.sin(a) * 15, -Math.cos(a) * 15, 6]);
			}
			return grid.sorts() - before;
		}, enabled);
	const sortsOn = await orbit(true);
	// 360 degrees in steps of 4: a sort after each turn of more than 30
	expect(sortsOn).toBeGreaterThanOrEqual(6);
	expect(sortsOn).toBeLessThanOrEqual(15);
	expect(await orbit(false)).toBe(0);
});

test("SS-10489 picking and hiding find the same instance after a sort", async ({
	page,
}) => {
	await openGrid(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		const grid = (window as any).__grid;
		const sortsBefore = grid.sorts();
		const before = grid.pick();
		// from the other side: nearest first is now the other way round
		await grid.turn([0, 1, 20]);
		const sorted = grid.sorts() - sortsBefore;
		const after = grid.pick();
		const node = SDV.sceneTree.root.children.find(
			(child: {name: string}) => child.name === after[0],
		);
		node.visible = false;
		node.updateVersion();
		perf.viewport.update();
		await perf.nextFrame();
		return {before, after, sorted, hidden: grid.pick()};
	});
	const text = JSON.stringify(result);
	expect(result.sorted, text).toBeGreaterThan(0);
	expect(result.before, text).toEqual([
		"box0_2",
		"box1_2",
		"box2_2",
		"box3_2",
		"box4_2",
		"box5_2",
		"box6_2",
		"box7_2",
	]);
	expect(result.after, text).toEqual(result.before);
	expect(result.hidden, text).toEqual(result.before.slice(1));
});

type Caster = {name: string; low: boolean};

/**
 * Opens a scene with a contact shadow and the given casters: a 2x2 box on
 * the ground (`low`) or the same box 1.5 higher, plus a fixed anchor box
 * off to the side, so the scene bounds (and with them the shadow camera)
 * are the same in every scene. Returns the shadow value (alpha, 0-255)
 * and the largest colour channel under the casters, read from the
 * contact-shadow target right after the casters were drawn into it
 * (before the blur).
 */
async function contactShadowValue(
	page: Page,
	casters: Caster[],
	options: {instanced: boolean; eye: number[]},
): Promise<{
	alpha: number;
	colour: number;
	instanced: number;
	batched: number;
}> {
	await open(page);
	return page.evaluate(
		async ({casters, options}) => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			await perf.create({shadows: false, contactShadow: true});
			// light enough that no caster saturates: a blend that darkens
			// overlaps (additive, alpha over) would show
			perf.viewport.contactShadowDarkness = 0.5;
			// a white canvas background: the shadow must still be black
			perf.viewport.clearColor = "#ffffff";
			const material = new SDV.MaterialStandardData({
				color: "#cccccc",
				side: SDV.MATERIAL_SIDE.FRONT,
			});
			const anchor = perf.boxGeometry([5, 5, 0], [5.5, 5.5, 2]);
			anchor.material = material;
			const anchorNode = new SDV.TreeNode("anchor");
			anchorNode.addData(anchor);
			SDV.sceneTree.root.addChild(anchorNode);
			const primitive = perf.boxGeometry(
				[-1, -1, 0],
				[1, 1, 0.5],
			).primitive;
			for (const caster of casters) {
				const lift = caster.low ? 0 : 1.5;
				const node = new SDV.TreeNode(caster.name);
				if (options.instanced) {
					const geometry = new SDV.GeometryData(
						primitive,
						SDV.PRIMITIVE_MODE.TRIANGLES,
					);
					geometry.material = material;
					geometry.instantiable = true;
					geometry.instanceHash = "SS-10489-caster";
					node.addData(geometry);
					node.addTransformation({
						id: caster.name,
						matrix: [
							1,
							0,
							0,
							0,
							0,
							1,
							0,
							0,
							0,
							0,
							1,
							0,
							0,
							0,
							lift,
							1,
						],
					});
				} else {
					const geometry = perf.boxGeometry(
						[-1, -1, lift],
						[1, 1, lift + 0.5],
					);
					geometry.material = material;
					node.addData(geometry);
				}
				SDV.sceneTree.root.addChild(node);
			}
			SDV.sceneTree.root.updateVersion();
			perf.viewport.update();
			perf.viewport.show = true;
			await perf.nextFrame();
			await perf.viewport.camera.set(options.eye, [0, 0, 1], {
				duration: 0,
			});

			const renderer = perf.renderer;
			const scene = perf.viewport.threeJsCoreObjects.scene;
			const original = renderer.render;
			let value = {alpha: -1, colour: -1};
			renderer.render = (target: any, camera: any) => {
				const result = original.call(renderer, target, camera);
				const renderTarget = renderer.getRenderTarget();
				if (
					target !== scene ||
					!camera.isOrthographicCamera ||
					!renderTarget
				)
					return result;
				// the caster centre (0, 0, 0.25) in the target's pixels
				const view = camera.matrixWorldInverse.elements;
				const projection = camera.projectionMatrix.elements;
				const point = [0, 0, 0.25];
				const eye = [0, 1, 2].map(
					(row) =>
						view[row] * point[0] +
						view[4 + row] * point[1] +
						view[8 + row] * point[2] +
						view[12 + row],
				);
				const ndc = [0, 1].map(
					(row) =>
						projection[row] * eye[0] +
						projection[4 + row] * eye[1] +
						projection[8 + row] * eye[2] +
						projection[12 + row],
				);
				const x = Math.round((ndc[0] * 0.5 + 0.5) * renderTarget.width);
				const y = Math.round(
					(ndc[1] * 0.5 + 0.5) * renderTarget.height,
				);
				const pixel = new Uint8Array(4);
				renderer.readRenderTargetPixels(
					renderTarget,
					x,
					y,
					1,
					1,
					pixel,
				);
				value = {
					alpha: pixel[3],
					colour: Math.max(pixel[0], pixel[1], pixel[2]),
				};
				return result;
			};
			// two frames: the instances are sorted for this camera in the
			// first, and the contact shadow is drawn again in each
			for (let i = 0; i < 2; i++) {
				perf.viewport.update();
				await perf.nextFrame();
			}
			renderer.render = original;
			// the two copies are one instanced mesh; separate boxes are one
			// static batch, which keeps tree order
			let instanced = 0;
			let batched = 0;
			scene.traverse((object: any) => {
				if (object.isInstancedMesh && object.count === 2) instanced++;
				if (object.isBatchedMesh) batched++;
			});
			return {...value, instanced, batched};
		},
		{casters, options},
	);
}

test("SS-10489 the contact shadow keeps the darkest caster, whatever the draw order", async ({
	page,
}) => {
	const above = [0, -8, 6];
	const below = [0, -8, -6];
	const low = {name: "low", low: true};
	const high = {name: "high", low: false};
	const separate = {instanced: false, eye: above};
	// the shadow is black: the colour under a caster must be 0
	const colours: number[] = [];
	// [instanced meshes with 2 copies, static batches] per scene
	const meshes: number[][] = [];
	const shadow = async (
		casters: Caster[],
		options: {instanced: boolean; eye: number[]},
	) => {
		const value = await contactShadowValue(page, casters, options);
		colours.push(value.colour);
		if (casters.length === 2)
			meshes.push([value.instanced, value.batched > 0 ? 1 : 0]);
		return value.alpha;
	};
	const lowOnly = await shadow([low], separate);
	const highOnly = await shadow([high], separate);
	const values = {
		lowOnly,
		highOnly,
		lowFirst: await shadow([low, high], separate),
		highFirst: await shadow([high, low], separate),
		// copies of one instanced mesh, drawn nearest to the main camera
		// first: from below, the low copy is drawn first
		instancedAbove: await shadow([low, high], {
			instanced: true,
			eye: above,
		}),
		instancedBelow: await shadow([low, high], {
			instanced: true,
			eye: below,
		}),
	};
	const text = JSON.stringify({values, colours, meshes});
	expect(colours, text).toEqual([0, 0, 0, 0, 0, 0]);
	// separate boxes: one static batch (tree order); copies: one instanced
	// mesh (the anchor box may be batched alone or not)
	expect(
		meshes.map((counts) => counts[0]),
		text,
	).toEqual([0, 0, 1, 1]);
	expect(
		meshes.slice(0, 2).map((counts) => counts[1]),
		text,
	).toEqual([1, 1]);
	// the high box casts a lighter shadow than the low one
	expect(values.highOnly, text).toBeGreaterThan(0);
	expect(values.highOnly, text).toBeLessThan(values.lowOnly);
	expect(values.lowFirst, text).toBe(lowOnly);
	expect(values.highFirst, text).toBe(lowOnly);
	expect(values.instancedAbove, text).toBe(lowOnly);
	expect(values.instancedBelow, text).toBe(lowOnly);
});
