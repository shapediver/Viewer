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
	// not part of the old look: a missing value is true (SS-10875)
	smoothLines: true,
};

const NEW_LOOK = {
	// only the jewelry preset skips SMAA on the accumulated image (SS-10701)
	antiAliasingOnAccumulation: true,
	// only the jewelry preset filters moving frames over time (SS-10744)
	temporalAntiAliasing: false,
	temporalAntiAliasingMobile: false,
	// no preset leaves the effects out while the camera moves (SS-10553)
	ambientOcclusionWhileMoving: true,
	softShadowsWhileMoving: true,
	shadowFilter: "smooth",
	// only the jewelry preset renders the frames of a moving camera smaller (SS-10762)
	renderScaleWhileMoving: 1,
	renderScaleFilter: "bilinear",
	renderScaleWhileMovingMin: 1,
	settleReflectionsOverFrames: false,
	smoothLines: true,
	environmentMapPbrMode: "modern",
	environmentMapOrientation: "threejs",
	// only the jewelry preset uses the analytic DFG
	environmentMapAnalyticDfg: false,
	// only the jewelry preset uses the Gaussian prefiltering (SS-10626)
	environmentMapFiltering: "ggx",
	// only the jewelry preset uses the roughness² bend (SS-10627)
	environmentMapSquaredRoughnessBend: false,
	physicalGemDispersion: true,
	physicalGemFresnel: true,
	// only the jewelry preset bends the rays leaving a gem physically (SS-10704)
	gemExitRefraction: "legacy",
	// the mirrored environment lookup is an option (SS-10718)
	gemEnvironmentMapLookup: "metal",
	// only the jewelry preset reads the exit facet again at the hit point (SS-10719)
	gemExitPointSearch: "legacy",
	// only the jewelry preset splits the colours at the exit (SS-10720)
	gemDispersionMode: "path",
	// only the jewelry preset uses the lossy inner light model (SS-10705)
	gemInternalLight: "legacy",
	gemLighting: "environment",
	// showing the scene behind a stone is an option (SS-10512)
	gemSceneRefraction: false,
	gemEnvironmentMapIntensity: 1.2,
	// no preset sets a gem environment map
	gemEnvironmentMap: null,
	gemEnvironmentMapIsUndefined: true,
	gemEnvironmentMapRotation: [0, 0, 0, 1],
	gemClampColor: false,
	gemTracing: "facets",
	gemNormalMapResolution: 512,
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
		if (settings.settings_version !== "7.2")
			throw new Error("The default settings are not version 7.2.");
		// TODO: drop once the @shapediver/viewer.settings pin includes settings 7.2,
		// the pinned version only validates up to 7.1 and keeps the 7.2 fields.
		settings.settings_version = "7.1";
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

	test("the default preset has the new look", async ({page}) => {
		await applyPreset(page, "default");
		expect(await page.evaluate(readOptions)).toEqual({
			...NEW_LOOK,
			hdr: true,
			toneMapping: "aces_filmic",
			// only the jewelry preset accumulates frames (SS-10508)
			accumulationFrames: 0,
			accumulationFramesMobile: 0,
			// only the jewelry preset averages in HDR (SS-10607)
			accumulationMode: "display",
			aoExcludeGems: [true],
			bloom: [],
			ssr: [],
		});
		expect(await page.evaluate(readMaximumRenderingSize)).toEqual({
			width: 2560,
			height: 1440,
		});
	});

	test("the jewelry preset has the new look", async ({page}) => {
		await applyPreset(page, "jewelry");
		expect(await page.evaluate(readOptions)).toEqual({
			...NEW_LOOK,
			environmentMapAnalyticDfg: true,
			environmentMapFiltering: "gaussian",
			environmentMapSquaredRoughnessBend: true,
			// rays leave the stones by Snell's law (SS-10704)
			gemExitRefraction: "physical",
			// the stones show the environment mirrored (SS-10718)
			gemEnvironmentMapLookup: "mirrored",
			// the exit facet is read again at the hit point (SS-10719)
			gemExitPointSearch: "reference",
			// the colours split only where light leaves the stone (SS-10720)
			gemDispersionMode: "exit",
			// light inside gems is lost at every bounce (SS-10705)
			gemInternalLight: "lossy",
			hdr: true,
			antiAliasingOnAccumulation: false,
			// not on mobile devices (SS-10744)
			temporalAntiAliasing: true,
			temporalAntiAliasingMobile: false,
			toneMapping: "aces_filmic",
			accumulationFrames: 32,
			accumulationFramesMobile: 8,
			accumulationMode: "hdr",
			// frames of a moving camera at 0.7 of the pixels (SS-10762)
			renderScaleWhileMoving: 0.7,
			renderScaleFilter: "sharp",
			// SS-10743, SS-10767
			renderScaleWhileMovingMin: 0.5,
			settleReflectionsOverFrames: true,
			aoExcludeGems: [true],
			// the bloom algorithm of the reference renderer (SS-10655)
			bloom: [
				{
					highlightsOnly: true,
					backgroundBloom: false,
					filter: "dualFilter",
				},
			],
			// on desktop only
			ssr: [
				{
					enableOnMobile: false,
					compositing: "specular",
					refineHits: false,
					tracer: "screen",
					distance: 5,
					thickness: 0.625,
				},
			],
		});
		// SSAO inside the shading, darkening the reflections by the AO itself
		// (SS-10601), so polished metal keeps its highlights; denoise radius 6
		// instead of the engine's 12 (SS-10702)
		expect(
			await page.evaluate(() =>
				(<typeof ShapeDiverViewer>(<any>window).SDV).viewports[
					"myViewport"
				].postProcessing
					.getPostProcessingEffectsArray()
					.filter((e) => e.type === "ssao" || e.type === "hbao")
					.map((e) => {
						const p = <Record<string, unknown>>e.properties;
						return [
							e.type,
							p.mode,
							p.specularOcclusion,
							p.algorithm,
							p.radius,
						];
					}),
			),
		).toEqual([["ssao", "shading", "physical", "sao", 6]]);
		expect(await page.evaluate(readMaximumRenderingSize)).toEqual({
			width: 2560,
			height: 1440,
		});
	});

	test("a viewport without a session keeps the old look", async ({page}) => {
		await page.evaluate(async () => {
			const SDV: typeof ShapeDiverViewer = (<any>window).SDV;
			await SDV.createViewport({
				id: "myViewport",
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
			});
		});
		expect(await page.evaluate(readOptions)).toMatchObject(OLD_LOOK);
		expect(await page.evaluate(readMaximumRenderingSize)).toEqual({
			width: 1920,
			height: 1080,
		});
	});

	test("ambientOcclusionWhileMoving, softShadowsWhileMoving, shadowFilter and smoothLines survive saving and applying the settings", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const SDV: typeof ShapeDiverViewer = (<any>window).SDV;
			const source = await SDV.createViewport({
				id: "source",
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
			});
			source.ambientOcclusionWhileMoving = false;
			source.softShadowsWhileMoving = false;
			source.shadowFilter = "hard";
			source.renderScaleWhileMoving = 0.5;
			source.renderScaleFilter = "bicubic";
			source.smoothLines = false;
			source.postProcessing.antiAliasingOnAccumulation = false;
			source.postProcessing.temporalAntiAliasing = true;
			source.postProcessing.temporalAntiAliasingMobile = true;
			const settings: any = source.getViewportSettings();
			const stored = {
				ambientOcclusionWhileMoving:
					settings.rendering.ambientOcclusionWhileMoving,
				softShadowsWhileMoving:
					settings.rendering.softShadowsWhileMoving,
				shadowFilter: settings.rendering.shadowFilter,
				renderScaleWhileMoving:
					settings.rendering.renderScaleWhileMoving,
				renderScaleFilter: settings.rendering.renderScaleFilter,
				smoothLines: settings.rendering.smoothLines,
				antiAliasingOnAccumulation:
					settings.postprocessing.antiAliasingOnAccumulation,
				temporalAntiAliasing:
					settings.postprocessing.temporalAntiAliasing,
				temporalAntiAliasingMobile:
					settings.postprocessing.temporalAntiAliasingMobile,
			};
			await source.close();
			const target = await SDV.createViewport({
				id: "myViewport",
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
			});
			// TODO: drop once the @shapediver/viewer.settings pin includes settings 7.2
			settings.settings_version = "7.1";
			await target.applyViewportSettings(settings, {
				ar: true,
				camera: true,
				environment: true,
				general: true,
				light: true,
				postprocessing: true,
				scene: true,
			});
			return {
				stored,
				applied: {
					ambientOcclusionWhileMoving:
						target.ambientOcclusionWhileMoving,
					softShadowsWhileMoving: target.softShadowsWhileMoving,
					shadowFilter: target.shadowFilter,
					renderScaleWhileMoving: target.renderScaleWhileMoving,
					renderScaleFilter: target.renderScaleFilter,
					smoothLines: target.smoothLines,
					antiAliasingOnAccumulation:
						target.postProcessing.antiAliasingOnAccumulation,
					temporalAntiAliasing:
						target.postProcessing.temporalAntiAliasing,
					temporalAntiAliasingMobile:
						target.postProcessing.temporalAntiAliasingMobile,
				},
			};
		});
		const off = {
			ambientOcclusionWhileMoving: false,
			softShadowsWhileMoving: false,
			shadowFilter: "hard",
			renderScaleWhileMoving: 0.5,
			renderScaleFilter: "bicubic",
			smoothLines: false,
			antiAliasingOnAccumulation: false,
			temporalAntiAliasing: true,
			temporalAntiAliasingMobile: true,
		};
		expect(result).toEqual({stored: off, applied: off});
	});

	test("applying settings without smoothLines turns it on", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const SDV: typeof ShapeDiverViewer = (<any>window).SDV;
			const source = await SDV.createViewport({
				id: "source",
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
			});
			const settings: any = source.getViewportSettings();
			delete settings.rendering.smoothLines;
			await source.close();
			const target = await SDV.createViewport({
				id: "myViewport",
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
			});
			target.smoothLines = false;
			// TODO: drop once the @shapediver/viewer.settings pin includes settings 7.2
			settings.settings_version = "7.1";
			await target.applyViewportSettings(settings, {
				ar: true,
				camera: true,
				environment: true,
				general: true,
				light: true,
				postprocessing: true,
				scene: true,
			});
			return target.smoothLines;
		});
		// a missing value means true
		expect(result).toBe(true);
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
