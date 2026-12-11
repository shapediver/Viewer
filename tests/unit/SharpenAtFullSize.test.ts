import {expect, test} from "@playwright/test";
import {RenderingEngine} from "../../rendering-engine/rendering-engine-threejs/src/RenderingEngine";
import {PostProcessingManager} from "../../rendering-engine/rendering-engine-threejs/src/managers/PostProcessingManager";
import {RenderingManager} from "../../rendering-engine/rendering-engine-threejs/src/managers/RenderingManager";

type Motion = "none" | "moving" | "stopping";

function fakeManager() {
	const postProcessingManager = {sharpenAtFullSize: true};
	const manager = {
		rotating: false,
		autoRotating: (): boolean => manager.rotating,
		_cameraMotion: "none" as Motion,
		_lastMovingFrameSmall: false,
		_renderingEngine: {postProcessingManager},
	};
	return manager;
}

function update(
	manager: ReturnType<typeof fakeManager>,
	trackBeauty: boolean,
	frameScale: number,
): boolean {
	(RenderingManager.prototype as any).updateSharpenAtFullSize.call(
		manager,
		trackBeauty,
		frameScale,
	);
	return manager._renderingEngine.postProcessingManager.sharpenAtFullSize;
}

function sharpenWeight(options: {
	filter?: string;
	scale: number;
	atFullSize: boolean;
}): number {
	const fake = {
		_renderingEngine: {renderScaleFilter: options.filter ?? "sharp"},
		_singleFrame: false,
		_renderScale: options.scale,
		sharpenAtFullSize: options.atFullSize,
		_temporalAntiAliasingPass: {sharpenWeight: 0.6},
	};
	return (PostProcessingManager.prototype as any).sharpenWeight.call(fake);
}

function scalesWhileMoving(max: number, min: number): boolean {
	const getter = Object.getOwnPropertyDescriptor(
		RenderingEngine.prototype,
		"scalesWhileMoving",
	)!.get!;
	return getter.call({
		_renderScaleWhileMoving: max,
		_renderScaleWhileMovingMin: min,
	});
}

test.describe("sharpenWeight (SS-10881)", () => {
	test("is 1 below full size whatever sharpenAtFullSize is", () => {
		for (const atFullSize of [false, true])
			expect(sharpenWeight({scale: 0.7, atFullSize})).toBe(1);
	});

	test("is 0 at full size without sharpenAtFullSize", () => {
		expect(sharpenWeight({scale: 1, atFullSize: false})).toBe(0);
	});

	test("is the temporal pass weight at full size with sharpenAtFullSize", () => {
		expect(sharpenWeight({scale: 1, atFullSize: true})).toBe(0.6);
	});

	test("is 0 with the bicubic filter", () => {
		for (const scale of [0.7, 1])
			expect(
				sharpenWeight({filter: "bicubic", scale, atFullSize: true}),
			).toBe(0);
	});
});

test.describe("updateSharpenAtFullSize (SS-10881)", () => {
	test("a move that went small and back to full size does not sharpen at the stop", () => {
		const manager = fakeManager();
		manager._cameraMotion = "moving";
		expect(update(manager, true, 1)).toBe(false);
		expect(update(manager, true, 0.8)).toBe(true);
		expect(update(manager, true, 1)).toBe(false);
		manager._cameraMotion = "stopping";
		expect(update(manager, true, 1)).toBe(false);
	});

	test("a last moving frame below full size sharpens during stopping and none", () => {
		const manager = fakeManager();
		manager._cameraMotion = "moving";
		update(manager, true, 1);
		expect(update(manager, true, 0.7)).toBe(true);
		manager._cameraMotion = "stopping";
		expect(update(manager, true, 1)).toBe(true);
		expect(update(manager, true, 1)).toBe(true);
		manager._cameraMotion = "none";
		expect(update(manager, true, 1)).toBe(true);
	});

	test("trackBeauty false does not change it", () => {
		const manager = fakeManager();
		manager._cameraMotion = "moving";
		update(manager, true, 0.7);
		expect(update(manager, false, 1)).toBe(true);
		manager._lastMovingFrameSmall = false;
		expect(update(manager, false, 0.7)).toBe(false);
	});

	test("autorotating frames count as moving", () => {
		const manager = fakeManager();
		manager.rotating = true;
		manager._cameraMotion = "moving";
		expect(update(manager, true, 0.7)).toBe(true);
		expect(update(manager, true, 1)).toBe(false);
		expect(update(manager, true, 0.7)).toBe(true);
	});

	test("autorotation with motion stopping still tracks the last moving frame", () => {
		const manager = fakeManager();
		manager.rotating = true;
		manager._cameraMotion = "stopping";
		expect(update(manager, true, 0.7)).toBe(true);
		expect(update(manager, true, 1)).toBe(false);
		// without autorotation the stopping frames keep the last value
		manager.rotating = false;
		expect(update(manager, true, 0.7)).toBe(false);
	});
});

test.describe("startBeautyRendering (SS-10881)", () => {
	function fakeBeauty(scalesWhileMoving: boolean) {
		let activated = 0;
		const manager = {
			_cameraMotion: "moving" as Motion,
			_softShadowRenderingActive: false,
			_softShadowRenderingDurationActive: -1,
			_beautyFadeLastStep: -1,
			_activeRendering: false,
			_renderingEngine: {
				ambientOcclusionWhileMoving: true,
				softShadowsWhileMoving: true,
				scalesWhileMoving,
			},
			cameraMoving: (): boolean => true,
			activateBeautyRenderShaders: (): number => ++activated,
			activated: () => activated,
		};
		return manager;
	}

	function start(manager: ReturnType<typeof fakeBeauty>): void {
		(RenderingManager.prototype as any).startBeautyRendering.call(manager);
	}

	test("waits for the camera to stop while the moving frames may be small", () => {
		const manager = fakeBeauty(true);
		start(manager);
		expect(manager._softShadowRenderingActive).toBe(false);
		expect(manager.activated()).toBe(0);
	});

	test("starts while moving when the frames are never small", () => {
		const manager = fakeBeauty(false);
		start(manager);
		expect(manager._softShadowRenderingActive).toBe(true);
		expect(manager.activated()).toBe(1);
	});
});

test.describe("scalesWhileMoving (SS-10881)", () => {
	test("is false only when the whole range is at full size", () => {
		expect(scalesWhileMoving(1, 1)).toBe(false);
		expect(scalesWhileMoving(1, 0.5)).toBe(true);
		expect(scalesWhileMoving(0.7, 1)).toBe(true);
		expect(scalesWhileMoving(0.7, 0.7)).toBe(true);
		expect(scalesWhileMoving(1, 0.1)).toBe(true);
	});
});
