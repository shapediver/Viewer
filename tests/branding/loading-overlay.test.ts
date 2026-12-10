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

	test("a session load drives the progress and the status text", async ({
		page,
	}) => {
		test.setTimeout(120000);
		await page.setViewportSize({width: 400, height: 240});
		await page.goto("test-cdn/index.html");
		const result = await page.evaluate(async () => {
			const SDV = (<any>window).SDV;
			const canvas = <HTMLCanvasElement>document.getElementById("canvas");
			await SDV.createViewport({
				canvas,
				id: "myViewer",
				branding: {
					loadingProgressDisplay: SDV.LOADING_PROGRESS_DISPLAY.FILL,
					loadingStatusText: true,
				},
			});
			const progressEl = <HTMLElement>(
				document.querySelector(".sdv-logo-progress")
			);
			const otherCanvas = document.createElement("canvas");
			otherCanvas.id = "otherCanvas";
			document.body.appendChild(otherCanvas);
			await SDV.createViewport({
				canvas: otherCanvas,
				id: "otherViewer",
				branding: {
					loadingProgressDisplay: SDV.LOADING_PROGRESS_DISPLAY.FILL,
					loadingStatusText: true,
				},
			});
			const otherProgressEl = <HTMLElement>(
				Array.from(
					document.querySelectorAll<HTMLElement>(
						".sdv-logo-progress",
					),
				).find((el) => el !== progressEl)
			);
			const otherInitial = otherProgressEl.style
				.getPropertyValue("--sdv-loading-progress")
				.trim();
			const otherValues: string[] = [];
			const otherObserver = new MutationObserver(() =>
				otherValues.push(
					otherProgressEl.style
						.getPropertyValue("--sdv-loading-progress")
						.trim(),
				),
			);
			otherObserver.observe(otherProgressEl, {
				attributes: true,
				attributeFilter: ["style"],
			});
			const events: {id: string; progress: number}[] = [];
			const statusEl = <HTMLElement>(
				document.querySelector(".sdv-loading-status")
			);
			const progressValues: string[] = [];
			const statusTexts: string[] = [];
			const eventProgress: number[] = [];
			const readProgress = () =>
				progressEl.style
					.getPropertyValue("--sdv-loading-progress")
					.trim();
			const observer = new MutationObserver(() => {
				const value = readProgress();
				if (
					value &&
					progressValues[progressValues.length - 1] !== value
				)
					progressValues.push(value);
				const text = (statusEl.textContent ?? "").trim();
				if (text && statusTexts[statusTexts.length - 1] !== text)
					statusTexts.push(text);
			});
			observer.observe(progressEl, {
				attributes: true,
				attributeFilter: ["style"],
			});
			observer.observe(statusEl, {
				characterData: true,
				childList: true,
				subtree: true,
			});
			SDV.addListener(
				SDV.EVENTTYPE.VIEWPORT.LOADING_PROGRESS,
				(e: any) => {
					events.push({
						id: e.viewportId,
						progress: e.loadingProgress.progress,
					});
					if (e.viewportId === "myViewer")
						eventProgress.push(e.loadingProgress.progress);
				},
			);
			const visible = new Promise<void>((resolve) => {
				SDV.addListener(SDV.EVENTTYPE.VIEWPORT.VIEWPORT_VISIBLE, () =>
					resolve(),
				);
			});
			await SDV.createSession({
				ticket: "2327f137cfe00be4b3dcb87def2d7906d8575d7b1b8b4e2a225433284e2ac3712203456f10b6b7dca19b645b758c4463c08ce73641d38d85695bf6da5a4d6e85acc5205f33c0611c68b8663a107c4167e9487679386cc9b1319f66633394bc24597c012bad4ce4-109c9925ede0bc853d18abcccfd5d37c",
				modelViewUrl: "https://sdeuc1.eu-central-1.shapediver.com",
				id: "mySession",
				loadSdtf: true,
				excludeViewports: ["otherViewer"],
			});
			await visible;
			// let the last mutation records be delivered
			await new Promise((resolve) => setTimeout(resolve, 100));
			observer.disconnect();
			otherObserver.disconnect();
			return {
				progressValues,
				statusTexts,
				eventProgress,
				otherInitial,
				otherValues,
				events,
			};
		});

		const percentages = result.progressValues.map((v) => parseFloat(v));
		expect(percentages.length).toBeGreaterThan(0);
		expect(percentages.every((p) => !isNaN(p))).toBe(true);
		for (let i = 1; i < percentages.length; i++)
			expect(percentages[i]).toBeGreaterThanOrEqual(percentages[i - 1]);
		expect(percentages.some((p) => p > 0)).toBe(true);
		expect(result.progressValues[result.progressValues.length - 1]).toBe(
			"100%",
		);
		expect(
			result.statusTexts.some((t) =>
				/^(Connecting|Loading model|Decoding geometry|Building scene|Loading attributes|Loading environment|Preparing scene|Compiling shaders)/.test(
					t,
				),
			),
		).toBe(true);
		expect(new Set(result.progressValues).size).toBeGreaterThanOrEqual(2);
		// the excluded viewport only shows its own progress (the viewport id
		// filter): none of the first viewport's values except the initial 0%,
		// and it never reaches 100% while the session is not shown in it
		expect(result.otherValues).not.toContain("100%");
		expect(
			result.otherValues.filter(
				(v) => v !== "0%" && result.progressValues.includes(v),
			),
		).toEqual([]);
		expect(result.eventProgress.length).toBeGreaterThan(0);
		expect(result.eventProgress[result.eventProgress.length - 1]).toBe(1);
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
