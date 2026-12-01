import {type IManager} from "@shapediver/viewer.rendering-engine.rendering-engine";
import {
	AnimationData,
	GeometryData,
	type ITree,
	type ITreeNode,
	Tree,
	TreeNodeIndex,
} from "@shapediver/viewer.shared.node-tree";
import {
	type IAnimationData,
	type ISceneChanges,
} from "@shapediver/viewer.shared.types";
import * as TWEEN from "@tweenjs/tween.js";
import {mat4, quat, vec3, vec4} from "gl-matrix";
import {type IAnimationEngine} from "../interfaces/IAnimationEngine";

TWEEN.Tween.autoStartOnUpdate = true;

export class AnimationEngine implements IManager, IAnimationEngine {
	// #region Properties (3)

	private readonly _tree: ITree = Tree.instance;

	private static _instance: AnimationEngine;

	private _animations: {
		[key: string]: IAnimationData;
	} = {};
	// The animation data of each node that has some, kept up to date from
	// the nodes of a scene update. The name of an animation is part of the
	// value: it decides the key.
	private readonly _animationIndex = new TreeNodeIndex<
		{data: AnimationData; name: string}[]
	>(
		(node) => {
			const own = node.data
				.filter((data) => data instanceof AnimationData)
				.map((data) => ({
					data: <AnimationData>data,
					name: (<AnimationData>data).name,
				}));
			return own.length > 0 ? own : undefined;
		},
		(a, b) =>
			a.length === b.length &&
			a.every(
				(entry, i) =>
					entry.data === b[i].data && entry.name === b[i].name,
			),
	);
	// The version of the index the dictionary of animations was made for.
	private _animationsVersion = -1;

	// #endregion Properties (3)

	// #region Public Static Accessors (1)

	public static get instance() {
		return this._instance || (this._instance = new this());
	}

	// #endregion Public Static Accessors (1)

	// #region Public Accessors (1)

	public get animations(): {
		[key: string]: IAnimationData;
	} {
		return this._animations;
	}

	// #endregion Public Accessors (1)

	// #region Public Methods (3)

	public init(): void {}

	public update(deltaTime: number): boolean {
		const animations = Object.values(this._animations);
		let running = false;

		for (let i = 0; i < animations.length; i++) {
			const animation = animations[i];
			if (animation.animationTime === -1) {
				// if we just stopped we need to render one more time
				running = true;
				animation.animationTime = 0;
			}
			if (!animation.animate) continue;
			running = true;

			animation.animationTime += deltaTime;
			if (animation.animationTime / 1000.0 > animation.duration) {
				if (animation.repeat) {
					animation.startAnimation();
				} else {
					animation.stopAnimation();
				}
			}

			const animationDuration = animation.duration!;
			const currentAnimationDeltaTime =
				(animation.animationTime / 1000.0) % animationDuration;

			for (let j = 0; j < animation.tracks.length; j++) {
				const track = animation.tracks[j];
				const id = animation.id + "_" + j;
				if (
					currentAnimationDeltaTime < track.times[0] ||
					currentAnimationDeltaTime >
						track.times[track.times.length - 1]
				)
					continue;

				for (let k = 1; k < track.times.length; k++) {
					if (
						currentAnimationDeltaTime < track.times[k] &&
						currentAnimationDeltaTime > track.times[k - 1]
					) {
						const prevAnimation = track.node.transformations.filter(
							(t) => t.id === id,
						);
						track.node.transformations =
							track.node.transformations.filter((el) => {
								return !prevAnimation.includes(el);
							});

						const factor =
							(currentAnimationDeltaTime - track.times[k - 1]) /
							(track.times[k] - track.times[k - 1]);

						let translationTransformation =
							track.node.transformations.find(
								(t) => t.id === "gltf_matrix_translation",
							);
						if (!translationTransformation) {
							translationTransformation = {
								id: "gltf_matrix_translation",
								matrix: mat4.create(),
							};
							track.node.transformations.push(
								translationTransformation,
							);
						}

						let rotationTransformation =
							track.node.transformations.find(
								(t) => t.id === "gltf_matrix_rotation",
							);
						if (!rotationTransformation) {
							rotationTransformation = {
								id: "gltf_matrix_rotation",
								matrix: mat4.create(),
							};
							track.node.transformations.push(
								rotationTransformation,
							);
						}

						let scaleTransformation =
							track.node.transformations.find(
								(t) => t.id === "gltf_matrix_scale",
							);
						if (!scaleTransformation) {
							scaleTransformation = {
								id: "gltf_matrix_scale",
								matrix: mat4.create(),
							};
							track.node.transformations.push(
								scaleTransformation,
							);
						}

						let mappedFactor = factor;
						if (track.interpolation instanceof Function) {
							mappedFactor = track.interpolation(factor);
						} else if (
							track.interpolation !== "step" &&
							track.interpolation !== "linear"
						) {
							// the track.interpolation is in the dot-separated format "easingFamily.easingFunction"
							const keys = track.interpolation.split(".");

							// in the case this does not match the format we just use the factor as is
							// this will result in a linear interpolation
							if (keys.length === 2) {
								const easingFamily =
									TWEEN.Easing[
										<keyof typeof TWEEN.Easing>keys[0]
									];
								if (easingFamily) {
									const easingFunction:
										| ((amount: number) => number)
										| undefined = easingFamily[
										<keyof typeof easingFamily>keys[1]
									] as (amount: number) => number;
									if (easingFunction) {
										mappedFactor = easingFunction(factor);
									}
								}
							}
						}

						if (track.path === "rotation") {
							let pivotMatrix: mat4 | undefined,
								pivotMatrixInverse: mat4 | undefined;
							if (track.pivot) {
								pivotMatrix = mat4.fromTranslation(
									mat4.create(),
									vec3.fromValues(
										track.pivot[0],
										track.pivot[1],
										track.pivot[2],
									),
								);
								pivotMatrixInverse = mat4.fromTranslation(
									mat4.create(),
									vec3.fromValues(
										-track.pivot[0],
										-track.pivot[1],
										-track.pivot[2],
									),
								);
							}

							let quaternion: quat;
							if (track.interpolation === "step") {
								quaternion = quat.fromValues(
									track.values[(k - 1) * 4 + 0],
									track.values[(k - 1) * 4 + 1],
									track.values[(k - 1) * 4 + 2],
									track.values[(k - 1) * 4 + 3],
								);
							} else {
								quaternion = quat.slerp(
									vec4.create(),
									vec4.fromValues(
										track.values[(k - 1) * 4 + 0],
										track.values[(k - 1) * 4 + 1],
										track.values[(k - 1) * 4 + 2],
										track.values[(k - 1) * 4 + 3],
									),
									vec4.fromValues(
										track.values[k * 4 + 0],
										track.values[k * 4 + 1],
										track.values[k * 4 + 2],
										track.values[k * 4 + 3],
									),
									mappedFactor,
								);
							}

							const rotationMatrix = mat4.fromQuat(
								mat4.create(),
								quaternion,
							);
							if (pivotMatrix && pivotMatrixInverse) {
								rotationTransformation.matrix = mat4.multiply(
									mat4.create(),
									mat4.multiply(
										mat4.create(),
										pivotMatrix,
										rotationMatrix,
									),
									pivotMatrixInverse,
								);
							} else {
								rotationTransformation.matrix = rotationMatrix;
							}
						} else if (track.path === "translation") {
							let vector: vec3;
							if (track.interpolation === "step") {
								vector = vec3.fromValues(
									track.values[(k - 1) * 3 + 0],
									track.values[(k - 1) * 3 + 1],
									track.values[(k - 1) * 3 + 2],
								);
							} else {
								vector = vec3.lerp(
									vec3.create(),
									vec3.fromValues(
										track.values[(k - 1) * 3 + 0],
										track.values[(k - 1) * 3 + 1],
										track.values[(k - 1) * 3 + 2],
									),
									vec3.fromValues(
										track.values[k * 3 + 0],
										track.values[k * 3 + 1],
										track.values[k * 3 + 2],
									),
									mappedFactor,
								);
							}
							translationTransformation.matrix =
								mat4.fromTranslation(mat4.create(), vector);
						} else if (track.path === "scale") {
							let pivotMatrix: mat4 | undefined,
								pivotMatrixInverse: mat4 | undefined;
							if (track.pivot) {
								pivotMatrix = mat4.fromTranslation(
									mat4.create(),
									vec3.fromValues(
										track.pivot[0],
										track.pivot[1],
										track.pivot[2],
									),
								);
								pivotMatrixInverse = mat4.fromTranslation(
									mat4.create(),
									vec3.fromValues(
										-track.pivot[0],
										-track.pivot[1],
										-track.pivot[2],
									),
								);
							}

							let vector: vec3;
							if (track.interpolation === "step") {
								vector = vec3.fromValues(
									track.values[(k - 1) * 3 + 0],
									track.values[(k - 1) * 3 + 1],
									track.values[(k - 1) * 3 + 2],
								);
							} else {
								vector = vec3.lerp(
									vec3.create(),
									vec3.fromValues(
										track.values[(k - 1) * 3 + 0],
										track.values[(k - 1) * 3 + 1],
										track.values[(k - 1) * 3 + 2],
									),
									vec3.fromValues(
										track.values[k * 3 + 0],
										track.values[k * 3 + 1],
										track.values[k * 3 + 2],
									),
									mappedFactor,
								);
							}

							const scalingMatrix = mat4.fromScaling(
								mat4.create(),
								vector,
							);
							if (pivotMatrix && pivotMatrixInverse) {
								scaleTransformation.matrix = mat4.multiply(
									mat4.create(),
									mat4.multiply(
										mat4.create(),
										pivotMatrix,
										scalingMatrix,
									),
									pivotMatrixInverse,
								);
							} else {
								scaleTransformation.matrix = scalingMatrix;
							}
						} else if (track.path === "weights") {
							const weights: number[] = [];
							const weightCount =
								track.values.length / track.times.length;

							if (track.interpolation === "step") {
								for (let l = 0; l < weightCount; l++)
									weights.push(
										track.values[(k - 1) * weightCount + l],
									);
							} else {
								for (let l = 0; l < weightCount; l++)
									weights.push(
										track.values[
											(k - 1) * weightCount + l
										] *
											(1.0 - mappedFactor) +
											mappedFactor *
												track.values[
													(k - 1) * weightCount + l
												],
									);
							}

							const applyWeights = (node: ITreeNode) => {
								for (let l = 0; l < node.data.length; l++)
									if (
										node.data[l] instanceof GeometryData &&
										(<GeometryData>node.data[l])
											.morphWeights.length === weightCount
									)
										(<GeometryData>(
											node.data[l]
										)).morphWeights = weights;

								for (let l = 0; l < node.children.length; l++)
									applyWeights(node.children[l]);
							};
							applyWeights(track.node);
						}
						break;
					}
				}
			}
		}
		return running;
	}

	public updateAnimationData(changes?: ISceneChanges): void {
		// Without the nodes of a scene update the whole tree is read, unless
		// no node got a new version since the index was made.
		if (changes) this._animationIndex.apply(changes, this._tree.root);
		else this._animationIndex.refresh(this._tree.root);
		if (this._animationIndex.version === this._animationsVersion) return;
		this._animationsVersion = this._animationIndex.version;

		this._animations = {};

		const animationArray = this._animationIndex
			.entries(this._tree.root)
			.flatMap((entry) => entry.value.map((value) => value.data));
		const names = animationArray.map((a) => a.name);

		for (let i = 0; i < animationArray.length; i++) {
			const animationName = animationArray[i].name;

			const nameIndices = [];
			for (let j = 0; j < names.length; j++)
				if (animationName === names[j]) nameIndices.push(j);

			let animationNameAdjusted = animationName;
			// name adjustement if the name occurs multiple times
			if (nameIndices.length > 1) {
				animationNameAdjusted =
					animationName + "_" + nameIndices.indexOf(i);
				// even further name adjustement if the name is even then the same after adjustements (probably will never happen)
				while (names.includes(animationNameAdjusted))
					animationNameAdjusted += "_0";
			}

			this._animations[animationNameAdjusted] = animationArray[i];
		}
	}

	// #endregion Public Methods (3)
}
