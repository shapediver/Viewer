import {type Browser, expect, type Page, test} from "@playwright/test";
import {installLegacyEngineValues} from "../legacyEngineValues";

import {
	ASSET_HOST,
	collectErrors,
	createGemOnMetalGlb,
	createStudioHdr,
	SCENE_URL,
	STUDIO_HDR_URL,
} from "../rendering-options/scene";

/**
 * SS-10742: a viewport that is shown while its environment maps are still
 * loading stays hidden until they arrived. The frame it becomes visible with
 * is the one the page asked for, not one with the maps from before.
 *
 * The page sets everything on a hidden viewport (`VISIBILITY_MODE.MANUAL`)
 * and shows it right away, as `examples/jewelry-ring` does. The `.hdr` files
 * are served with a delay, so that the viewport is shown before they arrive.
 */

/** A second URL of the studio map, used as the map of the gem material. */
const GEM_HDR_URL = `${ASSET_HOST}/gem.hdr`;
/** A map that cannot be loaded. */
const MISSING_HDR_URL = `${ASSET_HOST}/missing.hdr`;

/**
 * Keeps what the canvas shows: `window.firstVisibleFrame` is the image the
 * canvas had when it was displayed for the first time, `window.lastFrame`
 * the newest image.
 */
const recordFrames = () => {
	const w = <any>window;
	let draws = 0;
	let onCanvas = true;
	let canvas: HTMLCanvasElement | undefined;
	const proto = WebGL2RenderingContext.prototype;
	const bindFramebuffer = proto.bindFramebuffer;
	proto.bindFramebuffer = function (
		target: number,
		framebuffer: WebGLFramebuffer | null,
	) {
		if (target !== this.READ_FRAMEBUFFER) onCanvas = framebuffer === null;
		return bindFramebuffer.call(this, target, framebuffer);
	};
	for (const name of [
		"drawArrays",
		"drawElements",
		"drawArraysInstanced",
		"drawElementsInstanced",
		"drawRangeElements",
	] as const) {
		const original = <any>proto[name];
		(<any>proto)[name] = function (...args: any[]) {
			if (onCanvas && (<HTMLCanvasElement>this.canvas).id === "canvas") {
				canvas = <HTMLCanvasElement>this.canvas;
				draws++;
			}
			return original.apply(this, args);
		};
	}
	const requestAnimationFrame = window.requestAnimationFrame.bind(window);
	window.requestAnimationFrame = (callback: FrameRequestCallback) =>
		requestAnimationFrame((time) => {
			callback(time);
			if (!canvas) return;
			// The drawing buffer can only be read in the turn that drew it.
			if (draws > 0) w.lastFrame = canvas.toDataURL();
			draws = 0;
			if (
				w.firstVisibleFrame === undefined &&
				getComputedStyle(canvas).display !== "none"
			)
				w.firstVisibleFrame = w.lastFrame ?? "";
		});
};

/**
 * Opens the viewer page. The `.hdr` files are answered `delay` ms after
 * they were requested; `served` counts the answered ones.
 */
const openPage = async (browser: Browser, delay: number) => {
	const context = await browser.newContext({
		viewport: {width: 640, height: 480},
		deviceScaleFactor: 1,
	});
	const page = await context.newPage();
	const served = {count: 0};
	await page.addInitScript(recordFrames);
	await page.route(`${ASSET_HOST}/**`, async (route) => {
		const url = route.request().url();
		if (url === SCENE_URL) {
			await route.fulfill({
				status: 200,
				contentType: "model/gltf-binary",
				body: createGemOnMetalGlb(),
			});
		} else if (url === STUDIO_HDR_URL || url === GEM_HDR_URL) {
			await new Promise((resolve) => setTimeout(resolve, delay));
			await route.fulfill({
				status: 200,
				contentType: "image/vnd.radiance",
				headers: {"Access-Control-Allow-Origin": "*"},
				body: createStudioHdr(),
			});
			served.count++;
		} else {
			await route.fulfill({status: 404});
		}
	});
	await page.goto("test-cdn/index.html");
	await installLegacyEngineValues(page);
	return {page, served};
};

/**
 * Creates a hidden viewport with the gem in the metal ring, sets the
 * environment map of the viewport and the one of the gem, and shows the
 * viewport without waiting for anything.
 */
const showScene = (
	page: Page,
	urls: {scene: string; environment: string; gem?: string},
) =>
	page.evaluate(async ({scene, environment, gem}) => {
		const w = <any>window;
		const SDV = w.SDV;
		const viewer = await SDV.createViewport({
			canvas: <HTMLCanvasElement>document.getElementById("canvas"),
			id: "myViewer",
			visibility: SDV.VISIBILITY_MODE.MANUAL,
		});
		(<any>window).__applyLegacyEngineValues(viewer);
		w.viewer = viewer;
		viewer.clearColor = "#000000";
		viewer.clearAlpha = 1;
		viewer.shadows = false;
		viewer.groundPlaneVisibility = false;
		viewer.gridVisibility = false;
		viewer.beautyRenderDelay = 100;
		viewer.beautyRenderBlendingDuration = 100;

		const node = await SDV.DataEngine.instance.loadContent({
			format: "gltf",
			href: scene,
		});
		const visit = (n: any, part?: string) => {
			if (n.name === "gem" || n.name === "metal") part = n.name;
			for (const d of n.data)
				if (d.primitive !== undefined)
					d.material =
						part === "gem"
							? new SDV.MaterialGemData({
									color: "#ffffff",
									refractionIndex: 2.42,
									...(gem ? {envMap: gem} : {}),
								})
							: new SDV.MaterialStandardData({
									color: "#ffc75a",
									metalness: 1,
									roughness: 0.2,
								});
			n.children.forEach((c: any) => visit(c, part));
		};
		visit(node);
		SDV.sceneTree.addNode(node);
		SDV.sceneTree.root.updateVersion();

		viewer.environmentMap = environment;
		viewer.show = true;
	}, urls);

/** Renders once and waits until the still image is on the canvas. */
const settle = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				const w = <any>window;
				const token = w.SDV.addListener(
					w.SDV.EVENTTYPE.RENDERING.BEAUTY_RENDERING_FINISHED,
					() => {
						w.SDV.removeListener(token);
						resolve();
					},
				);
				w.viewer.render();
			}),
	);

/**
 * Compares the first visible image with the newest one: the mean absolute
 * difference per channel in levels (0 to 255), and the share of pixels that
 * are not black in the newest image.
 */
const compareFirstToLast = (page: Page) =>
	page.evaluate(async () => {
		const w = <any>window;
		const pixels = async (url: string) => {
			const image = new Image();
			await new Promise((resolve, reject) => {
				image.onload = resolve;
				image.onerror = reject;
				image.src = url;
			});
			const canvas = document.createElement("canvas");
			canvas.width = image.width;
			canvas.height = image.height;
			const context = canvas.getContext("2d")!;
			context.drawImage(image, 0, 0);
			return context.getImageData(0, 0, canvas.width, canvas.height).data;
		};
		const first = await pixels(w.firstVisibleFrame);
		const last = await pixels(w.lastFrame);
		let sum = 0;
		let lit = 0;
		for (let i = 0; i < last.length; i += 4) {
			for (let c = 0; c < 3; c++)
				sum += Math.abs(first[i + c] - last[i + c]);
			if (last[i] + last[i + 1] + last[i + 2] > 30) lit++;
		}
		return {
			sameSize: first.length === last.length,
			difference: sum / ((last.length / 4) * 3),
			lit: lit / (last.length / 4),
		};
	});

test.describe("First visible frame of a viewport", () => {
	test("is drawn with the environment maps that were still loading", async ({
		browser,
	}) => {
		const {page, served} = await openPage(browser, 1500);
		try {
			const errors = collectErrors(page);
			await showScene(page, {
				scene: SCENE_URL,
				environment: STUDIO_HDR_URL,
				gem: GEM_HDR_URL,
			});
			await page.waitForFunction(
				() => (<any>window).firstVisibleFrame !== undefined,
			);
			// both maps arrived, and the image with them is on the canvas
			await expect.poll(() => served.count).toBe(2);
			await settle(page);
			await settle(page);

			const result = await compareFirstToLast(page);
			// the scene is on the image at all
			expect(result.sameSize).toBe(true);
			expect(result.lit).toBeGreaterThan(0.03);
			expect(result.difference).toBeLessThan(0.5);
			expect(errors).toEqual([]);
		} finally {
			await page.context().close();
		}
	});

	test("a map that fails to load does not keep the viewport hidden", async ({
		browser,
	}) => {
		const {page} = await openPage(browser, 0);
		try {
			await showScene(page, {
				scene: SCENE_URL,
				environment: MISSING_HDR_URL,
			});
			await page.waitForFunction(
				() => (<any>window).firstVisibleFrame !== undefined,
			);
			expect(
				await page.evaluate(() => (<any>window).firstVisibleFrame),
			).not.toBe("");
		} finally {
			await page.context().close();
		}
	});
});
