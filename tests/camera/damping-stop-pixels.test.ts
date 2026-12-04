import {expect, test, type Page} from "@playwright/test";

import {collectErrors, openScenePage} from "../rendering-options/scene";

/**
 * SS-10743: `camera.dampingStopPixels` ends the damping after a drag once a
 * frame moves the view by less than that many pixels. Without it the camera
 * coasts until the step of a frame is below 1e-5 (radians for a rotation):
 * with the default damping about a second of movement far below a pixel,
 * during which the still image cannot start.
 */

/** Drags the camera, then returns the ms from the release to CAMERA_END. */
const dragAndCoast = async (page: Page, stopPixels: number) => {
	// a software renderer draws a frame of this scene in about a second: too
	// few frames to time the coasting
	test.skip(
		await page.evaluate(() => {
			const gl = document.createElement("canvas").getContext("webgl2");
			const info = gl?.getExtension("WEBGL_debug_renderer_info");
			const renderer =
				gl && info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "";
			return /swiftshader|llvmpipe|software/i.test(String(renderer));
		}),
		"needs a GPU: the coasting is timed in frames",
	);
	await page.evaluate(async (value) => {
		const w = <any>window;
		w.viewer.camera.dampingStopPixels = value;
		await w.viewer.camera.set([0, 0.325, 1.3], [0, 0, 0], {duration: 0});
		await w.rendered();
	}, stopPixels);
	const box = (await page.locator("#canvas").boundingBox())!;
	const x = box.x + box.width / 2;
	const y = box.y + box.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	for (let step = 1; step <= 20; step++)
		await page.mouse.move(x + step * 8, y);
	await page.evaluate(() => {
		const w = <any>window;
		w.cameraEnd = new Promise<number>((resolve) => {
			const token = w.SDV.addListener(
				w.SDV.EVENTTYPE.CAMERA.CAMERA_END,
				() => {
					w.SDV.removeListener(token);
					resolve(performance.now());
				},
			);
		});
	});
	const released = await page.evaluate(() => performance.now());
	await page.mouse.up();
	const ended = await page.evaluate(() => (<any>window).cameraEnd);
	return ended - released;
};

test.describe("Camera damping that ends below a pixel", () => {
	test("is off by default and clamps negative values", async ({browser}) => {
		const page = await openScenePage(browser);
		try {
			const values = await page.evaluate(() => {
				const camera = (<any>window).viewer.camera;
				const initial = camera.dampingStopPixels;
				camera.dampingStopPixels = -1;
				return {initial, negative: camera.dampingStopPixels};
			});
			expect(values).toEqual({initial: 0, negative: 0});
		} finally {
			await page.close();
		}
	});

	test("ends the coasting after a drag sooner", async ({browser}) => {
		const page = await openScenePage(browser);
		try {
			const errors = collectErrors(page);
			const full = await dragAndCoast(page, 0);
			const early = await dragAndCoast(page, 0.5);
			// the default damping (0.1 per frame) coasts 60 to 80 frames down
			// to 1e-5 rad; at half a pixel of this canvas it stops about 40
			// frames sooner
			expect(full - early).toBeGreaterThan(300);
			expect(early).toBeLessThan(full * 0.7);
			expect(errors).toEqual([]);
		} finally {
			await page.close();
		}
	});
});
