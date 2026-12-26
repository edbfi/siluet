import type { SessionClient } from "../session/session-client";

const script = "/service-worker.js";
const controlMs = 2500;

/** This page is under Siluet's own worker, and not one another app left at this address. */
function controlled(container: ServiceWorkerContainer) {
	return container.controller?.scriptURL === new URL(script, location.origin).href;
}

let start: (() => Promise<boolean>) | undefined;
let control: Promise<boolean> | undefined;

/**
 * Answer the worker that adds this tab's bearer to `/media/` requests. Call once, when the page starts.
 *
 * It is registered when a page first shows a file. A browser holds back every request of a page whose
 * worker is still starting, so a first visit that moves on to setup at once must not start one.
 */
export function answerMediaWorker(client: SessionClient, dev: boolean) {
	const container = navigator.serviceWorker;
	if (!container) return;
	container.addEventListener("message", async ({ source, data, ports: [port] }) => {
		if (!port || !controlled(container) || source !== container.controller) return;
		const rejected = typeof data?.rejected === "string" ? data.rejected : null;
		port.postMessage(await client.mediaBearer(rejected).catch(() => null));
	});
	container.startMessages();
	start = () => takeControl(container, dev).catch(() => false);
}

async function takeControl(container: ServiceWorkerContainer, dev: boolean) {
	const changed = new Promise<void>((resolve) => {
		container.addEventListener("controllerchange", () => {
			if (controlled(container)) resolve();
		});
	});
	await container.register(script, { type: dev ? "module" : "classic", updateViaCache: "none" });
	if (controlled(container)) return true;
	// After a forced reload the worker is active but does not control the page until it is asked to.
	void container.ready.then(({ active }) => active?.postMessage("claim"));
	const late = new Promise<void>((resolve) => setTimeout(resolve, controlMs));
	await Promise.race([changed, late]);
	return controlled(container);
}

/** Whether `/media/` addresses work in this page. Set none before this answers. */
export function mediaReady() {
	control ??= start?.();
	return control ?? Promise.resolve(false);
}
