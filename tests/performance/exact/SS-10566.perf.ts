import {expect, type Page} from "@playwright/test";
import {open, skipOnSoftwareRenderer, test} from "./harness";

/**
 * SS-10566: the shadow map is drawn again only when a change can move a
 * shadow (geometry, transformation, visibility, tree structure, a light, the
 * shadow and renderer settings, a material swap that changes the shape of a
 * shadow, `viewport.update()`), once per change. Camera moves, the fade and
 * settings like exposure or the clear color draw nothing. Animations and
 * `continuousShadowMapUpdate` still draw it in every frame.
 *
 * Counted: calls of `renderer.shadowMap.render` that draw the maps (enabled,
 * `autoUpdate` or `needsUpdate`, a light), as in `fixtures/counters`.
 * The shadow map is off on SwiftShader.
 */

interface Count {
	renders: number;
	frames: number;
	/** Shadow map renders before the first canvas frame after the reset. */
	first: number;
	/** Shadow map renders while the scene's meshes had depth materials. */
	depthPass: number;
}

/**
 * Opens the page with a static scene of 4 boxes and one directional light
 * that casts a shadow, installs a fake clock and waits until the scene has
 * settled. With `ground`, a flat box under the others receives their
 * shadows and the camera looks at it from above. `contactShadow` turns
 * the contact shadow on.
 */
async function prepare(
	page: Page,
	softShadows: boolean,
	ground = false,
	contactShadow = false,
) {
	await skipOnSoftwareRenderer(page, "the shadow map is off on SwiftShader");
	await page.clock.install({time: new Date("2026-01-01T00:00:00Z")});
	await open(page);
	await page.evaluate(
		async ({softShadows, ground, contactShadow}) => {
			const perf = (window as any).__perf;
			const SDV = (window as any).SDV;
			await perf.create({
				shadows: true,
				softShadows,
				beautyDelay: 50,
				beautyDuration: 1500,
				contactShadow,
			});
			const material = new SDV.MaterialStandardData({
				color: "#8899aa",
				side: SDV.MATERIAL_SIDE.FRONT,
			});
			perf.addBoxes(4, material);
			if (ground) {
				const geometry = perf.boxGeometry([-4, -4, -0.3], [4, 4, -0.2]);
				geometry.material = material;
				const node = new SDV.TreeNode("ground");
				node.addData(geometry);
				SDV.sceneTree.root.addChild(node);
				SDV.sceneTree.root.updateVersion();
				perf.viewport.camera.position = [3, -5, 9];
				perf.viewport.camera.target = [0, 0, 0.5];
			}
			const lightScene =
				perf.viewport.lightScene ?? perf.viewport.createLightScene();
			if (ground) {
				// only the shadow light and a dim ambient light: the
				// shadows stand out
				for (const id of Object.keys(lightScene.lights))
					lightScene.removeLight(id);
				lightScene.addAmbientLight({intensity: 0.2});
			}
			// `direction` points to the light: with the ground, it shines
			// from above, so the boxes cast their shadows onto the ground
			(window as any).__light = lightScene.addDirectionalLight({
				castShadow: true,
				direction: ground ? [-1, -1, 2] : [-1, -1, -2],
				intensity: ground ? 2 : 1,
			});
			perf.viewport.update();
			perf.viewport.show = true;

			let renders = 0;
			let frames = 0;
			let first = -1;
			let depthPass = 0;
			let scene: any;
			let capture = false;
			let pixels: Uint8Array | undefined;
			const renderer = perf.renderer;
			const shadowMap = renderer.shadowMap;
			const renderShadowMap = shadowMap.render.bind(shadowMap);
			shadowMap.render = (lights: any[], ...rest: unknown[]) => {
				if (
					shadowMap.enabled &&
					(shadowMap.autoUpdate || shadowMap.needsUpdate) &&
					lights.length > 0
				) {
					renders++;
					// a pass that swapped the materials (the contact shadow)
					let swapped = false;
					scene?.traverseVisible((object: any) => {
						if (
							object.isMesh &&
							object.material?.isMeshDepthMaterial
						)
							swapped = true;
					});
					if (swapped) depthPass++;
				}
				return renderShadowMap(lights, ...rest);
			};
			const render = renderer.render.bind(renderer);
			renderer.render = (drawn: any, camera: any) => {
				scene = drawn;
				const result = render(drawn, camera);
				if (!renderer.getRenderTarget()) {
					frames++;
					if (first < 0) first = renders;
					if (capture) {
						// the drawing buffer is valid until the turn ends
						const gl = perf.gl;
						const width = gl.drawingBufferWidth;
						const height = gl.drawingBufferHeight;
						pixels = new Uint8Array(width * height * 4);
						gl.readPixels(
							0,
							0,
							width,
							height,
							gl.RGBA,
							gl.UNSIGNED_BYTE,
							pixels,
						);
					}
				}
				return result;
			};
			(window as any).__count = {
				read: () => ({
					renders,
					frames,
					first: Math.max(first, 0),
					depthPass,
				}),
				reset: () => {
					renders = 0;
					frames = 0;
					first = -1;
					depthPass = 0;
				},
				capture: (value: boolean) => {
					capture = value;
				},
				// the canvas pixels of the last frame drawn while capturing
				take: () => {
					const taken = pixels;
					pixels = undefined;
					return taken;
				},
			};
		},
		{softShadows, ground, contactShadow},
	);
	await page.clock.pauseAt(new Date("2026-01-01T01:00:00Z"));
	// the first frame waits for the parallel shader compile
	for (let i = 0; i < 300; i++) {
		await page.clock.runFor(100);
		const drawn = await page.evaluate(
			() => (window as any).__count.read().frames > 0,
		);
		if (drawn) break;
		await page.waitForTimeout(50);
	}
	await page.clock.runFor(3000);
	await page.evaluate(() => (window as any).__count.reset());
}

/** The counts since the last read, and resets them. */
async function read(page: Page): Promise<Count> {
	return page.evaluate(() => {
		const count = (window as any).__count;
		const result = count.read();
		count.reset();
		return result;
	});
}

/** Runs `action` in the page, lets 3 s pass and reads the counts. */
async function after(page: Page, action: () => void): Promise<Count> {
	await page.evaluate(action);
	await page.clock.runFor(3000);
	return read(page);
}

for (const softShadows of [false, true]) {
	test(`SS-10566 the shadow map is drawn once per change that can move a shadow, softShadows ${softShadows}`, async ({
		page,
	}) => {
		await prepare(page, softShadows);
		const counts: Record<string, Count> = {};

		await page.clock.runFor(3000);
		counts.still = await read(page);

		// orbit: 10 camera frames, then the fade
		await page.mouse.move(600, 360);
		await page.mouse.down();
		for (let step = 1; step <= 10; step++) {
			await page.mouse.move(600 + step * 20, 360 + step * 10);
			await page.clock.runFor(32);
		}
		counts.orbit = await read(page);
		await page.mouse.up();
		await page.clock.runFor(3000);
		counts.release = await read(page);

		// settings that cannot move a shadow
		counts.exposure = await after(page, () => {
			(window as any).__perf.viewport.toneMappingExposure = 1.3;
		});
		counts.clearColor = await after(page, () => {
			(window as any).__perf.viewport.clearColor = "#202020";
		});
		counts.environmentMapIntensity = await after(page, () => {
			(window as any).__perf.viewport.environmentMapIntensity = 0.5;
		});
		counts.postProcessing = await after(page, () => {
			const SDV = (window as any).SDV;
			(window as any).__perf.viewport.postProcessing.addEffect({
				type: SDV.POST_PROCESSING_EFFECT_TYPE.VIGNETTE,
			});
		});
		await page.setViewportSize({width: 1000, height: 600});
		await page.clock.runFor(3000);
		counts.resize = await read(page);

		// a color swap keeps the shadow; a side swap changes it
		counts.colorSwap = await after(page, () => {
			const SDV = (window as any).SDV;
			const perf = (window as any).__perf;
			const node = SDV.sceneTree.root.children.find(
				(c: any) => c.name === "box1",
			);
			const data = node.data[0];
			data.material = new SDV.MaterialStandardData({
				color: "#ff0000",
				side: SDV.MATERIAL_SIDE.FRONT,
			});
			perf.viewport.updateGeometryData(data, node);
			perf.viewport.render();
		});
		counts.sideSwap = await after(page, () => {
			const SDV = (window as any).SDV;
			const perf = (window as any).__perf;
			const node = SDV.sceneTree.root.children.find(
				(c: any) => c.name === "box1",
			);
			const data = node.data[0];
			data.material = new SDV.MaterialStandardData({
				color: "#ff0000",
				side: SDV.MATERIAL_SIDE.DOUBLE,
			});
			perf.viewport.updateGeometryData(data, node);
			perf.viewport.render();
		});

		// edits through every update path
		counts.moveUpdateVersion = await after(page, () => {
			const SDV = (window as any).SDV;
			const node = SDV.sceneTree.root.children.find(
				(c: any) => c.name === "box3",
			);
			node.addTransformation({
				id: "move",
				matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 0, 0, 1],
			});
			node.updateVersion();
			(window as any).__perf.viewport.update();
		});
		counts.hideUpdateNode = await after(page, () => {
			const SDV = (window as any).SDV;
			const perf = (window as any).__perf;
			const node = SDV.sceneTree.root.children.find(
				(c: any) => c.name === "box2",
			);
			node.visible = false;
			perf.viewport.updateNode(node);
			perf.viewport.render();
		});
		counts.moveUpdateNodeTransformation = await after(page, () => {
			const SDV = (window as any).SDV;
			const perf = (window as any).__perf;
			const node = SDV.sceneTree.root.children.find(
				(c: any) => c.name === "box0",
			);
			node.addTransformation({
				id: "move2",
				matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.7, 0, 1],
			});
			perf.viewport.updateNodeTransformation(node);
			perf.viewport.render();
		});
		counts.light = await after(page, () => {
			(window as any).__light.intensity = 0.7;
			(window as any).__perf.viewport.update();
		});
		counts.plainUpdate = await after(page, () => {
			(window as any).__perf.viewport.update();
		});
		counts.rootVersionOnly = await after(page, () => {
			(window as any).SDV.sceneTree.root.updateVersion();
		});
		counts.shadowsOff = await after(page, () => {
			(window as any).__perf.viewport.shadows = false;
		});
		counts.shadowsOn = await after(page, () => {
			(window as any).__perf.viewport.shadows = true;
		});

		const note = JSON.stringify(counts);
		const renders = Object.fromEntries(
			Object.entries(counts).map(([row, count]) => [row, count.renders]),
		);
		expect(renders, note).toEqual({
			still: 0,
			orbit: 0,
			release: 0,
			exposure: 0,
			clearColor: 0,
			environmentMapIntensity: 0,
			postProcessing: 0,
			resize: 0,
			colorSwap: 0,
			sideSwap: 1,
			moveUpdateVersion: 1,
			hideUpdateNode: 1,
			moveUpdateNodeTransformation: 1,
			light: 1,
			plainUpdate: 1,
			rootVersionOnly: 0,
			shadowsOff: 0,
			shadowsOn: 1,
		});
		// the actions that draw nothing still drew frames
		// the rows that draw nothing still drew frames: a redraw they
		// wrongly requested could not wait for a later row
		for (const [row, count] of Object.entries(renders))
			if (row !== "still" && row !== "shadowsOff" && count === 0)
				expect(counts[row].frames, `${row}: ${note}`).toBeGreaterThan(
					0,
				);
		// the rows that draw the map draw it before their first frame
		for (const [row, count] of Object.entries(renders))
			if (count === 1)
				expect(counts[row].first, `${row}: ${note}`).toBe(1);
	});
}

test("SS-10566 with the contact shadow, the shadow map is drawn once per change, with the scene's materials", async ({
	page,
}) => {
	await prepare(page, true, false, true);
	const counts: Record<string, Count> = {};
	await page.mouse.move(600, 360);
	await page.mouse.down();
	for (let step = 1; step <= 10; step++) {
		await page.mouse.move(600 + step * 20, 360 + step * 10);
		await page.clock.runFor(32);
	}
	await page.mouse.up();
	await page.clock.runFor(3000);
	counts.orbit = await read(page);
	counts.hideUpdateNode = await after(page, () => {
		const SDV = (window as any).SDV;
		const perf = (window as any).__perf;
		const node = SDV.sceneTree.root.children.find(
			(c: any) => c.name === "box2",
		);
		node.visible = false;
		perf.viewport.updateNode(node);
		perf.viewport.render();
	});
	counts.plainUpdate = await after(page, () => {
		(window as any).__perf.viewport.update();
	});
	const note = JSON.stringify(counts);
	expect(counts.orbit.renders, note).toBe(0);
	for (const row of ["hideUpdateNode", "plainUpdate"]) {
		expect(counts[row].renders, `${row}: ${note}`).toBe(1);
		expect(counts[row].depthPass, `${row}: ${note}`).toBe(0);
	}
});

test("SS-10566 animations and continuousShadowMapUpdate draw the shadow map in every frame", async ({
	page,
}) => {
	await prepare(page, false);

	// continuousShadowMapUpdate: every frame of an orbit
	await page.evaluate(() => {
		const SDV = (window as any).SDV;
		(window as any).__flag = (window as any).__perf.viewport.addFlag(
			SDV.FLAG_TYPE.CONTINUOUS_SHADOW_MAP_UPDATE,
		);
	});
	await page.clock.runFor(3000);
	await read(page);
	await page.mouse.move(600, 360);
	await page.mouse.down();
	for (let step = 1; step <= 10; step++) {
		await page.mouse.move(600 + step * 20, 360 + step * 10);
		await page.clock.runFor(32);
	}
	const continuous = await read(page);
	await page.mouse.up();
	await page.evaluate(() => {
		(window as any).__perf.viewport.removeFlag((window as any).__flag);
	});
	await page.clock.runFor(3000);

	// a running animation: every frame
	await page.evaluate(() => {
		const SDV = (window as any).SDV;
		const node = SDV.sceneTree.root.children.find(
			(child: any) => child.name === "box3",
		);
		const data = new SDV.AnimationData(
			"move",
			[
				{
					times: [0, 100],
					node,
					values: [0, 0, 0, 10, 0, 0],
					path: "translation",
					interpolation: "linear",
				},
			],
			0,
			100,
		);
		node.data.push(data);
		data.startAnimation();
		(window as any).__perf.viewport.update();
	});
	await page.clock.runFor(500);
	await read(page);
	for (let i = 0; i < 10; i++) await page.clock.runFor(17);
	const animation = await read(page);

	const note = JSON.stringify({continuous, animation});
	expect(continuous.frames, note).toBeGreaterThanOrEqual(5);
	expect(continuous.renders, note).toBe(continuous.frames);
	expect(animation.frames, note).toBeGreaterThanOrEqual(5);
	expect(animation.renders, note).toBe(animation.frames);
});

test("SS-10566 a node hidden with updateNode leaves no stale shadow", async ({
	page,
}) => {
	await prepare(page, false, true);
	/** Draws the scene again, lets the fade end and keeps the last frame. */
	const shot = async (name: string, action: () => void) => {
		await page.evaluate(action);
		await page.clock.runFor(3000);
		await page.evaluate((name) => {
			const count = (window as any).__count;
			const shots = ((window as any).__shots ??= {});
			shots[name] = count.take();
		}, name);
	};
	// the settled frame with the shadows of the boxes on the ground
	await shot("shown", () => {
		(window as any).__count.capture(true);
		(window as any).__perf.viewport.render();
	});
	// hide box1: the frame on screen after the fade ...
	await shot("hidden", () => {
		const SDV = (window as any).SDV;
		const perf = (window as any).__perf;
		const node = SDV.sceneTree.root.children.find(
			(c: any) => c.name === "box1",
		);
		node.visible = false;
		perf.viewport.updateNode(node);
		perf.viewport.render();
	});
	// ... equals the frame drawn with a shadow map drawn anew
	await shot("fresh", () => {
		const perf = (window as any).__perf;
		perf.renderer.shadowMap.needsUpdate = true;
		perf.viewport.render();
	});

	const result = await page.evaluate(() => {
		const shots = (window as any).__shots;
		const differing = (a?: Uint8Array, b?: Uint8Array) => {
			if (!a || !b || a.length !== b.length) return -1;
			let count = 0;
			for (let i = 0; i < a.length; i += 4)
				if (
					Math.abs(a[i] - b[i]) > 2 ||
					Math.abs(a[i + 1] - b[i + 1]) > 2 ||
					Math.abs(a[i + 2] - b[i + 2]) > 2
				)
					count++;
			return count;
		};
		return {
			pixels: shots.shown ? shots.shown.length / 4 : 0,
			changed: differing(shots.shown, shots.hidden),
			stale: differing(shots.hidden, shots.fresh),
		};
	});
	const note = JSON.stringify(result);
	expect(result.pixels, note).toBeGreaterThan(0);
	expect(result.changed, note).toBeGreaterThan(0);
	expect(result.stale, note).toBe(0);
});
