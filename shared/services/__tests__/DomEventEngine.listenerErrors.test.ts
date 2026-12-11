import {DomEventEngine, IDomEventListener, Logger} from "../src/index";

const createListener = (): jest.Mocked<IDomEventListener> => ({
	onKeyDown: jest.fn(),
	onKeyUp: jest.fn(),
	onMouseWheel: jest.fn(),
	onPointerCancel: jest.fn(),
	onPointerDown: jest.fn(),
	onPointerEnd: jest.fn(),
	onPointerMove: jest.fn(),
	onPointerOut: jest.fn(),
	onPointerUp: jest.fn(),
});

describe("DomEventEngine listener errors", () => {
	const fakeEvent = {preventDefault: () => undefined};
	const globalWithWindow = globalThis as unknown as {window?: unknown};
	let engine: DomEventEngine;
	const globalWithReport = globalThis as {reportError?: unknown};
	let errorSpy: jest.SpyInstance;
	let reportError: jest.Mock;

	beforeEach(() => {
		// node has no reportError
		reportError = jest.fn();
		globalWithReport.reportError = reportError;
		// the engine registers key listeners on window, which does not exist in node
		globalWithWindow.window = {
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
		};
		errorSpy = jest
			.spyOn(Logger.instance, "error")
			.mockImplementation(() => undefined as never);
		engine = new DomEventEngine({
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
		} as unknown as HTMLCanvasElement);
	});

	afterEach(() => {
		engine.dispose();
		errorSpy.mockRestore();
		delete globalWithReport.reportError;
		delete globalWithWindow.window;
	});

	it("calls the second listener when the first one throws on pointermove", () => {
		const first = createListener();
		const second = createListener();
		const error = new Error("boom");
		first.onPointerMove.mockImplementation(() => {
			throw error;
		});
		engine.addDomEventListener(first);
		engine.addDomEventListener(second);

		expect(() =>
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(engine as any).onPointerMove(fakeEvent),
		).not.toThrow();

		expect(first.onPointerMove).toHaveBeenCalledTimes(1);
		expect(second.onPointerMove).toHaveBeenCalledTimes(1);
		expect(errorSpy).toHaveBeenCalledTimes(1);
		expect(errorSpy.mock.calls[0][0]).toContain("pointermove");
		expect(reportError).toHaveBeenCalledWith(error);
	});

	it("still calls onPointerEnd and the other listener when onPointerUp throws", () => {
		const first = createListener();
		const second = createListener();
		first.onPointerUp.mockImplementation(() => {
			throw new Error("boom");
		});
		engine.addDomEventListener(first);
		engine.addDomEventListener(second);

		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		(engine as any).onPointerUp(fakeEvent);

		expect(first.onPointerEnd).toHaveBeenCalledTimes(1);
		expect(second.onPointerUp).toHaveBeenCalledTimes(1);
		expect(second.onPointerEnd).toHaveBeenCalledTimes(1);
		expect(errorSpy).toHaveBeenCalledTimes(1);
		expect(errorSpy.mock.calls[0][0]).toContain("pointerup");
	});
});
