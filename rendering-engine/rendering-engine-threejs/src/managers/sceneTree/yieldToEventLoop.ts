/**
 * Let the browser paint and handle input before conversion continues.
 *
 * `scheduler.yield()` resumes ahead of other queued tasks where it exists.
 * A MessageChannel message is the fallback: unlike setTimeout it is not
 * clamped to 4 ms after a few nested calls.
 */
export function yieldToEventLoop(): Promise<void> {
	const scheduler = (
		globalThis as {scheduler?: {yield?: () => Promise<void>}}
	).scheduler;
	if (scheduler && typeof scheduler.yield === "function")
		return scheduler.yield();
	if (typeof MessageChannel !== "undefined")
		return new Promise((resolve) => {
			const channel = new MessageChannel();
			channel.port1.onmessage = () => {
				channel.port1.close();
				resolve();
			};
			channel.port2.postMessage(undefined);
		});
	return new Promise((resolve) => setTimeout(resolve, 0));
}
