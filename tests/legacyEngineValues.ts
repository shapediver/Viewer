import type {Page} from "@playwright/test";

/**
 * SS-10903: a viewport that gets no settings starts with the values of the
 * default settings. The performance tests keep the values the engine had
 * before, so their counts and baselines stay the same. This is the one
 * source of those values.
 *
 * Runs in the page. It must not reference anything outside its own body, so
 * it can be sent to the page as text (`installLegacyEngineValues`).
 *
 * Call it right after `createViewport`, before the test's own assignments
 * (they must win) and before content. The grid and the ground plane are
 * created by their setters, where the engine used to create them on the
 * first scene bounds. So they are only switched on when `options` asks for
 * them (`grid`, `groundPlane`; default off). The contact shadow stays off
 * and creates nothing.
 */
export function applyLegacyEngineValues(
	viewport: any,
	options: {grid?: boolean; groundPlane?: boolean} = {},
) {
	viewport.toneMapping = "none";
	viewport.clearColor = "#ffffff";
	viewport.environmentMapPbrMode = "legacy";
	viewport.environmentMapOrientation = "legacy";
	// the cap of a desktop viewport; a mobile one keeps 1920x1080
	const size = viewport.maximumRenderingSize;
	if (size.width === 2560 && size.height === 1440)
		viewport.maximumRenderingSize = {width: 1920, height: 1080};
	viewport.physicalGemDispersion = false;
	viewport.physicalGemFresnel = false;
	viewport.gemLighting = "all";
	viewport.gemEnvironmentMapIntensity = 1;
	viewport.gemClampColor = true;
	viewport.gemTracing = "sphere";
	viewport.gemNormalMapResolution = 1024;
	viewport.groundPlaneColor = "#d3d3d3ff";
	viewport.contactShadowDarkness = 2.5;
	viewport.contactShadowVisibility = false;
	viewport.gridVisibility = options.grid === true;
	viewport.groundPlaneVisibility = options.groundPlane === true;
}

/**
 * Makes `applyLegacyEngineValues` available in the page as
 * `window.__applyLegacyEngineValues(viewport, options)`. Call it once per
 * page load, next to the other installers.
 */
export async function installLegacyEngineValues(page: Page) {
	await page.evaluate((source) => {
		(window as any).__applyLegacyEngineValues = (0, eval)(`(${source})`);
	}, applyLegacyEngineValues.toString());
}
