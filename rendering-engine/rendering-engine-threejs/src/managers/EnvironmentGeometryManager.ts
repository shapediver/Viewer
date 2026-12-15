import {Box, type IBox} from "@shapediver/viewer.shared.math";
import {
	Converter,
	EventEngine,
	EVENTTYPE,
} from "@shapediver/viewer.shared.services";
import {type Color, TONE_MAPPING} from "@shapediver/viewer.shared.types";
import {vec3} from "gl-matrix";

import {type IManager} from "@shapediver/viewer.rendering-engine.rendering-engine";
import {RenderingEngine} from "..";
import {SDObject} from "../objects/SDObject";
import {ContactShadow} from "./environmentGeometry/ContactShadow";
import {Grid} from "./environmentGeometry/Grid";
import {GroundPlane} from "./environmentGeometry/GroundPlane";
import {GroundPlaneShadow} from "./environmentGeometry/GroundPlaneShadow";
import {type HdrBackground} from "./environmentGeometry/HdrBackgroundShadow";
import {type IEnvironmentGeometry} from "./environmentGeometry/IEnvironmentGeometry";

export class EnvironmentGeometryManager implements IManager {
	// #region Properties (9)

	private readonly _converter: Converter = Converter.instance;
	private readonly _eventEngine: EventEngine = EventEngine.instance;

	private _contactShadow?: ContactShadow;
	private _environmentGeometryObject!: SDObject;
	private _grid?: Grid;
	private _groundPlane?: GroundPlane;
	private _groundPlaneShadow?: GroundPlaneShadow;
	private _initialized: boolean = false;
	// Helpers created while the scene was empty, with their offset factor
	private readonly _unsized = new Map<IEnvironmentGeometry, number>();

	// Settings of the helpers. A helper is created the first time it is
	// switched on and gets these values then. The defaults are those of the
	// helper classes.
	private _contactShadowBlur: number = 1.5;
	private _contactShadowDarkness: number = 1.5;
	private _contactShadowHeight: number = 0.25;
	private _contactShadowOpacity: number = 1;
	private _gridColor: Color = "#44444426";
	private _groundPlaneColor: Color = "#636363ff";
	private _groundPlaneShadowColor: Color = "#d3d3d3ff";

	// #endregion Properties (9)

	// #region Constructors (1)

	constructor(private readonly _renderingEngine: RenderingEngine) {
		this._eventEngine.addListener(
			EVENTTYPE.SCENE.SCENE_BOUNDING_BOX_CHANGE,
			() => {
				this.updateEnvironmentGeometryPosition();
			},
		);
	}

	// #endregion Constructors (1)

	// #region Public Getters And Setters (5)

	/** The contact shadow, once it was switched on. */
	public get contactShadow(): ContactShadow | undefined {
		return this._contactShadow;
	}

	public get contactShadowBlur(): number {
		return this._contactShadowBlur;
	}

	public set contactShadowBlur(value: number) {
		this._contactShadowBlur = value;
		if (this._contactShadow) this._contactShadow.blur = value;
	}

	public get contactShadowDarkness(): number {
		return this._contactShadowDarkness;
	}

	public set contactShadowDarkness(value: number) {
		this._contactShadowDarkness = value;
		if (this._contactShadow) this._contactShadow.darkness = value;
	}

	public get contactShadowHeight(): number {
		return this._contactShadowHeight;
	}

	public set contactShadowHeight(value: number) {
		this._contactShadowHeight = value;
		if (this._contactShadow) this._contactShadow.height = value;
	}

	public get contactShadowOpacity(): number {
		return this._contactShadowOpacity;
	}

	public set contactShadowOpacity(value: number) {
		this._contactShadowOpacity = value;
		if (this._contactShadow) this._contactShadow.opacity = value;
	}

	/** The parent of the grid, ground plane and contact shadow. */
	public get environmentGeometryObject(): SDObject | undefined {
		return this._environmentGeometryObject;
	}

	/** The grid, once it was switched on. */
	public get grid(): Grid | undefined {
		return this._grid;
	}

	public get gridColor(): Color {
		return this._gridColor;
	}

	public set gridColor(value: Color) {
		this._gridColor = value;
		if (this._grid) this._grid.color = value;
	}

	/** The ground plane, once it was switched on. */
	public get groundPlane(): GroundPlane | undefined {
		return this._groundPlane;
	}

	public get groundPlaneColor(): Color {
		return this._groundPlaneColor;
	}

	public set groundPlaneColor(value: Color) {
		this._groundPlaneColor = value;
		if (this._groundPlane) this._groundPlane.color = value;
	}

	/** The ground plane shadow, once it was switched on. */
	public get groundPlaneShadow(): GroundPlaneShadow | undefined {
		return this._groundPlaneShadow;
	}

	public get groundPlaneShadowColor(): Color {
		return this._groundPlaneShadowColor;
	}

	public set groundPlaneShadowColor(value: Color) {
		this._groundPlaneShadowColor = value;
		if (this._groundPlaneShadow) this._groundPlaneShadow.color = value;
	}

	// #endregion Public Getters And Setters (5)

	// #region Public Methods (3)

	/**
	 * Sets the shadow planes up for the next frame: `background` is the
	 * background as stored in the HDR buffer when the tone mapping maps it
	 * like the scene (accumulationMode "hdr"), otherwise undefined. See
	 * `HdrBackgroundShadow`.
	 */
	public updateHdrBackground(
		background: HdrBackground | undefined,
		mode: TONE_MAPPING,
		exposure: number,
	): void {
		this._contactShadow?.updateHdrBackground(background, mode, exposure);
		this._groundPlaneShadow?.updateHdrBackground(
			background,
			mode,
			exposure,
		);
	}

	/**
	 * Switch the contact shadow on or off. It is created when it is first
	 * switched on, and kept when it is switched off.
	 */
	public setContactShadowVisible(value: boolean): void {
		if (!value) {
			if (this._contactShadow) this._contactShadow.visible = false;
			return;
		}
		if (!this._contactShadow) {
			const contactShadow = new ContactShadow(
				this._renderingEngine,
				this._environmentGeometryObject,
			);
			this._contactShadow = contactShadow;
			contactShadow.blur = this._contactShadowBlur;
			contactShadow.darkness = this._contactShadowDarkness;
			contactShadow.opacity = this._contactShadowOpacity;
			contactShadow.height = this._contactShadowHeight;
			this.placeCreated(contactShadow, 2);
			this.registerHidden(contactShadow.object);
		}
		this._contactShadow.visible = true;
	}

	/**
	 * Switch the grid on or off. It is created when it is first switched on,
	 * and kept when it is switched off.
	 */
	public setGridVisible(value: boolean): void {
		if (!value) {
			if (this._grid) this._grid.visible = false;
			return;
		}
		if (!this._grid) {
			const grid = new Grid(
				this._renderingEngine,
				this._environmentGeometryObject,
			);
			this._grid = grid;
			grid.color = this._gridColor;
			this.placeCreated(grid, 1);
			this.registerHidden(grid.object);
		}
		this._grid.visible = true;
	}

	/**
	 * Switch the ground plane on or off. It is created when it is first
	 * switched on, and kept when it is switched off.
	 */
	public setGroundPlaneVisible(value: boolean): void {
		if (!value) {
			if (this._groundPlane) this._groundPlane.visible = false;
			return;
		}
		if (!this._groundPlane) {
			const groundPlane = new GroundPlane(
				this._renderingEngine,
				this._environmentGeometryObject,
			);
			this._groundPlane = groundPlane;
			groundPlane.color = this._groundPlaneColor;
			this.placeCreated(groundPlane, 4);
			this.registerHidden(groundPlane.object);
		}
		this._groundPlane.visible = true;
	}

	/**
	 * Switch the ground plane shadow on or off. It is created when it is
	 * first switched on, and kept when it is switched off.
	 */
	public setGroundPlaneShadowVisible(value: boolean): void {
		if (!value) {
			if (this._groundPlaneShadow)
				this._groundPlaneShadow.visible = false;
			return;
		}
		if (!this._groundPlaneShadow) {
			const groundPlaneShadow = new GroundPlaneShadow(
				this._renderingEngine,
				this._environmentGeometryObject,
			);
			this._groundPlaneShadow = groundPlaneShadow;
			groundPlaneShadow.color = this._groundPlaneShadowColor;
			this.placeCreated(groundPlaneShadow, 3);
			this.registerHidden(groundPlaneShadow.object);
		}
		this._groundPlaneShadow.visible = true;
	}

	public changeSceneExtents(bb: IBox) {
		if (
			(bb.min[0] === 0 &&
				bb.min[1] === 0 &&
				bb.min[2] === 0 &&
				bb.max[0] === 0 &&
				bb.max[1] === 0 &&
				bb.max[2] === 0) ||
			bb.isEmpty()
		)
			return;

		this._initialized = true;
		this._unsized.clear();
		// Without applied settings no setter ran: create the helpers that
		// the engine values show for the scene. The ground plane shadow is
		// off by default, so a setter already created it if it is on.
		if (!this._grid && this._renderingEngine.gridVisibility)
			this.setGridVisible(true);
		if (!this._groundPlane && this._renderingEngine.groundPlaneVisibility)
			this.setGroundPlaneVisible(true);
		if (
			!this._contactShadow &&
			this._renderingEngine.contactShadowVisibility
		)
			this.setContactShadowVisible(true);
		const sceneExtents = vec3.distance(bb.min, bb.max);
		const {divisions, gridExtents} =
			this.evaluateGridMeasurements(sceneExtents);
		const bs = bb.boundingSphere;
		const position = vec3.fromValues(bs.center[0], bs.center[1], bb.min[2]);
		const eps = bb.boundingSphere.radius * 0.001;

		this._grid?.changeSceneExtents(
			vec3.sub(vec3.create(), position, vec3.fromValues(0, 0, eps)),
			divisions,
			gridExtents,
		);
		this._groundPlaneShadow?.changeSceneExtents(
			vec3.sub(vec3.create(), position, vec3.fromValues(0, 0, eps * 3)),
			divisions,
			gridExtents,
		);
		this._contactShadow?.changeSceneExtents(
			vec3.sub(vec3.create(), position, vec3.fromValues(0, 0, eps * 2)),
			divisions,
			gridExtents,
		);
		this._groundPlane?.changeSceneExtents(
			vec3.sub(vec3.create(), position, vec3.fromValues(0, 0, eps * 4)),
			divisions,
			gridExtents,
		);
	}

	public init(): void {
		this._environmentGeometryObject = new SDObject(
			"environmentGeometry",
			"",
		);
		this._renderingEngine.sceneTreeManager.scene.add(
			this._environmentGeometryObject,
		);
		// The helpers are created when they are first switched on.
	}

	public updateEnvironmentGeometryPosition(): void {
		const bb = new Box(
			this._renderingEngine.sceneTreeManager.boundingBox.min,
			this._renderingEngine.sceneTreeManager.boundingBox.max,
		);
		if (
			(bb.min[0] === 0 &&
				bb.min[1] === 0 &&
				bb.min[2] === 0 &&
				bb.max[0] === 0 &&
				bb.max[1] === 0 &&
				bb.max[2] === 0) ||
			bb.isEmpty()
		)
			return;

		if (!this._initialized) {
			this.changeSceneExtents(bb);
		} else {
			// Helpers switched on while the scene was empty
			for (const [helper, epsFactor] of [...this._unsized])
				this.placeCreated(helper, epsFactor);
			const bs = bb.boundingSphere;
			const eps = bb.boundingSphere.radius * 0.001;

			const sceneExtents = vec3.distance(bb.min, bb.max);
			const {divisions, gridExtents} =
				this.evaluateGridMeasurements(sceneExtents);
			// only shadow plane needs to be updated
			const position = vec3.fromValues(
				bs.center[0],
				bs.center[1],
				bb.min[2],
			);
			this._grid?.updatePosition(
				vec3.sub(vec3.create(), position, vec3.fromValues(0, 0, eps)),
			);
			this._contactShadow?.changeSceneExtents(
				vec3.sub(
					vec3.create(),
					position,
					vec3.fromValues(0, 0, eps * 3),
				),
				divisions,
				gridExtents,
			);
			this._groundPlaneShadow?.changeSceneExtents(
				vec3.sub(
					vec3.create(),
					position,
					vec3.fromValues(0, 0, eps * 2),
				),
				divisions,
				gridExtents,
			);
			this._groundPlane?.updatePosition(
				vec3.sub(
					vec3.create(),
					position,
					vec3.fromValues(0, 0, eps * 4),
				),
			);
		}
	}

	// #endregion Public Methods (3)

	// #region Private Methods (3)

	/**
	 * Places a helper that was created after the scene extents were known
	 * as {@link changeSceneExtents} places the others.
	 *
	 * @param epsFactor the offset below the scene, in thousandths of the
	 * radius (the same factor {@link changeSceneExtents} uses for it)
	 */
	private placeCreated(
		helper: IEnvironmentGeometry,
		epsFactor: number,
	): void {
		if (!this._initialized) return;
		const bb = new Box(
			this._renderingEngine.sceneTreeManager.boundingBox.min,
			this._renderingEngine.sceneTreeManager.boundingBox.max,
		);
		if (
			(bb.min[0] === 0 &&
				bb.min[1] === 0 &&
				bb.min[2] === 0 &&
				bb.max[0] === 0 &&
				bb.max[1] === 0 &&
				bb.max[2] === 0) ||
			bb.isEmpty()
		) {
			// The scene is empty now: size it when the scene has content
			this._unsized.set(helper, epsFactor);
			return;
		}
		this._unsized.delete(helper);
		const {divisions, gridExtents} = this.evaluateGridMeasurements(
			vec3.distance(bb.min, bb.max),
		);
		const bs = bb.boundingSphere;
		const eps = bs.radius * 0.001;
		helper.changeSceneExtents(
			vec3.fromValues(
				bs.center[0],
				bs.center[1],
				bb.min[2] - eps * epsFactor,
			),
			divisions,
			gridExtents,
		);
	}

	/**
	 * The drawables of a helper that was just created are not compiled
	 * until it is shown: the rendering manager compiles them without
	 * blocking when that happens.
	 */
	private registerHidden(object: SDObject): void {
		this._renderingEngine.renderingManager.addHiddenEnvironment(object);
	}

	/**
	 * Creates the grid extents and divisions with the specified scene extents.
	 *
	 * https://shapediver.atlassian.net/browse/SS-2961 evaluate this magic.
	 */
	private evaluateGridMeasurements(sceneExtents: number) {
		if (sceneExtents === 0) return {divisions: 0.1, gridExtents: 1.0};

		const exponent = Math.floor(Math.log10(sceneExtents));
		const temp = Math.pow(10, exponent);
		const gridExtents = Math.ceil(sceneExtents / temp) * temp;
		const divisions = gridExtents / (temp / 10);

		return {divisions, gridExtents};
	}

	// #endregion Private Methods (1)
}
