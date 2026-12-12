import {expect, test} from "@playwright/test";
import {RenderingManager} from "../../rendering-engine/rendering-engine-threejs/src/managers/RenderingManager";

type Motion = "none" | "moving" | "stopping";

/** The fields of RenderingManager that adaptRenderScale reads (SS-10881). */
function fakeManager(max: number, min: number, motion: Motion = "moving") {
	const manager = {
		rotating: false,
		autoRotating: (): boolean => manager.rotating,
		_renderingEngine: {
			renderScaleWhileMoving: max,
			renderScaleWhileMovingMin: min,
		},
		_cameraMotion: motion as Motion,
		_adaptiveScale: undefined as number | undefined,
		_adaptiveScaleSamples: [] as number[],
		_adaptiveScaleDecided: false,
		// 0: the skip of the first frames is tested on its own
		_adaptiveScaleSkip: 0,
		_lastMovingFrameSmall: false,
		_movingCameraId: "",
		startRendering: (): void => undefined,
		startAndStopRendering: (): void => undefined,
		resetAdaptiveScale: (): void =>
			(RenderingManager.prototype as any).resetAdaptiveScale.call(
				manager,
			),
	};
	return manager;
}

type Fake = ReturnType<typeof fakeManager>;

function adapt(manager: Fake, deltaTime: number): void {
	(RenderingManager.prototype as any).adaptRenderScale.call(
		manager,
		deltaTime,
	);
}

/** One decision: eight samples of the same frame time. */
function decide(manager: Fake, deltaTime: number): number | undefined {
	for (let i = 0; i < 8; i++) adapt(manager, deltaTime);
	return manager._adaptiveScale;
}

test.describe("adaptRenderScale", () => {
	test("max 1: starts at 1 and jumps to the fitting scale on the first slow decision", () => {
		const manager = fakeManager(1, 0.5);
		adapt(manager, 16);
		expect(manager._adaptiveScale).toBeCloseTo(1, 5);
		for (let i = 0; i < 7; i++) adapt(manager, 28);
		// floor(10 * sqrt(16 / 28)) / 10 = 0.7, not 0.9
		expect(manager._adaptiveScale).toBeCloseTo(0.7, 5);
	});

	test("max 1: later slow decisions take one step, never below min", () => {
		const manager = fakeManager(1, 0.5);
		expect(decide(manager, 28)).toBeCloseTo(0.7, 5);
		expect(decide(manager, 28)).toBeCloseTo(0.6, 5);
		expect(decide(manager, 28)).toBeCloseTo(0.5, 5);
		expect(decide(manager, 28)).toBeCloseTo(0.5, 5);
		expect(decide(manager, 28)).toBeCloseTo(0.5, 5);
	});

	test("max 1: fast decisions raise by steps, never above max", () => {
		const manager = fakeManager(1, 0.5);
		decide(manager, 28);
		decide(manager, 28);
		decide(manager, 28);
		expect(manager._adaptiveScale).toBeCloseTo(0.5, 5);
		expect(decide(manager, 10)).toBeCloseTo(0.6, 5);
		expect(decide(manager, 10)).toBeCloseTo(0.7, 5);
		expect(decide(manager, 10)).toBeCloseTo(0.8, 5);
		expect(decide(manager, 10)).toBeCloseTo(0.9, 5);
		expect(decide(manager, 10)).toBeCloseTo(1, 5);
		expect(decide(manager, 10)).toBeCloseTo(1, 5);
	});

	test("a slightly slow first decision from 1 fits 0.8", () => {
		const manager = fakeManager(1, 0.5);
		// floor(10 * sqrt(16 / 23)) / 10 = 0.8
		expect(decide(manager, 23)).toBeCloseTo(0.8, 5);
	});

	test("a slightly slow first decision from 0.7 fits 0.5", () => {
		const manager = fakeManager(0.7, 0.5);
		// floor(7 * sqrt(16 / 23)) / 10 = 0.5
		expect(decide(manager, 23)).toBeCloseTo(0.5, 5);
	});

	test("the jump is clamped to min", () => {
		const manager = fakeManager(0.7, 0.6);
		expect(decide(manager, 23)).toBeCloseTo(0.6, 5);
	});

	test("a first decision that is not slow keeps the scale, later slow ones take one step", () => {
		const manager = fakeManager(1, 0.5);
		expect(decide(manager, 16)).toBeCloseTo(1, 5);
		// no jump any more: 28 ms would fit 0.7, one step gives 0.9
		expect(decide(manager, 28)).toBeCloseTo(0.9, 5);
	});

	test("max 1, min 1: no adaptive scale", () => {
		const manager = fakeManager(1, 1);
		expect(decide(manager, 28)).toBeUndefined();
		expect(manager._adaptiveScaleSamples).toEqual([]);
	});

	test("max 0.7, min 0.5 still adapts", () => {
		const manager = fakeManager(0.7, 0.5);
		adapt(manager, 16);
		expect(manager._adaptiveScale).toBeCloseTo(0.7, 5);
		// floor(7 * sqrt(16 / 28)) / 10 = 0.5
		for (let i = 0; i < 7; i++) adapt(manager, 28);
		expect(manager._adaptiveScale).toBeCloseTo(0.5, 5);
		expect(decide(manager, 10)).toBeCloseTo(0.6, 5);
		expect(decide(manager, 10)).toBeCloseTo(0.7, 5);
		expect(decide(manager, 10)).toBeCloseTo(0.7, 5);
	});

	test("motion none resets to max and to the first decision", () => {
		const manager = fakeManager(1, 0.5);
		decide(manager, 28);
		expect(manager._adaptiveScale).toBeCloseTo(0.7, 5);
		expect(manager._adaptiveScaleDecided).toBe(true);
		manager._cameraMotion = "none";
		adapt(manager, 16);
		expect(manager._adaptiveScale).toBe(1);
		expect(manager._adaptiveScaleDecided).toBe(false);
		expect(manager._adaptiveScaleSamples).toEqual([]);
	});

	test("autorotation (motion moving) samples and steps down without resetting", () => {
		const manager = fakeManager(1, 0.5, "moving");
		manager.rotating = true;
		expect(decide(manager, 28)).toBeCloseTo(0.7, 5);
		expect(manager._adaptiveScaleDecided).toBe(true);
		adapt(manager, 28);
		expect(manager._adaptiveScale).toBeCloseTo(0.7, 5);
		expect(manager._adaptiveScaleSamples.length).toBe(1);
		expect(decide(manager, 28)).toBeCloseTo(0.6, 5);
	});

	test("autorotation with motion stopping keeps sampling and steps down", () => {
		const manager = fakeManager(1, 0.5, "stopping");
		manager.rotating = true;
		expect(decide(manager, 28)).toBeCloseTo(0.7, 5);
		expect(manager._adaptiveScaleDecided).toBe(true);
		adapt(manager, 28);
		expect(manager._adaptiveScale).toBeCloseTo(0.7, 5);
		expect(manager._adaptiveScaleSamples.length).toBe(1);
		expect(decide(manager, 28)).toBeCloseTo(0.6, 5);
	});

	test("when the autorotation stops with motion none, the scale resets to max", () => {
		const manager = fakeManager(1, 0.5, "moving");
		manager.rotating = true;
		decide(manager, 28);
		expect(manager._adaptiveScale).toBeCloseTo(0.7, 5);
		manager.rotating = false;
		manager._cameraMotion = "none";
		adapt(manager, 16);
		expect(manager._adaptiveScale).toBe(1);
		expect(manager._adaptiveScaleDecided).toBe(false);
		expect(manager._adaptiveScaleSamples).toEqual([]);
	});

	test("steps of 0.1 do not drift: after a jump to 0.7, fast samples end at exactly 1", () => {
		const manager = fakeManager(1, 0.5);
		expect(decide(manager, 28)).toBe(0.7);
		expect(decide(manager, 10)).toBe(0.8);
		expect(decide(manager, 10)).toBe(0.9);
		expect(decide(manager, 10)).toBe(1);
	});

	test("a max that is not on the grid is kept", () => {
		const manager = fakeManager(0.75, 0.5);
		expect(decide(manager, 28)).toBe(0.5);
		expect(decide(manager, 10)).toBe(0.6);
		expect(decide(manager, 10)).toBe(0.7);
		expect(decide(manager, 10)).toBe(0.75);
		expect(decide(manager, 10)).toBe(0.75);
	});

	test("the first two frames of a movement are not sampled", () => {
		const manager = fakeManager(1, 0.5);
		manager._adaptiveScaleSkip = 2;
		adapt(manager, 500);
		adapt(manager, 500);
		expect(manager._adaptiveScaleSamples).toEqual([]);
		expect(decide(manager, 16)).toBe(1);
		expect(manager._adaptiveScaleSkip).toBe(0);
	});

	test("motion none sets the skip again", () => {
		const manager = fakeManager(1, 0.5, "none");
		adapt(manager, 16);
		expect(manager._adaptiveScaleSkip).toBe(2);
	});

	function cameraStart(manager: Fake): void {
		(RenderingManager.prototype as any).onCameraStart.call(manager, "cam");
	}

	function dirty(manager: Fake): void {
		const motion = manager._cameraMotion;
		manager._cameraMotion = "moving";
		decide(manager, 28);
		manager._cameraMotion = motion;
		manager._lastMovingFrameSmall = true;
		manager._adaptiveScaleSkip = 0;
	}

	test("CAMERA_START with motion none resets and starts moving", () => {
		const manager = fakeManager(1, 0.5, "none");
		dirty(manager);
		cameraStart(manager);
		expect(manager._adaptiveScale).toBeUndefined();
		expect(manager._adaptiveScaleDecided).toBe(false);
		expect(manager._adaptiveScaleSamples).toEqual([]);
		expect(manager._lastMovingFrameSmall).toBe(false);
		expect(manager._adaptiveScaleSkip).toBe(2);
		expect(manager._cameraMotion).toBe("moving");
		expect(manager._movingCameraId).toBe("cam");
	});

	test("CAMERA_START during stopping continues the movement", () => {
		const manager = fakeManager(1, 0.5, "stopping");
		dirty(manager);
		cameraStart(manager);
		expect(manager._adaptiveScale).toBeCloseTo(0.7, 5);
		expect(manager._adaptiveScaleDecided).toBe(true);
		expect(manager._adaptiveScaleSkip).toBe(0);
		expect(manager._cameraMotion).toBe("moving");
	});

	test("CAMERA_START during a movement (autorotating) keeps the scale", () => {
		const manager = fakeManager(1, 0.5, "moving");
		manager.rotating = true;
		dirty(manager);
		cameraStart(manager);
		expect(manager._adaptiveScale).toBeCloseTo(0.7, 5);
		expect(manager._adaptiveScaleDecided).toBe(true);
		expect(manager._lastMovingFrameSmall).toBe(true);
		expect(manager._cameraMotion).toBe("moving");
	});

	function change(manager: Fake): void {
		(RenderingManager.prototype as any).render.call({
			...manager,
			onRenderRequest: () =>
				(RenderingManager.prototype as any).onRenderRequest.call(
					manager,
				),
		});
	}

	test("a change during autorotation starts again at renderScaleWhileMoving", () => {
		for (const motion of ["moving", "none", "stopping"] as Motion[]) {
			const manager = fakeManager(1, 0.5, motion);
			manager.rotating = true;
			dirty(manager);
			change(manager);
			expect(manager._adaptiveScale).toBeUndefined();
			expect(manager._adaptiveScaleDecided).toBe(false);
			expect(manager._adaptiveScaleSamples).toEqual([]);
			expect(manager._adaptiveScaleSkip).toBe(2);
		}
	});

	test("a change during a drag or without autorotation does not reset", () => {
		const dragging = fakeManager(1, 0.5, "moving");
		dirty(dragging);
		change(dragging);
		expect(dragging._adaptiveScale).toBeCloseTo(0.7, 5);
		const still = fakeManager(1, 0.5, "stopping");
		dirty(still);
		change(still);
		expect(still._adaptiveScale).toBeCloseTo(0.7, 5);
	});

	test("motion stopping keeps the scale and clears the samples", () => {
		const manager = fakeManager(1, 0.5);
		decide(manager, 28);
		adapt(manager, 28);
		expect(manager._adaptiveScaleSamples.length).toBe(1);
		manager._cameraMotion = "stopping";
		adapt(manager, 28);
		expect(manager._adaptiveScale).toBeCloseTo(0.7, 5);
		expect(manager._adaptiveScaleDecided).toBe(true);
		expect(manager._adaptiveScaleSamples).toEqual([]);
	});
});
