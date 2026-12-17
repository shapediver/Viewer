import {expect, test} from "@playwright/test";
import * as ShapeDiverViewer from "@shapediver/viewer";

import {sdeuc1} from "../models.json";

// stored settings from before 7.2
const shelfTicket = sdeuc1.models["Shelf"].ticket;

/** Reads the rendering options that settings 7.2 added (SS-10494). */
const readOptions = () => {
	const SDV: typeof ShapeDiverViewer = (<any>window).SDV;
	const viewport = SDV.viewports["myViewport"];
	const effects = viewport.postProcessing.getPostProcessingEffectsArray();
	const properties = (type: string) =>
		effects
			.filter((e) => e.type === type)
			.map((e) => <Record<string, unknown>>e.properties);
	return {
		hdr: viewport.postProcessing.hdr,
		antiAliasingOnAccumulation:
			viewport.postProcessing.antiAliasingOnAccumulation,
		temporalAntiAliasing: viewport.postProcessing.temporalAntiAliasing,
		temporalAntiAliasingMobile:
			viewport.postProcessing.temporalAntiAliasingMobile,
		environmentMapPbrMode: viewport.environmentMapPbrMode,
		environmentMapOrientation: viewport.environmentMapOrientation,
		environmentMapAnalyticDfg: viewport.environmentMapAnalyticDfg,
		environmentMapFiltering: viewport.environmentMapFiltering,
		environmentMapSquaredRoughnessBend:
			viewport.environmentMapSquaredRoughnessBend,
		physicalGemDispersion: viewport.physicalGemDispersion,
		physicalGemFresnel: viewport.physicalGemFresnel,
		gemExitRefraction: viewport.gemExitRefraction,
		gemEnvironmentMapLookup: viewport.gemEnvironmentMapLookup,
		gemExitPointSearch: viewport.gemExitPointSearch,
		gemDispersionMode: viewport.gemDispersionMode,
		gemInternalLight: viewport.gemInternalLight,
		gemLighting: viewport.gemLighting,
		gemSceneRefraction: viewport.gemSceneRefraction,
		gemEnvironmentMapIntensity: viewport.gemEnvironmentMapIntensity,
		// null stands for no gem environment map
		gemEnvironmentMap: viewport.gemEnvironmentMap ?? null,
		// the raw default of the getter is undefined, not null
		gemEnvironmentMapIsUndefined: viewport.gemEnvironmentMap === undefined,
		gemEnvironmentMapRotation: Array.from(
			viewport.gemEnvironmentMapRotation,
		),
		gemClampColor: viewport.gemClampColor,
		gemTracing: viewport.gemTracing,
		gemNormalMapResolution: viewport.gemNormalMapResolution,
		toneMapping: viewport.toneMapping,
		accumulationFrames: viewport.accumulationFrames,
		accumulationFramesMobile: viewport.accumulationFramesMobile,
		accumulationMode: viewport.accumulationMode,
		ambientOcclusionWhileMoving: viewport.ambientOcclusionWhileMoving,
		softShadowsWhileMoving: viewport.softShadowsWhileMoving,
		shadowFilter: viewport.shadowFilter,
		renderScaleWhileMoving: viewport.renderScaleWhileMoving,
		renderScaleFilter: viewport.renderScaleFilter,
		renderScaleWhileMovingMin: viewport.renderScaleWhileMovingMin,
		settleReflectionsOverFrames: viewport.settleReflectionsOverFrames,
		smoothLines: viewport.smoothLines,
		aoExcludeGems: [...properties("ssao"), ...properties("hbao")].map(
			(p) => p.excludeGems === true,
		),
		bloom: properties("bloom").map((p) => ({
			highlightsOnly: p.highlightsOnly,
			backgroundBloom: p.backgroundBloom,
			filter: p.filter,
		})),
		// screen-space reflections, only in the jewelry preset (SS-10509)
		ssr: properties("ssr").map((p) => ({
			enableOnMobile: p.enableOnMobile === true,
			// weighted and combined like the reference renderer (SS-10654)
			compositing: p.compositing ?? "radiance",
			// the color behind the surface instead of the refined hit (SS-10692)
			refineHits: p.refineHits ?? true,
			// marched on the screen, with a longer ray (SS-10730)
			tracer: p.tracer ?? "view",
			distance: p.distance ?? 2,
			thickness: p.thickness ?? 0.2,
		})),
	};
};

/** The largest drawing buffer of the viewport on desktop (SS-10506). */
const readMaximumRenderingSize = () =>
	(<typeof ShapeDiverViewer>(<any>window).SDV).viewports["myViewport"]
		.maximumRenderingSize;

const OLD_LOOK = {
	hdr: false,
	antiAliasingOnAccumulation: true,
	temporalAntiAliasing: false,
	temporalAntiAliasingMobile: false,
	environmentMapPbrMode: "legacy",
	environmentMapOrientation: "legacy",
	environmentMapAnalyticDfg: false,
	environmentMapFiltering: "ggx",
	environmentMapSquaredRoughnessBend: false,
	physicalGemDispersion: false,
	physicalGemFresnel: false,
	gemExitRefraction: "legacy",
	gemEnvironmentMapLookup: "metal",
	gemExitPointSearch: "legacy",
	gemDispersionMode: "path",
	gemInternalLight: "legacy",
	gemLighting: "all",
	gemSceneRefraction: false,
	gemEnvironmentMapIntensity: 1,
	gemEnvironmentMap: null,
	gemEnvironmentMapIsUndefined: true,
	gemEnvironmentMapRotation: [0, 0, 0, 1],
	gemClampColor: true,
	gemTracing: "sphere",
	gemNormalMapResolution: 1024,
	accumulationFrames: 0,
	accumulationFramesMobile: 0,
	ssr: [],
	accumulationMode: "display",
	ambientOcclusionWhileMoving: true,
	softShadowsWhileMoving: true,
	shadowFilter: "smooth",
	renderScaleWhileMoving: 1,
	renderScaleFilter: "bilinear",
	renderScaleWhileMovingMin: 1,
	settleReflectionsOverFrames: false,
	// not part of the old look: settings don't store it and a missing value is true (SS-10875)
	smoothLines: true,
};

/** Creates the viewport and applies a default settings object, as picking a preset on the platform does. */
const applyPreset = (page: import("@playwright/test").Page, preset: string) =>
	page.evaluate(async (preset: string) => {
		const SDV: typeof ShapeDiverViewer = (<any>window).SDV;
		const viewport = await SDV.createViewport({
			id: "myViewport",
			canvas: <HTMLCanvasElement>document.getElementById("canvas"),
		});
		const settings = (<any>SDV.defaultSettings)[preset]();
		if (settings.settings_version !== "7.1")
			throw new Error("The default settings are not version 7.1.");
		// the sections the platform applies when a preset is picked
		await viewport.applyViewportSettings(settings, {
			ar: true,
			camera: true,
			environment: true,
			general: true,
			light: true,
			postprocessing: true,
			scene: true,
		});
	}, preset);

test.describe("Default settings", () => {
	test.describe.configure({mode: "parallel"});

	test.beforeEach(async ({page}) => {
		await page.goto("test-cdn/index.html");
	});

	// Viewer 3.24.0 reads and saves settings 7.1: every preset sets the 3.23 values
	test("the default preset sets the 3.23 values", async ({page}) => {
		await applyPreset(page, "default");
		expect(await page.evaluate(readOptions)).toEqual({
			...OLD_LOOK,
			toneMapping: "aces_filmic",
			// SSAO without excluding gems
			aoExcludeGems: [false],
			bloom: [],
			ssr: [],
		});
		expect(await page.evaluate(readMaximumRenderingSize)).toEqual({
			width: 1920,
			height: 1080,
		});
	});

	test("the jewelry preset sets the 3.23 values", async ({page}) => {
		await applyPreset(page, "jewelry");
		const options = await page.evaluate(readOptions);
		// the 7.1 jewelry preset has a bloom effect, no SSAO and no SSR
		// (the bloom values are asserted below)
		const {bloom, ...rest} = options;
		expect(bloom).toHaveLength(1);
		expect(rest).toEqual({
			...OLD_LOOK,
			toneMapping: "aces_filmic",
			aoExcludeGems: [],
			ssr: [],
		});
		expect(
			await page.evaluate(() =>
				(<typeof ShapeDiverViewer>(<any>window).SDV).viewports[
					"myViewport"
				].postProcessing
					.getPostProcessingEffectsArray()
					.filter((e) => e.type === "bloom")
					.map((e) => {
						const p = <Record<string, unknown>>e.properties;
						return [p.intensity, p.luminanceThreshold];
					}),
			),
		).toEqual([[1, 0.95]]);
		expect(await page.evaluate(readMaximumRenderingSize)).toEqual({
			width: 1920,
			height: 1080,
		});
	});

	test("a viewport without a session has the cheap default values only (SS-10903)", async ({
		page,
	}) => {
		await page.evaluate(async () => {
			const SDV: typeof ShapeDiverViewer = (<any>window).SDV;
			await SDV.createViewport({
				id: "myViewport",
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
			});
		});
		// the engine's own values: the 3.23 look for the rendering options, the
		// new values for PBR mode, orientation, the gem options and the size;
		// no environment map, no HDR and no effects
		expect(await page.evaluate(readOptions)).toMatchObject({
			...OLD_LOOK,
			environmentMapPbrMode: "modern",
			environmentMapOrientation: "threejs",
			physicalGemDispersion: true,
			physicalGemFresnel: true,
			gemLighting: "environment",
			gemEnvironmentMapIntensity: 1.2,
			gemClampColor: false,
			gemTracing: "facets",
			gemNormalMapResolution: 512,
		});
		expect(await page.evaluate(readMaximumRenderingSize)).toEqual({
			width: 2560,
			height: 1440,
		});
	});

	test("values of settings 7.2 are not saved, and applying settings sets them back to the 3.23 values", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const SDV: typeof ShapeDiverViewer = (<any>window).SDV;
			const viewport = await SDV.createViewport({
				id: "myViewport",
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
			});
			const v: any = viewport;
			// [name, read, write, value set through the API, 3.23 value]
			const options: [
				string,
				() => unknown,
				(x: any) => void,
				any,
				any,
			][] = [
				[
					"ambientOcclusionWhileMoving",
					() => v.ambientOcclusionWhileMoving,
					(x) => (v.ambientOcclusionWhileMoving = x),
					false,
					true,
				],
				[
					"softShadowsWhileMoving",
					() => v.softShadowsWhileMoving,
					(x) => (v.softShadowsWhileMoving = x),
					false,
					true,
				],
				[
					"shadowFilter",
					() => v.shadowFilter,
					(x) => (v.shadowFilter = x),
					"hard",
					"smooth",
				],
				[
					"renderScaleWhileMoving",
					() => v.renderScaleWhileMoving,
					(x) => (v.renderScaleWhileMoving = x),
					0.5,
					1,
				],
				[
					"renderScaleFilter",
					() => v.renderScaleFilter,
					(x) => (v.renderScaleFilter = x),
					"bicubic",
					"bilinear",
				],
				[
					"accumulationFrames",
					() => v.accumulationFrames,
					(x) => (v.accumulationFrames = x),
					8,
					0,
				],
				[
					"accumulationFramesMobile",
					() => v.accumulationFramesMobile,
					(x) => (v.accumulationFramesMobile = x),
					4,
					0,
				],
				[
					"settleReflectionsOverFrames",
					() => v.settleReflectionsOverFrames,
					(x) => (v.settleReflectionsOverFrames = x),
					true,
					false,
				],
				[
					"smoothLines",
					() => v.smoothLines,
					(x) => (v.smoothLines = x),
					false,
					true,
				],
				[
					"hdr",
					() => v.postProcessing.hdr,
					(x) => (v.postProcessing.hdr = x),
					true,
					false,
				],
				[
					"antiAliasingOnAccumulation",
					() => v.postProcessing.antiAliasingOnAccumulation,
					(x) => (v.postProcessing.antiAliasingOnAccumulation = x),
					false,
					true,
				],
				[
					"temporalAntiAliasing",
					() => v.postProcessing.temporalAntiAliasing,
					(x) => (v.postProcessing.temporalAntiAliasing = x),
					true,
					false,
				],
				[
					"temporalAntiAliasingMobile",
					() => v.postProcessing.temporalAntiAliasingMobile,
					(x) => (v.postProcessing.temporalAntiAliasingMobile = x),
					true,
					false,
				],
				[
					"environmentMapAnalyticDfg",
					() => v.environmentMapAnalyticDfg,
					(x) => (v.environmentMapAnalyticDfg = x),
					true,
					false,
				],
				[
					"environmentMapFiltering",
					() => v.environmentMapFiltering,
					(x) => (v.environmentMapFiltering = x),
					"gaussian",
					"ggx",
				],
				[
					"environmentMapSquaredRoughnessBend",
					() => v.environmentMapSquaredRoughnessBend,
					(x) => (v.environmentMapSquaredRoughnessBend = x),
					true,
					false,
				],
				[
					"gemInternalLight",
					() => v.gemInternalLight,
					(x) => (v.gemInternalLight = x),
					"lossy",
					"legacy",
				],
				[
					"gemExitRefraction",
					() => v.gemExitRefraction,
					(x) => (v.gemExitRefraction = x),
					"physical",
					"legacy",
				],
			];
			for (const [, , write, value] of options) write(value);
			const set = Object.fromEntries(
				options.map(([n, read]) => [n, read()]),
			);
			const settings: any = viewport.getViewportSettings();
			const stored = [
				...Object.keys(settings.rendering),
				...Object.keys(settings.postprocessing),
				...Object.keys(settings.environment),
				...Object.keys(settings.material),
			].filter((k) => options.some(([n]) => n === k));
			await viewport.applyViewportSettings(settings, {
				ar: true,
				camera: true,
				environment: true,
				general: true,
				light: true,
				postprocessing: true,
				scene: true,
			});
			return {
				set,
				version: settings.settings_version,
				stored,
				applied: Object.fromEntries(
					options.map(([n, read]) => [n, read()]),
				),
			};
		});
		expect(result.set).toEqual({
			ambientOcclusionWhileMoving: false,
			softShadowsWhileMoving: false,
			shadowFilter: "hard",
			renderScaleWhileMoving: 0.5,
			renderScaleFilter: "bicubic",
			accumulationFrames: 8,
			accumulationFramesMobile: 4,
			settleReflectionsOverFrames: true,
			smoothLines: false,
			hdr: true,
			antiAliasingOnAccumulation: false,
			temporalAntiAliasing: true,
			temporalAntiAliasingMobile: true,
			environmentMapAnalyticDfg: true,
			environmentMapFiltering: "gaussian",
			environmentMapSquaredRoughnessBend: true,
			gemInternalLight: "lossy",
			gemExitRefraction: "physical",
		});
		// the settings are 7.1 and don't store any of them
		expect(result.version).toBe("7.1");
		expect(result.stored).toEqual([]);
		expect(result.applied).toEqual({
			ambientOcclusionWhileMoving: true,
			softShadowsWhileMoving: true,
			shadowFilter: "smooth",
			renderScaleWhileMoving: 1,
			renderScaleFilter: "bilinear",
			accumulationFrames: 0,
			accumulationFramesMobile: 0,
			settleReflectionsOverFrames: false,
			smoothLines: true,
			hdr: false,
			antiAliasingOnAccumulation: true,
			temporalAntiAliasing: false,
			temporalAntiAliasingMobile: false,
			environmentMapAnalyticDfg: false,
			environmentMapFiltering: "ggx",
			environmentMapSquaredRoughnessBend: false,
			gemInternalLight: "legacy",
			gemExitRefraction: "legacy",
		});
	});

	test("saved settings are 7.1, without the keys and effects of later versions", async ({
		page,
	}) => {
		const saved = await page.evaluate(async () => {
			const SDV: typeof ShapeDiverViewer = (<any>window).SDV;
			const viewport = await SDV.createViewport({
				id: "myViewport",
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
			});
			viewport.postProcessing.hdr = true;
			viewport.postProcessing.temporalAntiAliasing = true;
			viewport.postProcessing.antiAliasingOnAccumulation = false;
			viewport.environmentMapPbrMode = "modern";
			viewport.physicalGemDispersion = true;
			viewport.gemTracing = "facets";
			const effectTypes = SDV.POST_PROCESSING_EFFECT_TYPE;
			viewport.postProcessing.addEffect({
				type: effectTypes.SSR,
				properties: {},
			});
			viewport.postProcessing.addEffect({
				type: effectTypes.SSAO,
				properties: {
					radius: 7,
					excludeGems: true,
					mode: "shading",
					algorithm: "sao",
					specularOcclusion: "physical",
				},
			});
			viewport.postProcessing.addEffect({
				type: effectTypes.BLOOM,
				properties: {
					intensity: 0.7,
					filter: "dualFilter",
					highlightsOnly: true,
					backgroundBloom: false,
				},
			});
			const settings: any = viewport.getViewportSettings();
			const effects: {
				type: string;
				properties?: Record<string, unknown>;
			}[] = settings.postprocessing.effects ?? [];
			const propertiesOf = (type: string) =>
				effects.find((e) => e.type === type)?.properties ?? {};
			return {
				version: settings.settings_version,
				effectTypes: effects.map((e) => e.type).sort(),
				ssao: propertiesOf("ssao"),
				bloom: propertiesOf("bloom"),
				keys: [
					...[
						"hdr",
						"antiAliasingOnAccumulation",
						"temporalAntiAliasing",
						"temporalAntiAliasingMobile",
					]
						.filter((k) => k in settings.postprocessing)
						.map((k) => "postprocessing." + k),
					...[
						"accumulationFrames",
						"accumulationMode",
						"maximumRenderingSize",
						"maximumRenderingSizeMobile",
						"smoothLines",
					]
						.filter((k) => k in settings.rendering)
						.map((k) => "rendering." + k),
					...[
						"mapPbrMode",
						"mapOrientation",
						"mapAnalyticDfg",
						"mapFiltering",
						"mapSquaredRoughnessBend",
					]
						.filter((k) => k in settings.environment)
						.map((k) => "environment." + k),
					...[
						"physicalGemDispersion",
						"physicalGemFresnel",
						"gemExitRefraction",
						"gemLighting",
						"gemTracing",
						"gemClampColor",
						"gemNormalMapResolution",
						"gemEnvironmentMapIntensity",
					]
						.filter((k) => k in settings.material)
						.map((k) => "material." + k),
				],
			};
		});
		expect(saved.version).toBe("7.1");
		expect(saved.keys).toEqual([]);
		// no SSR; only the 7.1 properties of SSAO and bloom are kept
		expect(saved.effectTypes).toEqual(["bloom", "ssao"]);
		expect(saved.ssao.radius).toBe(7);
		for (const key of [
			"excludeGems",
			"mode",
			"algorithm",
			"specularOcclusion",
		])
			expect(saved.ssao, key).not.toHaveProperty(key);
		expect(saved.bloom.intensity).toBe(0.7);
		for (const key of ["filter", "highlightsOnly", "backgroundBloom"])
			expect(saved.bloom, key).not.toHaveProperty(key);
	});

	test("a model with settings from before 7.2 keeps the old look", async ({
		page,
	}) => {
		await page.evaluate(async (ticket: string) => {
			const SDV: typeof ShapeDiverViewer = (<any>window).SDV;
			await SDV.createViewport({
				id: "myViewport",
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
			});
			const session = await SDV.createSession({
				id: "mySession",
				ticket,
				modelViewUrl: "https://sdeuc1.eu-central-1.shapediver.com",
			});
			if (!session.hasStoredSettings)
				throw new Error("The test model has no stored settings.");
		}, shelfTicket);
		const options = await page.evaluate(readOptions);
		expect(options).toMatchObject(OLD_LOOK);
		expect(options.aoExcludeGems).not.toContain(true);
		expect(await page.evaluate(readMaximumRenderingSize)).toEqual({
			width: 1920,
			height: 1080,
		});
	});
});
