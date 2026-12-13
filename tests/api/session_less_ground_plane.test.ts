import {Page, expect, test} from "@playwright/test";
import * as fs from "fs";
import * as path from "path";

/**
 * Ground plane in a viewport without a session (SS-10902, SS-10903). Since
 * SS-10651 the ground plane is only created when one of the
 * environment-geometry settings is applied. SS-10902 made a viewport without
 * a session create it when the first geometry arrives. Since SS-10903 such a
 * viewport has the values of the default settings, where the ground plane is
 * off: it is neither created nor drawn until `groundPlaneVisibility` is set to
 * true. Without lights and environment map the lit plane renders (almost)
 * black on the white background, so dark pixels in the lower part of the
 * image mean that the plane is there.
 */

const ASSET_HOST = "https://session-less-ground-plane.viewertests.invalid";
const MODEL = `${ASSET_HOST}/baked-boxes.glb`;
const assetsDir = path.join(__dirname, "..", "instancing", "assets");

/**
 * Opens a viewport without a session, adds the model and returns the share of
 * dark pixels in the bottom fifth of the screenshot, plus the reported
 * ground plane visibility.
 */
const darkShare = async (page: Page, groundPlaneVisibility?: boolean) => {
	await page.route(`${ASSET_HOST}/**`, async (route) => {
		const assetPath = path.join(
			assetsDir,
			path.basename(new URL(route.request().url()).pathname),
		);
		if (!fs.existsSync(assetPath)) {
			await route.fulfill({status: 404});
			return;
		}
		await route.fulfill({
			status: 200,
			contentType: "model/gltf-binary",
			body: fs.readFileSync(assetPath),
		});
	});
	await page.goto("test-cdn/index.html");

	return page.evaluate(
		async ({href, visible}) => {
			const SDV = (<any>window).SDV;
			const viewer = await SDV.createViewport({
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
				id: "myViewer",
				visibility: SDV.VISIBILITY_MODE.INSTANT,
			});
			viewer.clearColor = "#ffffff";
			// the contact shadow would darken the same area
			viewer.contactShadowVisibility = false;
			// the only environment-geometry setter that may run
			if (visible !== undefined) viewer.groundPlaneVisibility = visible;

			const finished = () =>
				new Promise<void>((resolve) => {
					const token = SDV.addListener(
						SDV.EVENTTYPE.RENDERING.BEAUTY_RENDERING_FINISHED,
						() => {
							SDV.removeListener(token);
							resolve();
						},
					);
				});
			const rendered = () => {
				const p = finished();
				viewer.render();
				return p;
			};

			const node = await SDV.DataEngine.instance.loadContent({
				format: "gltf",
				href,
			});
			SDV.sceneTree.addNode(node);
			SDV.sceneTree.root.updateVersion();
			await rendered();
			await viewer.camera!.zoomTo(undefined, {duration: 0});
			await rendered();

			const image = new Image();
			await new Promise((resolve, reject) => {
				image.onload = resolve;
				image.onerror = reject;
				image.src = viewer.getScreenshot();
			});
			const canvas = document.createElement("canvas");
			canvas.width = image.width;
			canvas.height = image.height;
			const context = canvas.getContext("2d")!;
			context.drawImage(image, 0, 0);
			// the bottom fifth shows only the ground, the boxes end above it
			const top = Math.floor(canvas.height * 0.8);
			const data = context.getImageData(
				0,
				top,
				canvas.width,
				canvas.height - top,
			).data;
			let dark = 0;
			for (let i = 0; i < data.length; i += 4)
				if (data[i] < 60 && data[i + 1] < 60 && data[i + 2] < 60)
					dark++;

			// the helper object, to tell "not created" from "hidden"
			let created = false;
			viewer.threeJsCoreObjects.scene.traverse((o: any) => {
				if (o.SDid === "groundPlane") created = true;
			});

			return {
				created,
				share: dark / (data.length / 4),
				visibility: viewer.groundPlaneVisibility,
			};
		},
		{href: MODEL, visible: groundPlaneVisibility},
	);
};

test.describe("Ground plane without a session", () => {
	test.use({viewport: {width: 800, height: 600}, deviceScaleFactor: 1});

	test("is off by default and not created", async ({page}) => {
		const result = await darkShare(page);

		expect(result.visibility).toBe(false);
		expect(result.created).toBe(false);
		expect(result.share).toBeLessThan(0.01);
	});

	test("is created and rendered when its visibility is set to true", async ({
		page,
	}) => {
		const result = await darkShare(page, true);

		expect(result.visibility).toBe(true);
		expect(result.created).toBe(true);
		expect(result.share).toBeGreaterThan(0.1);
	});

	test("is not created when its visibility is false", async ({page}) => {
		const result = await darkShare(page, false);

		expect(result.visibility).toBe(false);
		expect(result.created).toBe(false);
		expect(result.share).toBeLessThan(0.01);
	});
});
