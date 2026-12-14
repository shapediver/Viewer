import * as SDV from "@shapediver/viewer";
import {
	CONTROLS,
	type IPreset,
	isEnvironmentMapUrl,
	readState,
	type State,
	type Value,
	writeState,
} from "./options";
import {createPanel, type IPanel, PANEL_WIDTH} from "./panel";
(<any>window).SDV = SDV;

/**
 * Jewelry ring example: a ring with gem and polished metal materials,
 * set up to match a reference jewelry render.
 *
 * Scene setup:
 * - environment (scene and gems): one high-contrast .hdr, intensity 1
 *   (gems 1.2)
 * - metal: polished yellow gold, color #fec07a, roughness 0, metalness 1
 * - diamonds: IOR 2.42, dispersion (rIndexDelta) 0.01, white, no absorption
 * - camera: fov 25, white background
 *
 * Settings panel: every jewelry rendering option can be switched on the
 * running viewer, and four presets set all of them at once (`options.ts`).
 * The state is mirrored in the URL: `?preset=<old|reference|realistic|best>`
 * plus one parameter per control that differs from the preset, named by the
 * control's id (`?gemTracing=sphere`). Without parameters the page shows the
 * "Reference matching" preset.
 *
 * `?sceneEnv=` and `?gemEnv=` select another environment: a preset name or
 * the URL of a .hdr file. The geometry backend refuses to proxy some hosts
 * (status 400), so the session downloads textures directly.
 *
 * The panel is hidden with `?panel=0`, and for the comparison shots
 * (`?shot=<name>`) unless `?panel=1` is given, so that captures of the
 * canvas keep their size.
 */
const urlParameters = new URLSearchParams(location.search);
const environmentMap = (name: Value): string => {
	const text = String(name);
	if (isEnvironmentMapUrl(text)) return text;
	return text in SDV.ENVIRONMENT_MAP
		? SDV.ENVIRONMENT_MAP[text as keyof typeof SDV.ENVIRONMENT_MAP]
		: SDV.ENVIRONMENT_MAP.DEFAULT_STUDIO;
};
// the values of all controls: a preset and the URL parameters on top
const initial = readState(urlParameters);
const state: State = initial.state;
let preset: IPreset = initial.preset;
// `?late=1` applies the materials after the first render instead of before
const LATE = urlParameters.get("late") === "1";
const SHOT = urlParameters.get("shot") ?? "";
const PANEL =
	urlParameters.get("panel") === "1" ||
	(urlParameters.get("panel") !== "0" && SHOT === "");

// material names of the model: headstone, sidestones, shankcenter, shankside
const GEM_MATERIAL_NAMES = /stone|diamond|gem/i;
const METAL_MATERIAL_NAMES = /shank|metal|gold|prong/i;

const SHOTS: {
	[key: string]: {target: number[]; direction: number[]; distance: number};
} = {
	// the default view of the reference
	front: {target: [0, 0, 0], direction: [0, 0, 1], distance: 3.56},
	quarter: {target: [0, 0, 0], direction: [0.55, 0.35, 0.75], distance: 3.56},
	back: {target: [0, 0, 0], direction: [-0.6, 0.25, -0.75], distance: 3.56},
	top: {target: [0, 0.2, 0], direction: [0, 1, 0.15], distance: 2.6},
	// the head stone, seen from above
	head: {target: [0, 0.43, 0], direction: [0, 0.8, 0.6], distance: 1},
	// polished metal next to the side stones
	side: {target: [0.25, 0.25, 0], direction: [0.5, 0.3, 1], distance: 1.2},
};

const createMetalMaterial = () =>
	new SDV.MaterialStandardData({
		color: "#fec07a",
		roughness: 0,
		metalness: 1,
		// unset means that the material receives the reflections
		...(state.metalReceiveSsr
			? {}
			: {receiveScreenSpaceReflections: false}),
	});

const createGemMaterial = () =>
	new SDV.MaterialGemData({
		envMap: environmentMap(state.gemEnv),
		refractionIndex: 2.42,
		impurityMap: undefined,
		impurityScale: 0,
		colorTransferBegin: "#ffffff",
		colorTransferEnd: "#ffffff",
		// Legacy: the viewer offsets 1 / IOR per channel by dispersion * 0.025. The
		// reference offsets the IOR itself by 0.01, which is about 0.0017 on
		// 1 / IOR at an IOR of 2.42.
		// Physical dispersion: dispersion is n(G line) - n(B line), 0.044 for diamond.
		dispersion: state.gemDispersion as number,
		tracingDepth: 5,
		tracingOpacity: 1,
		// the material default (1): no contrast step, like the reference (SS-10706)
		contrast: state.gemContrast as number,
		// absorption inside the stone; distance 0 turns it off
		...((state.gemAttenuationDistance as number) > 0
			? {
					attenuationColor: state.gemAttenuationColor as string,
					attenuationDistance: state.gemAttenuationDistance as number,
				}
			: {}),
	});

/**
 * How the controls with the target "viewport" reach the viewer. They are
 * applied in the order of the controls.
 */
const VIEWPORT_SETTERS: {
	[id: string]: (viewport: SDV.IViewportApi, value: Value) => void;
} = {
	// the prefiltering is set before the map, so that the map is filtered once
	envFiltering: (v, value) =>
		(v.environmentMapFiltering = value as SDV.ENVIRONMENT_MAP_FILTERING),
	sceneEnv: (v, value) => (v.environmentMap = environmentMap(value)),
	envPbrMode: (v, value) =>
		(v.environmentMapPbrMode = value as SDV.ENVIRONMENT_MAP_PBR_MODE),
	// custom .hdr maps in the orientation of three.js and other tools
	envOrientation: (v, value) =>
		(v.environmentMapOrientation =
			value as SDV.ENVIRONMENT_MAP_ORIENTATION),
	// the same reflection term as the reference renderer for polished metal
	envAnalyticDfg: (v, value) =>
		(v.environmentMapAnalyticDfg = value as boolean),
	// the same reflection-vector bend as the reference renderer (roughness²)
	envSquaredRoughnessBend: (v, value) =>
		(v.environmentMapSquaredRoughnessBend = value as boolean),
	gemTracing: (v, value) =>
		(v.gemTracing = value as SDV.IViewportApi["gemTracing"]),
	gemNormalMapResolution: (v, value) =>
		(v.gemNormalMapResolution =
			value as SDV.IViewportApi["gemNormalMapResolution"]),
	gemExitRefraction: (v, value) =>
		(v.gemExitRefraction = value as SDV.IViewportApi["gemExitRefraction"]),
	gemEnvironmentMapLookup: (v, value) =>
		(v.gemEnvironmentMapLookup =
			value as SDV.IViewportApi["gemEnvironmentMapLookup"]),
	gemExitPointSearch: (v, value) =>
		(v.gemExitPointSearch =
			value as SDV.IViewportApi["gemExitPointSearch"]),
	physicalDispersion: (v, value) =>
		(v.physicalGemDispersion = value as boolean),
	gemDispersionMode: (v, value) =>
		(v.gemDispersionMode = value as SDV.IViewportApi["gemDispersionMode"]),
	physicalFresnel: (v, value) => (v.physicalGemFresnel = value as boolean),
	gemInternalLight: (v, value) =>
		(v.gemInternalLight = value as SDV.IViewportApi["gemInternalLight"]),
	gemLighting: (v, value) =>
		(v.gemLighting = value as SDV.IViewportApi["gemLighting"]),
	// SS-10512: the opaque scene behind the stones, refracted in screen space
	gemSceneRefraction: (v, value) => (v.gemSceneRefraction = value as boolean),
	gemIntensity: (v, value) =>
		(v.gemEnvironmentMapIntensity = value as number),
	gemClampColor: (v, value) => (v.gemClampColor = value as boolean),
	hdr: (v, value) => (v.postProcessing.hdr = value as boolean),
	toneMapping: (v, value) => (v.toneMapping = value as SDV.TONE_MAPPING),
	toneMappingExposure: (v, value) =>
		(v.toneMappingExposure = value as number),
	// the reference refines the still image over many frames: smoother
	// edges, facets and highlights
	accumulation: (v, value) => (v.accumulationFrames = value as number),
	accumulationMobile: (v, value) =>
		(v.accumulationFramesMobile = value as number),
	// "hdr" averages those frames before bloom and tone mapping
	accumulationMode: (v, value) =>
		(v.accumulationMode = value as SDV.IViewportApi["accumulationMode"]),
	// SMAA also on the averaged still image (the reference has no
	// anti-aliasing pass there)
	aaOnAccumulation: (v, value) =>
		(v.postProcessing.antiAliasingOnAccumulation = value as boolean),
	// moving frames blended with the reprojected previous frame
	temporalAA: (v, value) =>
		(v.postProcessing.temporalAntiAliasing = value as boolean),
	aaTechnique: (v, value) =>
		(v.postProcessing.antiAliasingTechnique =
			value as SDV.ANTI_ALIASING_TECHNIQUE),
	aaTechniqueMobile: (v, value) =>
		(v.postProcessing.antiAliasingTechniqueMobile =
			value as SDV.ANTI_ALIASING_TECHNIQUE),
	// moving frames drawn at a fraction of the pixels (SS-10762)
	renderScale: (v, value) => (v.renderScaleWhileMoving = Number(value)),
	renderScaleFilter: (v, value) =>
		(v.renderScaleFilter = value as "bilinear" | "bicubic" | "sharp"),
	// the scale steps down while moving frames are slow (SS-10743)
	renderScaleMin: (v, value) => (v.renderScaleWhileMovingMin = Number(value)),
	// no six drawings in the first still frame (SS-10743, SS-10767)
	settleSpread: (v, value) =>
		(v.settleReflectionsOverFrames = value as boolean),
	// the damping ends at this many pixels per frame instead of coasting
	// about a second further below a pixel (SS-10743)
	dampingStopPixels: (v, value) => {
		if (v.camera) v.camera.dampingStopPixels = Number(value);
	},
	maxRenderingSize: (v, value) => {
		const [width, height] = String(value).split("x").map(Number);
		v.maximumRenderingSize = {width, height};
	},
};

(async () => {
	// The session is created before the viewport, so that the materials are
	// replaced before the geometry is converted for the first time.
	const session = await SDV.createSession({
		id: "mySession",
		ticket: "ff2d434cd0e8e47f83922bd268196900abbf6710523cf834b936a7ba5d0a5674847c74952ecf318088e5ff845b857eb88d24033d00fae25d5ab43ae23daf03386b4a928e6a4892b084d225a3ce5c5ec7a8a5e2a4651bef0a973604ce9c901e14f17e6c1ea9aac9-d581d7f0d70538922858d020e15b4087",
		modelViewUrl: "https://sdr8euc1.eu-central-1.shapediver.com",
		directTextureDownload: true,
	});

	// Metal whose material is replaced on the running viewer renders about one
	// level off from metal that had it at the first conversion. A change of
	// the panel therefore replaces only the materials of the stones; the one
	// metal option reloads the page.
	const applyMaterials = (node: SDV.ITreeNode, gems = true, metal = true) => {
		node.traverseData((d) => {
			if (!(d instanceof SDV.GeometryData)) return;
			const name = d.material?.name ?? "";
			if (GEM_MATERIAL_NAMES.test(name)) {
				if (!gems) return;
				d.material = createGemMaterial();
				d.material.name = name;
			} else if (METAL_MATERIAL_NAMES.test(name) && metal) {
				d.material = createMetalMaterial();
				d.material.name = name;
			}
		});
	};
	// `?late=1` replaces the materials after the viewport displayed the model
	if (!LATE) applyMaterials(session.node);

	const canvas = <HTMLCanvasElement>document.getElementById("canvas");
	// the panel takes its width from the canvas
	if (PANEL && canvas.parentElement)
		canvas.parentElement.style.width = `calc(100% - ${PANEL_WIDTH})`;

	const viewport = await SDV.createViewport({
		id: "myViewport",
		canvas,
		visibility: SDV.VISIBILITY_MODE.MANUAL,
	});

	// the materials are replaced again whenever the outputs are updated
	session.updateCallback = (newNode?: SDV.ITreeNode) => {
		if (!newNode) return;
		applyMaterials(newNode);
		newNode.updateVersion();
		viewport.update();
	};

	// The model stores effects of its own (an SSAO): they are replaced, so
	// that two ambient occlusions do not stack. The effects of this
	// example are the jewelry values of the 3.24 development preset: contact
	// darkening in crevices, screen-space reflections on the metal and a glow
	// on the brightest highlights.
	const applyEffects = () => {
		const effectTokens = viewport.postProcessing.getEffectTokens();
		for (const token in effectTokens)
			viewport.postProcessing.removeEffect(token);
		for (const type of ["ssao", "ssr", "bloom"]) {
			const controls = CONTROLS.filter((c) => c.effect?.[0] === type);
			const enabled = controls.find((c) => c.effect![1] === undefined);
			if (!enabled || !state[enabled.id]) continue;
			viewport.postProcessing.addEffect({
				type,
				properties: Object.fromEntries(
					controls
						.filter((c) => c.effect![1] !== undefined)
						.map((c) => [c.effect![1], state[c.id]]),
				),
			} as SDV.IPostProcessingEffectDefinition);
		}
	};

	/**
	 * Applies the values of the given controls to the running viewer: the
	 * viewport properties in the order of the controls, then new materials
	 * and new effects if one of their controls is among them.
	 */
	const apply = (ids: string[], initialSetup = false) => {
		const controls = CONTROLS.filter((c) => ids.includes(c.id));
		for (const id of Object.keys(VIEWPORT_SETTERS))
			if (ids.includes(id)) VIEWPORT_SETTERS[id](viewport, state[id]);
		// the materials of the first load are applied before the viewport exists
		if (!initialSetup && controls.some((c) => c.target === "materials")) {
			applyMaterials(session.node, true, false);
			session.node.updateVersion();
			viewport.updateNode(session.node);
		}
		// a switch of the HDR pipeline builds the effects again as well
		if (controls.some((c) => c.target === "effects" || c.id === "hdr"))
			applyEffects();
		if (!initialSetup) viewport.render();
	};

	// scene setup matching the reference
	viewport.environmentMapIntensity = 1;
	viewport.environmentMapAsBackground = false;
	// The background does not bloom (`backgroundBloom: false` in the preset).
	// The grey stays only because the reference's white background is tone
	// mapped to a light grey: ACES Filmic with exposure 1 maps white (1.0) to
	// 226 in sRGB. Our tone mapping leaves the background as it is, so set
	// that grey here.
	viewport.clearColor = "#e2e2e2";
	viewport.clearAlpha = 1;
	viewport.groundPlaneVisibility = false;
	viewport.gridVisibility = false;
	// tuned by eye towards the soft, faint ground shadow of the reference
	viewport.contactShadowVisibility = true;
	viewport.contactShadowBlur = 3.5;
	viewport.contactShadowDarkness = 1.5;
	viewport.contactShadowOpacity = 0.6;
	// No soft shadow fades in here, so the still image is refined right after
	// the camera stops instead of after the fade time.
	viewport.beautyRenderBlendingDuration = 0;
	// all rendering options: the values of the preset and the URL parameters
	apply(
		CONTROLS.map((c) => c.id),
		true,
	);

	if (viewport.camera?.type === SDV.CAMERA_TYPE.PERSPECTIVE)
		(<SDV.IPerspectiveCameraApi>viewport.camera).fov = 25;
	// the ring turns as far per mouse movement as in the reference
	if (viewport.camera) viewport.camera.rotationSpeed = 2;

	// Comparison shots, selected with `?shot=<name>` or the camera buttons of
	// the panel. They are defined relative to the bounding box of the ring
	// (r = right, u = up, a = along the ring axis towards the viewer, all in
	// multiples of the ring height), so that the same shot can be set up in
	// the reference scene.
	const setShot = async (name: string) => {
		const shot = SHOTS[name];
		const box = session.getOutputByName("ring")[0]?.node?.boundingBox;
		if (!shot || !box) {
			await viewport.camera?.zoomTo(undefined, {duration: 0});
			return;
		}
		const height = box.max[2] - box.min[2];
		const center = [0, 1, 2].map((i) => (box.min[i] + box.max[i]) / 2);
		// the model is z-up and its ring axis is the y-axis
		const toWorld = ([r, u, a]: number[]): [number, number, number] => [
			center[0] + r * height,
			center[1] - a * height,
			center[2] + u * height,
		];
		const length = Math.hypot(...shot.direction);
		await viewport.camera?.set(
			toWorld(
				shot.target.map(
					(t, i) => t + (shot.direction[i] / length) * shot.distance,
				),
			),
			toWorld(shot.target),
			{duration: 0},
		);
	};
	await setShot(SHOT);

	viewport.show = true;
	if (LATE) {
		viewport.render();
		applyMaterials(session.node);
		session.node.updateVersion();
		viewport.updateNode(session.node);
		viewport.render();
	}

	// the settings panel
	let panel: IPanel | undefined;
	/** Sets the given values, applies them and mirrors the state in the URL. */
	const setValues = (values: State, newPreset = preset) => {
		const ids = Object.keys(values).filter(
			(id) => id in state && state[id] !== values[id],
		);
		for (const id of ids) state[id] = values[id];
		preset = newPreset;
		const search = `?${writeState(state, preset, new URLSearchParams(location.search))}`;
		// options that cannot be switched cleanly on the running viewer
		if (CONTROLS.some((c) => c.reload && ids.includes(c.id))) {
			location.search = search;
			return;
		}
		if (ids.length > 0) apply(ids);
		history.replaceState(null, "", search);
		panel?.refresh(state, preset);
	};
	/** Sets all controls to a preset; the environment maps stay as they are. */
	const setPreset = (newPreset: IPreset) =>
		setValues(
			Object.fromEntries(
				CONTROLS.filter((c) => c.preset !== false).map((c) => [
					c.id,
					newPreset.values[c.id],
				]),
			),
			newPreset,
		);
	if (PANEL) {
		panel = createPanel({
			onChange: (id, value) =>
				setValues({
					[id]: value,
					// the dispersion of the stones is given in another scale
					...(id === "physicalDispersion"
						? {gemDispersion: value ? 0.044 : 0.07}
						: {}),
				}),
			onPreset: setPreset,
			onShot: async (shot) => {
				// the URL keeps the shot, and the panel with it
				const parameters = new URLSearchParams(location.search);
				if (shot in SHOTS) {
					parameters.set("shot", shot);
					parameters.set("panel", "1");
				} else {
					parameters.delete("shot");
				}
				history.replaceState(null, "", `?${parameters}`);
				await setShot(shot);
				// a camera that is set without an animation does not redraw
				viewport.render();
			},
			shots: ["default", ...Object.keys(SHOTS)],
		});
		panel.refresh(state, preset);
	}

	// read by capture.mjs; SDV lets capture scripts apply settings presets
	(<any>window).SDV = SDV;
	(<any>window).jewelryRing = {state, setValues, setPreset, setShot};
	(<any>window).exampleReady = true;
})();
