import {EventEngine, EVENTTYPE, EVENTTYPE_CAMERA, Logger} from "../src/index";

describe("EventEngine listener errors", () => {
	const instance = EventEngine.instance;
	const tokens: string[] = [];
	const globalWithReport = globalThis as {reportError?: unknown};
	let errorSpy: jest.SpyInstance;
	let reportError: jest.Mock;

	beforeEach(() => {
		errorSpy = jest
			.spyOn(Logger.instance, "error")
			.mockImplementation(() => undefined as never);
		// node has no reportError
		reportError = jest.fn();
		globalWithReport.reportError = reportError;
	});

	afterEach(() => {
		tokens.splice(0).forEach((t) => instance.removeListener(t));
		errorSpy.mockRestore();
		delete globalWithReport.reportError;
	});

	it("calls the second listener when the first one throws", () => {
		const second = jest.fn();
		const error = new Error("boom");
		tokens.push(
			instance.addListener(EVENTTYPE_CAMERA.CAMERA_MOVE, () => {
				throw error;
			}),
		);
		tokens.push(instance.addListener(EVENTTYPE_CAMERA.CAMERA_MOVE, second));

		expect(() =>
			instance.emitEvent(EVENTTYPE_CAMERA.CAMERA_MOVE, {viewportId: ""}),
		).not.toThrow();

		expect(second).toHaveBeenCalledTimes(1);
		expect(errorSpy).toHaveBeenCalledTimes(1);
		expect(errorSpy.mock.calls[0][0]).toContain(
			EVENTTYPE_CAMERA.CAMERA_MOVE,
		);
		expect(errorSpy.mock.calls[0][0]).toContain("boom");
		expect(reportError).toHaveBeenCalledWith(error);
	});

	it("still calls listeners of the parent type when a sub type listener throws", () => {
		const parent = jest.fn();
		tokens.push(
			instance.addListener(EVENTTYPE_CAMERA.CAMERA_MOVE, () => {
				throw new Error("boom");
			}),
		);
		tokens.push(instance.addListener(EVENTTYPE.CAMERA, parent));

		instance.emitEvent(EVENTTYPE_CAMERA.CAMERA_MOVE, {viewportId: ""});

		expect(parent).toHaveBeenCalledTimes(1);
	});
});
