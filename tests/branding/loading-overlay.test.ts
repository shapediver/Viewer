import {Page, expect, test} from "@playwright/test";

/**
 * The logo overlay of the loading progress (SS-10803). No session is created,
 * so the logo overlay stays shown. The progress source is not part of the
 * test: the CSS variable and the status text are set on the DOM directly.
 */

const name = "branding";

const createViewport = async (page: Page, branding: object) => {
	await page.setViewportSize({width: 400, height: 240});
	await page.goto("test-cdn/index.html");
	await page.evaluate(async (branding: object) => {
		const SDV = (<any>window).SDV;
		const canvas = <HTMLCanvasElement>document.getElementById("canvas");
		await SDV.createViewport({canvas, id: "myViewer", branding});
	}, branding);
	await page.waitForSelector(".sdv-logo-container");
};

const waitForImages = (page: Page) =>
	page.waitForFunction(() => {
		const images = Array.from(
			document.querySelectorAll<HTMLImageElement>(
				".sdv-logo-container img",
			),
		);
		return (
			images.length > 0 &&
			images.every((i) => i.complete && i.naturalWidth)
		);
	});

const FILL = {loadingProgressDisplay: "fill"};

test.describe("Loading overlay", () => {
	test("default branding keeps the animated logo", async ({page}) => {
		await createViewport(page, {});
		const container = page.locator(".sdv-logo-container");
		await expect(container.locator("> *")).toHaveCount(1);
		const logo = container.locator("> img.sdv-logo");
		await expect(logo).toHaveCount(1);
		expect(await logo.getAttribute("src")).toMatch(
			/logo_animated_breath\.svg$/,
		);
		await expect(page.locator(".sdv-logo-progress")).toHaveCount(0);
		await expect(page.locator(".sdv-loading-status")).toHaveCount(0);
	});

	test("fill builds track, fill and status line", async ({page}) => {
		await createViewport(page, {
			...FILL,
			loadingStatusText: true,
		});
		const progress = page.locator(
			".sdv-logo-container .sdv-logo-progress.sdv-logo-breath",
		);
		await expect(progress).toHaveCount(1);
		const track = progress.locator("img.sdv-logo-track");
		const fill = progress.locator("img.sdv-logo-fill");
		expect(await track.getAttribute("src")).toMatch(/logo\.png$/);
		expect(await fill.getAttribute("src")).toMatch(/logo\.png$/);
		const status = page.locator(".sdv-logo-container .sdv-loading-status");
		await expect(status).toHaveCount(1);
		await expect(status).toHaveAttribute("role", "status");
	});

	test("opacity fades the fill image", async ({page}) => {
		await createViewport(page, {loadingProgressDisplay: "opacity"});
		const fill = page.locator(".sdv-logo-progress img.sdv-logo-fill");
		const style = (await fill.getAttribute("style")) ?? "";
		expect(style).toContain("--sdv-loading-progress-opacity");
		expect(style).not.toContain("clip-path");
	});

	test("status line is visible, centred below the logo", async ({page}) => {
		await createViewport(page, {...FILL, loadingStatusText: true});
		await waitForImages(page);
		const status = page.locator(".sdv-loading-status");
		await status.evaluate((el) => {
			el.textContent = "Loading attributes 3/12";
		});
		await expect(status).toBeVisible();
		await expect(status).toHaveText("Loading attributes 3/12");
		const logoBox = await page.locator(".sdv-logo-progress").boundingBox();
		const statusBox = await status.boundingBox();
		expect(logoBox).not.toBeNull();
		expect(statusBox).not.toBeNull();
		expect(statusBox!.y).toBeGreaterThanOrEqual(
			logoBox!.y + logoBox!.height - 1,
		);
		const logoCenter = logoBox!.x + logoBox!.width / 2;
		const statusCenter = statusBox!.x + statusBox!.width / 2;
		expect(Math.abs(logoCenter - statusCenter)).toBeLessThanOrEqual(3);
	});

	test("status color follows loadingStatusColor", async ({page}) => {
		await createViewport(page, {
			...FILL,
			loadingStatusText: true,
			loadingStatusColor: "rgb(255, 0, 0)",
		});
		const color = await page
			.locator(".sdv-loading-status")
			.evaluate((el) => getComputedStyle(el).color);
		expect(color).toBe("rgb(255, 0, 0)");
	});

	test("screenshot: fill at 40%", async ({page}) => {
		await createViewport(page, FILL);
		await page
			.locator(".sdv-logo-progress")
			.evaluate((el) =>
				el.style.setProperty("--sdv-loading-progress", "40%"),
			);
		await waitForImages(page);
		await expect(page.locator(".sdv-logo-container")).toHaveScreenshot(
			name + "-loading-overlay-fill-40.png",
			{animations: "disabled", maxDiffPixelRatio: 0.002},
		);
	});
});
