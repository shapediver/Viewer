import {expect, test} from "@playwright/test";
import {CAMERA_TYPE} from "@shapediver/viewer.rendering-engine.camera-engine";
import {RenderingManager} from "../../rendering-engine/rendering-engine-threejs/src/managers/RenderingManager";

type Motion = "none" | "moving" | "stopping";

const CAMERA_ID = "camera";
const SCALE = 0.5;

/** The fields of RenderingManager that renderScale reads (SS-10873). */
function fakeManager(options: {
	motion: Motion;
	scale?: number;
	autoRotate?: boolean;
	adaptiveScale?: number;
	fadeOnly?: boolean;
	min?: number;
}) {
	const proto = RenderingManager.prototype as any;
	const manager = {
		_renderingEngine: {
			renderScaleWhileMoving: options.scale ?? SCALE,
			scalesWhileMoving:
				Math.max(
					0.25,
					Math.min(options.scale ?? SCALE, options.min ?? 1),
				) < 1,
			postProcessingManager: {
				temporalFadeOnly: options.fadeOnly ?? false,
			},
			cameraEngine: {
				camera: {
					id: CAMERA_ID,
					type: CAMERA_TYPE.PERSPECTIVE,
					controls: {
						enabled: true,
						enableAutoRotation: options.autoRotate ?? false,
						autoRotationSpeed: 1,
					},
				},
			},
		},
		_cameraMotion: options.motion,
		_movingCameraId: CAMERA_ID,
		_adaptiveScale: options.adaptiveScale,
		startBeautyRenderCountdown: () => {},
		cameraMoving: proto.cameraMoving,
		autoRotating: proto.autoRotating,
	};
	return manager;
}

function renderScale(
	manager: ReturnType<typeof fakeManager>,
	trackBeauty = true,
): number {
	return (RenderingManager.prototype as any).renderScale.call(
		manager,
		trackBeauty,
	);
}

test.describe("renderScale", () => {
	test("is the moving scale while the camera moves", () => {
		expect(renderScale(fakeManager({motion: "moving"}))).toBe(SCALE);
	});

	test("is the adaptive scale while the camera moves", () => {
		expect(
			renderScale(fakeManager({motion: "moving", adaptiveScale: 0.4})),
		).toBe(0.4);
	});

	test("is full size while the camera stops", () => {
		expect(renderScale(fakeManager({motion: "stopping"}))).toBe(1);
		expect(
			renderScale(fakeManager({motion: "stopping", adaptiveScale: 0.4})),
		).toBe(1);
	});

	test("stays small while the camera stops and autorotates", () => {
		expect(
			renderScale(fakeManager({motion: "stopping", autoRotate: true})),
		).toBe(SCALE);
	});

	test("stays small while the camera stops with a fade-only temporal pass", () => {
		expect(
			renderScale(fakeManager({motion: "stopping", fadeOnly: true})),
		).toBe(SCALE);
	});

	test("is full size when the camera is still", () => {
		expect(renderScale(fakeManager({motion: "none"}))).toBe(1);
	});

	test("stays small when the camera autorotates", () => {
		expect(
			renderScale(fakeManager({motion: "none", autoRotate: true})),
		).toBe(SCALE);
	});

	test("is full size outside the render loop", () => {
		for (const motion of ["none", "moving", "stopping"] as Motion[])
			expect(renderScale(fakeManager({motion}), false)).toBe(1);
	});

	test("is full size when renderScaleWhileMoving and the min are 1", () => {
		for (const motion of ["none", "moving", "stopping"] as Motion[])
			for (const autoRotate of [false, true])
				expect(
					renderScale(
						fakeManager({motion, scale: 1, min: 1, autoRotate}),
					),
				).toBe(1);
	});

	test("with max 1 and a lower min, is the adaptive scale while the camera moves", () => {
		expect(
			renderScale(
				fakeManager({
					motion: "moving",
					scale: 1,
					min: 0.5,
					adaptiveScale: 0.8,
				}),
			),
		).toBe(0.8);
		expect(
			renderScale(fakeManager({motion: "moving", scale: 1, min: 0.5})),
		).toBe(1);
	});

	test("with max 1 and a lower min, is full size while stopping and when still", () => {
		for (const motion of ["stopping", "none"] as Motion[])
			expect(renderScale(fakeManager({motion, scale: 1, min: 0.5}))).toBe(
				1,
			);
	});
});
