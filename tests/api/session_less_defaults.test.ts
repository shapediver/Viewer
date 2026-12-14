import {Page, expect, test} from "@playwright/test";
import * as fs from "fs";
import * as path from "path";

/**
 * Values of a viewport without session settings (SS-10903). Its rendering
 * engine starts with its own values: the new look for tone mapping, PBR mode,
 * orientation, the gem options and the maximum rendering size (2560x1440), and
 * the default settings' clear color and helper visibilities. There is no
 * environment map, no HDR and no effects. A viewport created with
 * `SESSION_SETTINGS_MODE.NONE` applies the default settings 7.1 once instead,
 * so it also has the default environment map and SSAO (without excludeGems),
 * and never loads the old `photo_studio`. Settings 7.1 (viewer 3.24.0) don't
 * store the new values, so the 10 listed in `NONE_VALUES` and HDR (off) are
 * the 3.23 ones.
 */

const ASSET_HOST = "https://session-less-defaults.viewertests.invalid";
const MODEL = `${ASSET_HOST}/baked-boxes.glb`;
const assetsDir = path.join(__dirname, "..", "instancing", "assets");

/** Serves the model from the made-up host and answers everything else with 404. */
const serveAssets = (page: Page) =>
	page.route(`${ASSET_HOST}/**`, async (route) => {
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

/**
 * Reads the values that the default settings give a viewport, the environment
 * map, HDR and the effects, and which helper objects exist in the scene.
 */
const readValues = () => {
	const SDV = (<any>window).SDV;
	const viewport = SDV.viewports["myViewport"];
	const effects: {type: string; properties?: Record<string, unknown>}[] =
		viewport.postProcessing.getPostProcessingEffectsArray();
	const objects = new Set<string>();
	const visible: Record<string, boolean> = {};
	viewport.threeJsCoreObjects.scene.traverse((o: any) => {
		if (o.SDid !== "contactShadow" && o.SDid !== "groundPlane") return;
		objects.add(o.SDid);
		visible[o.SDid] = o.visible;
	});
	return {
		clearColor: String(viewport.clearColor).toLowerCase().slice(0, 7),
		toneMapping: viewport.toneMapping,
		rendererToneMapping: <number>(
			viewport.threeJsCoreObjects?.renderer.toneMapping
		),
		environmentMapPbrMode: viewport.environmentMapPbrMode,
		environmentMapOrientation: viewport.environmentMapOrientation,
		maximumRenderingSize: viewport.maximumRenderingSize,
		physicalGemDispersion: viewport.physicalGemDispersion,
		physicalGemFresnel: viewport.physicalGemFresnel,
		gemLighting: viewport.gemLighting,
		gemEnvironmentMapIntensity: viewport.gemEnvironmentMapIntensity,
		gemClampColor: viewport.gemClampColor,
		gemTracing: viewport.gemTracing,
		gemNormalMapResolution: viewport.gemNormalMapResolution,
		gridVisibility: viewport.gridVisibility,
		groundPlaneVisibility: viewport.groundPlaneVisibility,
		groundPlaneColor: String(viewport.groundPlaneColor)
			.toLowerCase()
			.slice(0, 7),
		contactShadowVisibility: viewport.contactShadowVisibility,
		contactShadowDarkness: viewport.contactShadowDarkness,
		environmentMap: <string | string[]>viewport.environmentMap,
		emptyEnvironmentMap: SDV.ENVIRONMENT_MAP_EMPTY.NULL,
		hdr: <boolean>viewport.postProcessing.hdr,
		effectTypes: effects.map((e) => e.type),
		// the SSAO of the default settings 7.1 does not exclude gems
		ssaoExcludeGems: effects
			.filter((e) => e.type === "ssao")
			.map((e) => e.properties?.excludeGems === true),
		contactShadowCreated: objects.has("contactShadow"),
		contactShadowVisible: visible["contactShadow"] === true,
		groundPlaneCreated: objects.has("groundPlane"),
	};
};

/**
 * The engine's starting values of a viewport without session settings, as the
 * getters report them. Applying `defaultSettings.default` gives `NONE_VALUES`.
 */
const DEFAULT_VALUES = {
	clearColor: "#e2e2e2",
	toneMapping: "aces_filmic",
	// THREE.ACESFilmicToneMapping
	rendererToneMapping: 4,
	environmentMapPbrMode: "modern",
	environmentMapOrientation: "threejs",
	maximumRenderingSize: {width: 2560, height: 1440},
	physicalGemDispersion: true,
	physicalGemFresnel: true,
	gemLighting: "environment",
	gemEnvironmentMapIntensity: 1.2,
	gemClampColor: false,
	gemTracing: "facets",
	gemNormalMapResolution: 512,
	gridVisibility: false,
	groundPlaneVisibility: false,
	groundPlaneColor: "#636363",
	contactShadowVisibility: true,
	contactShadowDarkness: 1.5,
};

/**
 * A viewport with `SESSION_SETTINGS_MODE.NONE` applies the default settings
 * 7.1 once (viewer 3.24.0 stays on settings 7.1), so the values that 7.1 does not
 * store are the 3.23 ones, not the engine values above.
 */
const NONE_VALUES = {
	...DEFAULT_VALUES,
	maximumRenderingSize: {width: 1920, height: 1080},
	environmentMapPbrMode: "legacy",
	environmentMapOrientation: "legacy",
	physicalGemDispersion: false,
	physicalGemFresnel: false,
	gemLighting: "all",
	gemEnvironmentMapIntensity: 1,
	gemClampColor: true,
	gemTracing: "sphere",
	gemNormalMapResolution: 1024,
};

test.describe("Viewport without session settings", () => {
	test.use({viewport: {width: 800, height: 600}, deviceScaleFactor: 1});

	test.beforeEach(async ({page}) => {
		await serveAssets(page);
		await page.goto("test-cdn/index.html");
	});

	test("the default mode has the cheap default values only, the contact shadow appears with the first content", async ({
		page,
	}) => {
		await page.evaluate(async () => {
			const SDV = (<any>window).SDV;
			await SDV.createViewport({
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
				id: "myViewport",
				visibility: SDV.VISIBILITY_MODE.INSTANT,
			});
		});

		const empty = await page.evaluate(readValues);
		expect(empty).toMatchObject(DEFAULT_VALUES);
		// no environment map, no HDR and no effects
		expect(empty.environmentMap).toBe(empty.emptyEnvironmentMap);
		expect(empty.hdr).toBe(false);
		expect(empty.effectTypes).toEqual([]);
		// the contact shadow is created with the first content
		expect(empty.contactShadowCreated).toBe(false);

		await page.evaluate(async (href) => {
			const SDV = (<any>window).SDV;
			const viewport = SDV.viewports["myViewport"];
			const rendered = () =>
				new Promise<void>((resolve) => {
					const token = SDV.addListener(
						SDV.EVENTTYPE.RENDERING.BEAUTY_RENDERING_FINISHED,
						() => {
							SDV.removeListener(token);
							resolve();
						},
					);
					viewport.render();
				});
			const node = await SDV.DataEngine.instance.loadContent({
				format: "gltf",
				href,
			});
			SDV.sceneTree.addNode(node);
			SDV.sceneTree.root.updateVersion();
			await rendered();
		}, MODEL);

		const filled = await page.evaluate(readValues);
		expect(filled).toMatchObject(DEFAULT_VALUES);
		expect(filled.environmentMap).toBe(filled.emptyEnvironmentMap);
		expect(filled.hdr).toBe(false);
		expect(filled.effectTypes).toEqual([]);
		expect(filled.contactShadowCreated).toBe(true);
		expect(filled.contactShadowVisible).toBe(true);
		// the ground plane is off in the default settings
		expect(filled.groundPlaneCreated).toBe(false);
	});

	test("the mode NONE still resolves when the default environment map fails to load", async ({
		page,
	}) => {
		test.setTimeout(60000);
		await page.route(/default_studio/, (route) => route.abort());

		await page.evaluate(async () => {
			const SDV = (<any>window).SDV;
			await SDV.createViewport({
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
				id: "myViewport",
				visibility: SDV.VISIBILITY_MODE.INSTANT,
				sessionSettingsMode: SDV.SESSION_SETTINGS_MODE.NONE,
			});
		});

		// the rest of the default settings is applied: SSAO comes from the
		// settings only, the engine has none; settings 7.1 have no HDR
		const values = await page.evaluate(readValues);
		expect(values.hdr).toBe(false);
		expect(values.effectTypes).toContain("ssao");
		expect(values.ssaoExcludeGems).not.toContain(true);
		expect(values.toneMapping).toBe("aces_filmic");
		expect(values.rendererToneMapping).toBe(4);
		expect(values.clearColor).toBe("#e2e2e2");
		expect(values.contactShadowDarkness).toBe(1.5);
	});

	test("the mode NONE has the complete default settings and loads default_studio only", async ({
		page,
	}) => {
		const requests: string[] = [];
		page.on("request", (request) => requests.push(request.url()));

		const result = await page.evaluate(async () => {
			const SDV = (<any>window).SDV;
			// the environment map tasks, from before the viewport exists
			const started: {id: string; input: unknown}[] = [];
			const ended = new Set<string>();
			SDV.addListener(SDV.EVENTTYPE.TASK.TASK_START, (e: any) => {
				if (e.type === "environment_map_loading")
					started.push({id: e.id, input: e.data?.input});
			});
			const end = (e: any) => ended.add(e.id);
			SDV.addListener(SDV.EVENTTYPE.TASK.TASK_END, end);
			SDV.addListener(SDV.EVENTTYPE.TASK.TASK_CANCEL, end);

			await SDV.createViewport({
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
				id: "myViewport",
				visibility: SDV.VISIBILITY_MODE.INSTANT,
				sessionSettingsMode: SDV.SESSION_SETTINGS_MODE.NONE,
			});
			// every started environment map load finishes or is replaced
			const deadline = Date.now() + 30000;
			while (
				started.some((s) => !ended.has(s.id)) &&
				Date.now() < deadline
			)
				await new Promise((r) => setTimeout(r, 100));

			return {inputs: started.map((s) => String(s.input))};
		});

		const values = await page.evaluate(readValues);
		expect(values).toMatchObject(NONE_VALUES);
		expect(values.environmentMap).toBe("default_studio");
		expect(values.hdr).toBe(false);
		expect(
			values.effectTypes.some((t) => t === "ssao" || t === "hbao"),
		).toBe(true);
		expect(values.ssaoExcludeGems).not.toContain(true);

		expect(result.inputs.length).toBeGreaterThan(0);
		expect(result.inputs.every((i) => i.includes("default_studio"))).toBe(
			true,
		);
		expect(requests.filter((url) => url.includes("photo_studio"))).toEqual(
			[],
		);
	});
});
