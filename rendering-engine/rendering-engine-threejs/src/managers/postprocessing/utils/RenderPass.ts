/**
 * A pass that renders a given scene into the input buffer or to screen.
 *
 * This pass uses a {@link ClearPass} to clear the target buffer.
 */

import {ClearPass, OverrideMaterialManager, Pass} from "postprocessing";
import {
	Camera,
	Material,
	Mesh,
	Scene,
	WebGLRenderer,
	WebGLRenderTarget,
} from "three";
import {
	getRenderDepth,
	setVisibleDuringRender,
} from "../../../objects/SDObject";
import {
	type SceneCacheChannel,
	SceneCacheGuard,
	sceneOwner,
} from "../../sceneTree/SceneCacheGuard";
import {
	buildNormalPassList,
	isListStale,
	type NormalPassList,
} from "./NormalPassList";

/** The channels of the scene state that change what the normal pass draws. */
const WATCHED_CHANNELS: readonly SceneCacheChannel[] = [
	"geometry",
	"material",
	"visibility",
	"structure",
	"environmentGeometry",
	"materialSettings",
	"rendererType",
	"postProcessing",
	"drawSet",
];

export class RenderPass extends Pass {
	clearPass: ClearPass;
	overrideMaterialManager: OverrideMaterialManager | null;
	ignoreBackground: boolean;
	skipShadowMapUpdate: boolean;
	selection: any;

	/**
	 * Reuse the list of what this pass draws while the scene does not change
	 * (SS-10620). `false` walks the scene in every frame, which gives the
	 * reference picture for tests.
	 *
	 * @internal
	 */
	reuseList = true;
	/** The pass also draws the gem mask, so the list holds the gem lists. */
	collectGems = false;
	/** Objects entered by the walk that built the list in the last render; 0 when it was reused. */
	walkVisits = 0;
	/** List builds since creation: scene changes, dynamic frames and stale lists. */
	listBuilds = 0;
	/** Times the render-list check found the list stale and the pass drew again. */
	staleDetected = 0;
	/** The number of objects the last list hides or swaps. */
	get listLength(): number {
		const list = this._list;
		return list ? list.excluded.length + list.swap.length : 0;
	}

	private _list: NormalPassList | null = null;
	private _guard: SceneCacheGuard | null | undefined;
	private _guardScene: Scene | null = null;
	/** The list of the render that runs now, for the gem mask that follows it. */
	private _frameList: NormalPassList | null = null;
	private _frameReused = false;
	private _inputBuffer: WebGLRenderTarget | null = null;
	private _cloneSet: Set<Material> | null = null;
	private _cloneSource: Material[] | null = null;

	/**
	 * Constructs a new render pass.
	 *
	 * @param {Scene} scene - The scene to render.
	 * @param {Camera} camera - The camera to use to render the scene.
	 * @param {Material} [overrideMaterial=null] - An override material.
	 */

	constructor(
		scene: Scene,
		camera: Camera,
		overrideMaterial: Material | null = null,
	) {
		super("RenderPass", scene, camera);

		this.needsSwap = false;

		/**
		 * A clear pass.
		 *
		 * @type {ClearPass}
		 * @readonly
		 */

		this.clearPass = new ClearPass();

		/**
		 * An override material manager.
		 *
		 * @type {OverrideMaterialManager}
		 * @private
		 */

		this.overrideMaterialManager =
			overrideMaterial === null
				? null
				: new OverrideMaterialManager(overrideMaterial);

		/**
		 * Indicates whether the scene background should be ignored.
		 *
		 * @type {Boolean}
		 */

		this.ignoreBackground = false;

		/**
		 * Indicates whether the shadow map auto update should be skipped.
		 *
		 * @type {Boolean}
		 */

		this.skipShadowMapUpdate = false;

		/**
		 * A selection of objects to render.
		 *
		 * @type {Selection}
		 * @readonly
		 */

		this.selection = null;
	}

	set mainScene(value: Scene) {
		this.scene = value;
	}

	set mainCamera(value: Camera) {
		this.camera = value;
	}

	get renderToScreen() {
		return super.renderToScreen;
	}

	set renderToScreen(value) {
		super.renderToScreen = value;
		this.clearPass.renderToScreen = value;
	}

	/**
	 * The current override material.
	 *
	 * @type {Material}
	 */

	get overrideMaterial() {
		const manager = this.overrideMaterialManager;
		return manager !== null ? (manager as any).material : null;
	}

	set overrideMaterial(value) {
		const manager = this.overrideMaterialManager;

		if (value !== null) {
			if (manager !== null) {
				manager.setMaterial(value);
			} else {
				this.overrideMaterialManager = new OverrideMaterialManager(
					value,
				);
			}
		} else if (manager !== null) {
			manager.dispose();
			this.overrideMaterialManager = null;
		}
	}

	/**
	 * Returns the current override material.
	 *
	 * @deprecated Use overrideMaterial instead.
	 * @return {Material} The material.
	 */

	getOverrideMaterial(): Material {
		return this.overrideMaterial;
	}

	/**
	 * Sets the override material.
	 *
	 * @deprecated Use overrideMaterial instead.
	 * @return {Material} value - The material.
	 */

	setOverrideMaterial(value: any) {
		this.overrideMaterial = value;
	}

	/**
	 * Indicates whether the target buffer should be cleared before rendering.
	 *
	 * @type {Boolean}
	 * @deprecated Use clearPass.enabled instead.
	 */

	get clear() {
		return this.clearPass.enabled;
	}

	set clear(value) {
		this.clearPass.enabled = value;
	}

	/**
	 * Returns the selection. Default is `null` (no restriction).
	 *
	 * @deprecated Use selection instead.
	 * @return {Selection} The selection.
	 */

	getSelection(): Selection {
		return this.selection;
	}

	/**
	 * Sets the selection. Set to `null` to disable.
	 *
	 * @deprecated Use selection instead.
	 * @param {Selection} value - The selection.
	 */

	setSelection(value: Selection) {
		this.selection = value;
	}

	/**
	 * Indicates whether the scene background is disabled.
	 *
	 * @deprecated Use ignoreBackground instead.
	 * @return {Boolean} Whether the scene background is disabled.
	 */

	isBackgroundDisabled(): boolean {
		return this.ignoreBackground;
	}

	/**
	 * Enables or disables the scene background.
	 *
	 * @deprecated Use ignoreBackground instead.
	 * @param {Boolean} value - Whether the scene background should be disabled.
	 */

	setBackgroundDisabled(value: boolean) {
		this.ignoreBackground = value;
	}

	/**
	 * Indicates whether the shadow map auto update is disabled.
	 *
	 * @deprecated Use skipShadowMapUpdate instead.
	 * @return {Boolean} Whether the shadow map update is disabled.
	 */

	isShadowMapDisabled(): boolean {
		return this.skipShadowMapUpdate;
	}

	/**
	 * Enables or disables the shadow map auto update.
	 *
	 * @deprecated Use skipShadowMapUpdate instead.
	 * @param {Boolean} value - Whether the shadow map auto update should be disabled.
	 */

	setShadowMapDisabled(value: boolean) {
		this.skipShadowMapUpdate = value;
	}

	/**
	 * Returns the clear pass.
	 *
	 * @deprecated Use clearPass.enabled instead.
	 * @return {ClearPass} The clear pass.
	 */

	getClearPass(): ClearPass {
		return this.clearPass;
	}

	/**
	 * Renders the scene.
	 *
	 * @param {WebGLRenderer} renderer - The renderer.
	 * @param {WebGLRenderTarget} inputBuffer - A frame buffer that contains the result of the previous pass.
	 * @param {WebGLRenderTarget} outputBuffer - A frame buffer that serves as the output render target unless this pass renders to screen.
	 * @param {Number} [deltaTime] - The time between the last frame and the current one in seconds.
	 * @param {Boolean} [stencilTest] - Indicates whether a stencil mask is active.
	 */

	render(
		renderer: WebGLRenderer,
		inputBuffer: WebGLRenderTarget,
		outputBuffer: WebGLRenderTarget,
		deltaTime: number,
		stencilTest: boolean,
	) {
		this.walkVisits = 0;
		this._frameList = this.acquireList();
		this._inputBuffer = inputBuffer;

		// A drawn object that is not in the list (added without a signal)
		// is found after the draw: build the list again and draw again.
		if (this.drawWithState(renderer, true)) {
			this.staleDetected++;
			this.buildList(this._frameList!.cut);
			this.drawWithState(renderer, false);
		}
		if (!this.collectGems) this._frameList = null;
	}

	/** {@link drawFrame} with the camera layer, background and shadow map settings of this pass. */
	private drawWithState(renderer: WebGLRenderer, check: boolean): boolean {
		const scene = this.scene;
		const camera = this.camera;
		const selection = this.selection;
		const mask = camera.layers.mask;
		const background = scene.background;
		const shadowMapAutoUpdate = renderer.shadowMap.autoUpdate;

		if (selection !== null) {
			camera.layers.set(selection.getLayer());
		}

		if (this.skipShadowMapUpdate) {
			renderer.shadowMap.autoUpdate = false;
		}

		if (
			this.ignoreBackground ||
			this.clearPass.overrideClearColor !== null
		) {
			scene.background = null;
		}

		try {
			return this.drawFrame(renderer, check);
		} finally {
			// Restore original values.
			camera.layers.mask = mask;
			scene.background = background;
			renderer.shadowMap.autoUpdate = shadowMapAutoUpdate;
		}
	}

	/**
	 * The list of what this pass draws: reused while the scene does not
	 * change, built by one walk otherwise.
	 */
	private acquireList(): NormalPassList {
		const scene = this.scene;
		const owner = sceneOwner(scene);
		const cut = owner?.renderListCut ?? false;
		this._frameReused = false;

		if (this.reuseList && owner && getRenderDepth() === 0) {
			if (this._guardScene !== scene) {
				this._guardScene = scene;
				this._guard = SceneCacheGuard.forScene(scene, WATCHED_CHANNELS);
			}
			const list = this._list;
			if (
				list &&
				this._guard?.isValid() &&
				list.cacheable &&
				list.cut === cut &&
				(list.withGems || !this.collectGems) &&
				!isListStale(list)
			) {
				this._frameReused = true;
				return list;
			}
		}

		return this.buildList(cut);
	}

	private buildList(cut: boolean): NormalPassList {
		const {list, visits} = buildNormalPassList(
			this.scene,
			cut,
			this.collectGems,
		);
		this.walkVisits = visits;
		this.listBuilds++;
		this._list = list;
		this._frameList = list;
		this._frameReused = false;
		// a scene that is not owned by the Viewer has no guard: never reused
		this._guard?.markBuilt();
		return list;
	}

	/**
	 * Clear the target, hide what the normal pass leaves out, draw the
	 * swapped scene and restore everything.
	 *
	 * @param check look for a drawn object that the list does not hold
	 * @returns whether such an object was found
	 */
	private drawFrame(renderer: WebGLRenderer, check: boolean): boolean {
		const manager = this.overrideMaterialManager;
		const scene = this.scene;
		const camera = this.camera;
		const list = this._frameList!;
		const reused = this._frameReused;
		const excluded = list.excluded;
		const workaround = OverrideMaterialManager.workaroundEnabled;
		const inputBuffer = this._inputBuffer!;

		if (this.clearPass.enabled) {
			this.clearPass.render(renderer, inputBuffer, inputBuffer);
		}
		renderer.setRenderTarget(this.renderToScreen ? null : inputBuffer);

		for (let i = 0; i < excluded.length; i++)
			setVisibleDuringRender(excluded[i], false);
		try {
			if (manager === null) {
				renderer.render(scene, camera);
			} else if (workaround) {
				const shadowMapEnabled = renderer.shadowMap.enabled;
				renderer.shadowMap.enabled = false;
				try {
					const swap = list.swap;
					// the override material manager's own swap, without its walk
					const m = manager as any;
					m.meshCount = 0;
					for (let i = 0; i < swap.length; i++)
						m.replaceMaterial(swap[i]);
					renderer.render(scene, camera);
				} finally {
					const originals = (manager as any).originalMaterials as Map<
						Mesh,
						Material | Material[]
					>;
					for (const entry of originals) entry[0].material = entry[1];
					originals.clear();
					renderer.shadowMap.enabled = shadowMapEnabled;
				}
			} else {
				(<any>manager).render(renderer, scene, camera);
			}
		} finally {
			for (let i = 0; i < excluded.length; i++)
				setVisibleDuringRender(excluded[i], true);
		}

		return (
			check &&
			reused &&
			manager !== null &&
			workaround &&
			this.hasForeignItem(renderer, manager)
		);
	}

	/** An item of the last render list of the scene that carries none of the normal materials. */
	private hasForeignItem(
		renderer: WebGLRenderer,
		manager: OverrideMaterialManager,
	): boolean {
		const lists = (renderer as any).renderLists;
		if (!lists) return false;
		const renderList = lists.get(this.scene, 0);
		const m = manager as any;
		if (this._cloneSource !== m.materials) {
			this._cloneSource = m.materials;
			this._cloneSet = new Set<Material>([
				...m.materials,
				...m.materialsBackSide,
				...m.materialsDoubleSide,
				...m.materialsFlatShaded,
				...m.materialsFlatShadedBackSide,
				...m.materialsFlatShadedDoubleSide,
			]);
		}
		const clones = this._cloneSet!;
		for (const items of [
			renderList.opaque,
			renderList.transmissive,
			renderList.transparent,
		]) {
			for (let i = 0; i < items.length; i++) {
				const item = items[i];
				if (item.object.isSprite) continue;
				if (!clones.has(item.material)) return true;
			}
		}
		return false;
	}

	/**
	 * The meshes the next draw swaps, each with the override material it
	 * gets, and the gems of the mask (with `withGems`), for a compile before
	 * the first frame (SS-10519). Walks the scene itself: the list of the
	 * frames and its counters stay as they are. Null without the material
	 * swap of the workaround: the draw then uses `scene.overrideMaterial`,
	 * which `renderer.compile` does not see.
	 */
	overrideDraws(
		withGems: boolean,
	): {meshes: Map<Mesh, Material>; gems: Set<Mesh>} | null {
		const manager = this.overrideMaterialManager;
		if (manager === null || !OverrideMaterialManager.workaroundEnabled)
			return null;
		const cut = sceneOwner(this.scene)?.renderListCut ?? false;
		const {list} = buildNormalPassList(this.scene, cut, withGems);
		const meshes = new Map<Mesh, Material>();
		// the override material manager's own choice of the material
		const m = manager as any;
		const originals = m.originalMaterials as Map<
			Mesh,
			Material | Material[]
		>;
		try {
			for (const mesh of list.swap) {
				m.replaceMaterial(mesh);
				meshes.set(mesh, mesh.material as Material);
			}
		} finally {
			for (const entry of originals) entry[0].material = entry[1];
			originals.clear();
		}
		return {meshes, gems: new Set(list.gems)};
	}

	/** Whether the list of this pass holds gems; {@link renderGemMask} uses the same list. */
	hasGems(): boolean {
		this._frameList ??= this.acquireList();
		if (this._frameList.gems.length > 0) return true;
		// no gem mask follows that would drop the list of this frame
		this._frameList = null;
		return false;
	}

	/**
	 * Marks the pixels covered by gems with the given material, from the
	 * list of this pass. Call right after {@link render}.
	 *
	 * @returns whether the scene has gems, so the draw ran
	 */
	renderGemMask(
		renderer: WebGLRenderer,
		maskMaterial: Material,
		renderTarget: WebGLRenderTarget,
	): boolean {
		this._frameList ??= this.acquireList();
		let drew = false;
		for (let attempt = 0; attempt < 2; attempt++) {
			const list = this._frameList;
			if (list.gems.length === 0) break;
			drew = true;
			if (!this.drawGems(renderer, list, maskMaterial, renderTarget))
				break;
			if (attempt > 0 || !this._frameReused) break;
			// the normal draw used the same stale list: draw both again
			this.staleDetected++;
			this.buildList(list.cut);
			// SS-10872: a pass that only draws the gem mask has no normal draw
			if (this._inputBuffer) this.drawWithState(renderer, false);
		}
		this._frameList = null;
		return drew;
	}

	/** @returns whether the draw met an object that is not a listed gem */
	private drawGems(
		renderer: WebGLRenderer,
		list: NormalPassList,
		maskMaterial: Material,
		renderTarget: WebGLRenderTarget,
	): boolean {
		const scene = this.scene;
		const hidden = list.gemHidden;
		for (let i = 0; i < hidden.length; i++)
			setVisibleDuringRender(hidden[i], false);
		const background = scene.background;
		const overrideMaterial = scene.overrideMaterial;
		const autoClear = renderer.autoClear;
		const shadowMapAutoUpdate = renderer.shadowMap.autoUpdate;
		try {
			scene.overrideMaterial = maskMaterial;
			scene.background = null;
			renderer.autoClear = false;
			renderer.shadowMap.autoUpdate = false;
			renderer.setRenderTarget(renderTarget);
			renderer.render(scene, this.camera);
		} finally {
			scene.overrideMaterial = overrideMaterial;
			scene.background = background;
			renderer.autoClear = autoClear;
			renderer.shadowMap.autoUpdate = shadowMapAutoUpdate;
			for (let i = 0; i < hidden.length; i++)
				setVisibleDuringRender(hidden[i], true);
		}
		if (!this._frameReused) return false;
		const lists = (renderer as any).renderLists;
		if (!lists) return false;
		const renderList = lists.get(scene, 0);
		const gems = list.gemSet;
		for (const items of [
			renderList.opaque,
			renderList.transmissive,
			renderList.transparent,
		])
			for (let i = 0; i < items.length; i++)
				if (!gems.has(items[i].object)) return true;
		return false;
	}
}
