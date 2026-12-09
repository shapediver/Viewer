import * as THREE from "three";
import {SDObject} from "./SDObject";

/**
 * Draws a batch source mesh that is highlighted (hover, selection) while the
 * rest of its batch stays one draw (SS-10798). The source mesh would have to
 * be visible to be drawn, and a visible source mesh keeps three.js walking
 * all children of its parent every render. The overlay sits under the batch
 * root instead and reads from the source: geometry, shadow flags, render
 * order, layers, user data, the world matrix (the same matrix instance, which
 * the scene's matrix walk keeps current) and the visibility of the source's
 * ancestors. The source itself is hidden like a batch member, so it is not
 * read. A pass that hides objects for one draw can hide the overlay with
 * `visible = false`.
 *
 * The material is a plain field: a copy of the source's reference, set by
 * MaterialBatchManager (also the effect material). Passes that swap and
 * restore materials do so on the overlay independently of the source.
 *
 * The overlay owns nothing: it never disposes the geometry or the material.
 * Its raycast forwards to the source mesh, and picking finds the source
 * through the scene tree.
 */
export class BatchOverlayMesh extends THREE.Mesh {
	// #region Properties (2)

	/** Unset while the constructors of three.js run, they write the fields below. */
	_source?: THREE.Mesh;
	/** Set by a pass that hides the overlay for one draw. */
	_hidden?: boolean;

	// #endregion Properties (2)

	// #region Constructors (1)

	constructor(source: THREE.Mesh) {
		super(source.geometry, source.material);
		this._source = source;
		// The constructors wrote the source's values into the backing fields.
		this.matrixAutoUpdate = false;
		this.matrixWorldAutoUpdate = false;
		this.matrixWorld = source.matrixWorld;
		this.layers = source.layers;
		this.name = source.name;
	}

	// #endregion Constructors (1)

	// #region Public Methods (2)

	/** The source mesh this overlay draws. */
	public get source(): THREE.Mesh {
		return this._source as THREE.Mesh;
	}

	/**
	 * Raycasts the source mesh, so a traversal of the visible objects (the
	 * 2D projection of anchors) still finds the part. Hits report the source
	 * as object. Picking walks the scene tree, never the batch root, so it
	 * finds no second hit.
	 */
	public override raycast(
		raycaster: THREE.Raycaster,
		intersects: THREE.Intersection[],
	): void {
		this.source.raycast(raycaster, intersects);
	}

	// #endregion Public Methods (2)
}

type Backed = BatchOverlayMesh & {
	_geometry?: THREE.BufferGeometry;
	_castShadow?: boolean;
	_receiveShadow?: boolean;
	_renderOrder?: number;
	_frustumCulled?: boolean;
	_userData?: Record<string, unknown>;
};

/**
 * three.js assigns these in the Object3D and Mesh constructors, so they are
 * defined on the prototype with backing fields, as `visible` of SDObject.
 * Once the source is set, a write does not change what is read.
 */
function readThrough(
	name:
		| "geometry"
		| "castShadow"
		| "receiveShadow"
		| "renderOrder"
		| "frustumCulled"
		| "userData",
): void {
	const backing = `_${name}` as keyof Backed;
	Object.defineProperty(BatchOverlayMesh.prototype, name, {
		configurable: true,
		get(this: Backed): unknown {
			const source = this._source;
			return source ? source[name] : this[backing];
		},
		set(this: Backed, value: unknown) {
			if (!this._source)
				(this as unknown as Record<string, unknown>)[backing] = value;
		},
	});
}

readThrough("geometry");
readThrough("castShadow");
readThrough("receiveShadow");
readThrough("renderOrder");
readThrough("frustumCulled");
readThrough("userData");

/**
 * Hidden when a pass wrote `visible = false`, otherwise visible when every
 * ancestor of the source up to the root is. The source is hidden by its
 * batch, so its own flag is not read. An SDObject reads `visible` as false
 * inside a render that cuts its branch, and the overlay must still draw
 * there, so it reads the visibility written last.
 */
Object.defineProperty(BatchOverlayMesh.prototype, "visible", {
	configurable: true,
	get(this: BatchOverlayMesh): boolean {
		const source = this._source;
		// The Object3D constructor writes `visible` before the source is set.
		if (!source) return true;
		if (this._hidden) return false;
		let object = source.parent;
		while (object?.parent) {
			const visible =
				object instanceof SDObject
					? object.SDvisibleState
					: object.visible;
			if (!visible) return false;
			object = object.parent;
		}
		return true;
	},
	set(this: BatchOverlayMesh, value: boolean) {
		// The Object3D constructor writes it before the source is set.
		if (!this._source) return;
		this._hidden = !value;
	},
});
