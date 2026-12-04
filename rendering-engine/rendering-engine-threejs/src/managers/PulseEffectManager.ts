import {AnimationFrameEngine} from "@shapediver/viewer.rendering-engine.animation-frame-engine";
import {GeometryData} from "@shapediver/viewer.shared.node-tree";
import {
	FLAG_TYPE,
	type Color,
	type IPulseEffectDefinition,
} from "@shapediver/viewer.shared.types";
import * as THREE from "three";
import {type RenderingEngine} from "../RenderingEngine";

type GeometryType =
	| THREE.Mesh
	| THREE.Line
	| THREE.Points
	| THREE.LineSegments
	| THREE.LineLoop;

/** Applies and animates material pulse effects for rendered geometry objects. */
export class PulseEffectManager {
	private static readonly _colorSimilarityThreshold = 0.01;
	private readonly _animationFrameEngine = AnimationFrameEngine.instance;
	private _animationFrameToken?: string;
	private _continuousRenderingToken?: string;
	private readonly _pulsedObjects = new Map<
		GeometryType,
		{
			blendColor: THREE.Color;
			baseColor: THREE.Color;
			baseOpacity?: number;
			baseMaterial: THREE.Material | THREE.Material[];
			effectColor: THREE.Color;
			colorDefinition?: Color;
			effect: IPulseEffectDefinition;
			material: THREE.Material & {
				color: THREE.Color;
				opacity?: number;
			};
		}
	>();
	private readonly _pulsedInstances = new Map<
		GeometryData,
		{
			blendColor: THREE.Color;
			baseColor: THREE.Color;
			effectColor: THREE.Color;
			colorDefinition?: Color;
			effect: IPulseEffectDefinition;
		}
	>();

	constructor(private readonly _renderingEngine: RenderingEngine) {}

	public update(
		geometry: GeometryData,
		objects: Iterable<GeometryType>,
	): void {
		const pulses = geometry.effectPulses;
		const effect = pulses[pulses.length - 1]?.effect;
		const instanceGroupManager = this._renderingEngine.instanceGroupManager;
		const instanced = instanceGroupManager.hasGeometry(geometry.id);
		// An instanced occurrence that does not pulse and did not before has
		// nothing to clear and nothing to start.
		if (instanced && !effect && !this._pulsedInstances.has(geometry))
			return;
		this.clearGeometry(geometry);
		if (instanced) {
			// the base color is needed for a pulse only
			const baseColor = effect
				? instanceGroupManager.getGeometryColor(geometry.id)
				: undefined;
			if (effect && baseColor) {
				const effectColor = this._renderingEngine.createThreeJsColor(
					effect.color ?? "#00ff78",
				);
				this._pulsedInstances.set(geometry, {
					baseColor,
					blendColor: this.getBlendColor(baseColor, effectColor),
					colorDefinition: effect.color,
					effect,
					effectColor,
				});
			}
			this.updateAnimation();
			return;
		}
		for (const object of objects) {
			this.clear(object);
			if (
				!effect ||
				object instanceof THREE.InstancedMesh ||
				!(
					object instanceof THREE.Mesh ||
					object instanceof THREE.Line ||
					object instanceof THREE.Points
				)
			)
				continue;
			// A back and front pair is pulsed through its source material
			// (drawn in two passes while it pulses) and comes back afterwards.
			const base = object.material;
			const source =
				this._renderingEngine.materialLoader.sourceMaterialOf(base);
			if (Array.isArray(base) && source === base[0]) continue;
			if (!("color" in source)) continue;

			// Material.clone() deep-copies userData through JSON. The material
			// loader stores the compiled shader (with its texture uniforms) in
			// userData.shader, so a plain clone would serialize every texture
			// image to a data URL. Clone without userData and restore it.
			const userData = source.userData;
			source.userData = {};
			let material: THREE.Material & {
				color: THREE.Color;
				opacity?: number;
			};
			try {
				material = source.clone() as typeof material;
			} finally {
				source.userData = userData;
			}
			material.userData = {...userData};
			delete material.userData.shader;
			object.material = material;
			const baseColor = material.color.clone();
			const effectColor = this._renderingEngine.createThreeJsColor(
				effect.color ?? "#00ff78",
			);
			this._pulsedObjects.set(object, {
				baseColor,
				baseOpacity:
					material.transparent && "opacity" in material
						? material.opacity
						: undefined,
				baseMaterial: base,
				blendColor: this.getBlendColor(baseColor, effectColor),
				colorDefinition: effect.color,
				effect,
				effectColor,
				material,
			});
		}
		this.updateAnimation();
	}

	public clear(object: GeometryType): void {
		const current = this._pulsedObjects.get(object);
		if (!current) return;
		if (object.material === current.material)
			object.material = current.baseMaterial;
		current.material.dispose();
		this._pulsedObjects.delete(object);
	}

	/** Restore an object's original material when it leaves the scene. */
	public remove(object: GeometryType): void {
		this.clear(object);
		this.updateAnimation();
	}

	public removeGeometry(geometry: GeometryData): void {
		this.clearGeometry(geometry);
		this.updateAnimation();
	}

	/** Keep active pulses anchored to colors changed by a global renderer setting. */
	public refreshInstanceBaseColors(): void {
		for (const [geometry, pulse] of this._pulsedInstances) {
			const baseColor =
				this._renderingEngine.instanceGroupManager.getGeometryColor(
					geometry.id,
				);
			if (!baseColor) continue;
			pulse.baseColor.copy(baseColor);
			pulse.blendColor = this.getBlendColor(
				pulse.baseColor,
				pulse.effectColor,
			);
		}
	}

	public dispose(): void {
		for (const object of this._pulsedObjects.keys()) this.clear(object);
		for (const geometry of this._pulsedInstances.keys())
			this.clearGeometry(geometry);
		this.updateAnimation();
	}

	private clearGeometry(geometry: GeometryData): void {
		if (!this._pulsedInstances.delete(geometry)) return;
		this._renderingEngine.instanceGroupManager.updateNodeColor(geometry);
	}

	private updateAnimation(): void {
		if (
			this._pulsedObjects.size === 0 &&
			this._pulsedInstances.size === 0
		) {
			if (this._animationFrameToken)
				this._animationFrameEngine.removeAnimationFrameCallback(
					this._animationFrameToken,
				);
			if (this._continuousRenderingToken)
				this._renderingEngine.removeFlag(
					this._continuousRenderingToken,
				);
			this._animationFrameToken = undefined;
			this._continuousRenderingToken = undefined;
			return;
		}
		if (!this._continuousRenderingToken)
			this._continuousRenderingToken = this._renderingEngine.addFlag(
				FLAG_TYPE.CONTINUOUS_RENDERING,
			);
		if (!this._animationFrameToken)
			this._animationFrameToken =
				this._animationFrameEngine.addAnimationFrameCallback((time) =>
					this.animate(time),
				);
	}

	private animate(time: number): void {
		for (const pulse of this._pulsedObjects.values()) {
			const phase =
				(time / 1000) * (pulse.effect.pulseSpeed ?? 1.4) * Math.PI * 2;
			const intensity =
				(pulse.effect.intensity ?? 0.3) * ((Math.sin(phase) + 1) / 2);
			if (pulse.colorDefinition !== pulse.effect.color) {
				pulse.effectColor = this._renderingEngine.createThreeJsColor(
					pulse.effect.color ?? "#00ff78",
				);
				pulse.blendColor = this.getBlendColor(
					pulse.baseColor,
					pulse.effectColor,
				);
				pulse.colorDefinition = pulse.effect.color;
			}
			pulse.material.color.lerpColors(
				pulse.baseColor,
				pulse.blendColor,
				THREE.MathUtils.clamp(intensity, 0, 1),
			);
			if (pulse.baseOpacity !== undefined)
				pulse.material.opacity =
					1 -
					(1 - pulse.baseOpacity) *
						(1 - THREE.MathUtils.clamp(intensity, 0, 1)) ** 2;
		}

		for (const [geometry, pulse] of this._pulsedInstances) {
			const phase =
				(time / 1000) * (pulse.effect.pulseSpeed ?? 1.4) * Math.PI * 2;
			const intensity =
				(pulse.effect.intensity ?? 0.3) * ((Math.sin(phase) + 1) / 2);
			if (pulse.colorDefinition !== pulse.effect.color) {
				pulse.effectColor = this._renderingEngine.createThreeJsColor(
					pulse.effect.color ?? "#00ff78",
				);
				pulse.blendColor = this.getBlendColor(
					pulse.baseColor,
					pulse.effectColor,
				);
				pulse.colorDefinition = pulse.effect.color;
			}
			this._renderingEngine.instanceGroupManager.setGeometryColor(
				geometry.id,
				new THREE.Color().lerpColors(
					pulse.baseColor,
					pulse.blendColor,
					THREE.MathUtils.clamp(intensity, 0, 1),
				),
			);
		}
	}

	private getBlendColor(
		baseColor: THREE.Color,
		effectColor: THREE.Color,
	): THREE.Color {
		const redDelta = baseColor.r - effectColor.r;
		const greenDelta = baseColor.g - effectColor.g;
		const blueDelta = baseColor.b - effectColor.b;
		if (
			redDelta * redDelta +
				greenDelta * greenDelta +
				blueDelta * blueDelta >
			PulseEffectManager._colorSimilarityThreshold
		)
			return effectColor;

		const inverseColor = new THREE.Color(
			1 - baseColor.r,
			1 - baseColor.g,
			1 - baseColor.b,
		);
		return baseColor.clone().lerp(inverseColor, 0.4);
	}
}
