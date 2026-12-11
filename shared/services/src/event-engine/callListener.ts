import {Logger} from "../logger/Logger";

/**
 * Calls a listener so that an error in it does not stop the other listeners.
 * The error is logged with the event name and handed to the host
 * (`window.onerror` and global error reporting), like a native event target does.
 *
 * @param source the caller, used in the log message
 * @param eventName the name or type of the event
 * @param cb the call of the listener
 */
export function callListener(
	source: string,
	eventName: string,
	cb: () => void,
): void {
	try {
		cb();
	} catch (e) {
		Logger.instance.error(
			`${source}: A listener for "${eventName}" threw an error: ${e instanceof Error ? e.message : String(e)}`,
		);
		(globalThis as {reportError?: (e: unknown) => void}).reportError?.(e);
	}
}
