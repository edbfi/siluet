import {
	MediaUnavailable,
	privateSource,
	readVideoRange,
} from "#lib/components/media/private-media.ts";
import { sessionClient } from "#lib/shared/owner/session-client.ts";

/** Derive both targets from the same verified video identity. */
export function videoPath(src: string, revision: string, target: "poster" | "playback") {
	const match = /^(\/gallery\/[\w-]+)\/media(?:\/1\/([a-f0-9]{32}))?$/.exec(src);
	if (!match || (match[2] ? match[2] !== revision : !/^[a-f0-9]{64}$/.test(revision))) return;
	return `${match[1]}/${target}${match[2] ? `/1/${revision}` : ""}`;
}

/** Only this mounted, signed-in Gallery detail may answer its own player's requests. */
export function videoSource(
	video: HTMLVideoElement,
	src: string,
	size: number,
	failed: () => void,
	revision: string,
) {
	const worker = navigator.serviceWorker;
	const bounded = () => privateSource(src, "video/mp4", "video", { failed, revision })(video);
	let release: ReturnType<typeof bounded>;
	function reset() {
		release?.();
		video.removeAttribute("src");
		video.load();
	}
	const path = videoPath(src, revision, "playback");
	if (!path) {
		failed();
		return reset;
	}
	if (!worker || !AbortSignal.any || !Promise.withResolvers) {
		release = bounded();
		return reset;
	}
	const page = new AbortController();
	const { signal } = page;
	const client = sessionClient();
	const generation = client.remountKey;
	const session = client.bound()?.sessionId;
	const stale = () =>
		client.leaving || client.remountKey !== generation || client.bound()?.sessionId !== session;
	let requested = false;

	async function respond({ source, data, ports }: MessageEvent) {
		const port = ports[0];
		if (
			!port ||
			!worker.controller ||
			source !== worker.controller ||
			data?.path !== path ||
			stale()
		)
			return;
		requested = true;
		const read = new AbortController();
		const pending = AbortSignal.any([signal, read.signal]);
		port.onmessage = () => read.abort();
		try {
			const result = await readVideoRange(src, size, data.range, pending, revision);
			port.postMessage(stale() || signal.aborted ? null : result);
		} catch (error) {
			if (error instanceof MediaUnavailable && !pending.aborted) failed();
			port.postMessage(null);
		} finally {
			port.close();
		}
	}
	function fallback(event?: Event) {
		// Only a missing bridge falls back. A refused or interrupted authenticated read
		// must never turn into an automatic whole-file retry.
		if (requested || signal.aborted) return;
		event?.stopImmediatePropagation();
		page.abort();
		video.removeAttribute("src");
		release = bounded();
	}
	const start = () => {
		clearTimeout(timer);
		worker.addEventListener("message", respond, { signal });
		video.addEventListener("error", fallback, { signal, capture: true });
		video.src = path;
	};
	const timer = setTimeout(fallback, 2500);
	if (worker.controller) start();
	else {
		worker.addEventListener("controllerchange", start, { signal, once: true });
		worker
			.register("/service-worker.js", { type: import.meta.env.DEV ? "module" : "classic" })
			.then(({ active }) => active?.postMessage("claim"))
			.catch(() => fallback());
	}
	function stop() {
		clearTimeout(timer);
		page.abort();
		reset();
	}
	const unsubscribe = client.subscribe(() => {
		if (stale()) stop();
	});
	return () => {
		unsubscribe();
		stop();
	};
}
