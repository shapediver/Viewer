import {EventEngine, EVENTTYPE} from "@shapediver/viewer.shared.services";

import {SessionEngineCore} from "../src/implementation/SessionEngineCore";

/**
 * SS-10791: the `loadSdtf` setter attaches the sdTF late, retries once after
 * `handleError`, reports a second failure, and emits the load event once, but
 * not for a closed session.
 */

const setup = () => {
	const core = new SessionEngineCore({
		id: "s",
		ticket: "t",
		modelViewUrl: "https://fake.invalid",
		buildDate: "",
		buildVersion: "",
		loadSdtf: false,
	} as never);
	core.initialized = true;
	const internals = core as unknown as {
		_outputManager: {attachSdtf: () => Promise<void>};
		_utilsManager: {handleError: (e: unknown, report?: boolean) => unknown};
	};
	const events: string[] = [];
	const token = EventEngine.instance.addListener(
		EVENTTYPE.SESSION.SESSION_SDTF_DELAYED_LOADED,
		(e) => events.push((e as {sessionId: string}).sessionId),
	);
	const attach = jest.fn<Promise<void>, []>();
	const handleError = jest.fn<Promise<unknown>, [unknown, boolean?]>();
	internals._outputManager.attachSdtf = attach;
	internals._utilsManager.handleError = handleError;
	const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
	return {
		core,
		events,
		attach,
		handleError,
		settle,
		done: () => EventEngine.instance.removeListener(token),
	};
};

describe("SessionEngineCore loadSdtf setter (SS-10791)", () => {
	it("attaches and emits the event once", async () => {
		const t = setup();
		t.attach.mockResolvedValue(undefined);
		t.core.loadSdtf = true;
		await t.settle();
		expect(t.attach).toHaveBeenCalledTimes(1);
		expect(t.handleError).not.toHaveBeenCalled();
		expect(t.events).toEqual(["s"]);
		t.done();
	});

	it("attaches after one failure and handleError, emits once", async () => {
		const t = setup();
		t.attach
			.mockRejectedValueOnce(new Error("expired"))
			.mockResolvedValueOnce(undefined);
		t.handleError.mockResolvedValue(undefined);
		t.core.loadSdtf = true;
		await t.settle();
		expect(t.attach).toHaveBeenCalledTimes(2);
		expect(t.handleError).toHaveBeenCalledTimes(1);
		expect(t.handleError.mock.calls[0][1]).toBe(false);
		expect(t.events).toEqual(["s"]);
		t.done();
	});

	it("reports a second failure, no unhandled rejection, emits once", async () => {
		const t = setup();
		const unhandled = jest.fn();
		process.on("unhandledRejection", unhandled);
		const second = new Error("again");
		t.attach
			.mockRejectedValueOnce(new Error("first"))
			.mockRejectedValueOnce(second);
		// handleError reports and rethrows with report = true
		t.handleError.mockImplementation(async (_e, report) => {
			if (report) throw new Error("reported");
		});
		t.core.loadSdtf = true;
		await t.settle();
		process.off("unhandledRejection", unhandled);
		expect(t.attach).toHaveBeenCalledTimes(2);
		expect(t.handleError).toHaveBeenCalledTimes(2);
		expect(t.handleError.mock.calls[1]).toEqual([second, true]);
		expect(unhandled).not.toHaveBeenCalled();
		expect(t.events).toEqual(["s"]);
		t.done();
	});

	it("emits no event for a closed session", async () => {
		const t = setup();
		(t.core as unknown as {_closed: boolean})._closed = true;
		t.attach.mockResolvedValue(undefined);
		t.core.loadSdtf = true;
		await t.settle();
		expect(t.events).toEqual([]);
		t.done();
	});

	it("emits no event when it closes while loading", async () => {
		const t = setup();
		t.attach.mockImplementation(async () => {
			(t.core as unknown as {_closed: boolean})._closed = true;
		});
		t.core.loadSdtf = true;
		await t.settle();
		expect(t.events).toEqual([]);
		t.done();
	});
});
