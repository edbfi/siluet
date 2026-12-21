import { revisionHeader } from "#lib/components/media/private-media.ts";
import type { SessionInit } from "#lib/shared/owner/authenticated-fetch.ts";
import { sessionClient } from "#lib/shared/owner/session-client.ts";
import { css } from "#styled-system/css";
import { videoPath } from "./video-source";

let pending = Promise.resolve();

function posterTime(revision: string, duration: number) {
	return duration * (0.2 + (0.6 * Number.parseInt(revision.slice(0, 8), 16)) / 0xffffffff);
}

async function frame(source: string, revision: string, signal: AbortSignal) {
	const video = document.createElement("video");
	video.muted = true;
	video.playsInline = true;
	video.preload = "metadata";
	// WebKit reports a completed seek but paints black unless this decoder has
	// a rendered box in the viewport. Keep it inert and transparent throughout.
	video.inert = true;
	video.className = css({
		position: "fixed",
		top: "0",
		left: "0",
		width: "1px",
		height: "1px",
		opacity: 0,
		pointerEvents: "none",
	});
	document.body.append(video);
	const wait = (event: string) =>
		new Promise<void>((resolve, reject) => {
			signal.throwIfAborted();
			video.addEventListener(event, () => resolve(), { once: true, signal });
			video.onerror = reject;
			signal.addEventListener("abort", () => reject(signal.reason), { once: true });
		});
	try {
		const metadata = wait("loadedmetadata");
		video.src = source;
		await metadata;
		const { duration, videoWidth: w, videoHeight: h } = video;
		const side = Math.min(w / 4, h / 3);
		if (!side || !Number.isFinite(duration) || duration <= 0) return;
		const canvas = document.createElement("canvas");
		const scale = Math.min(160, Math.floor(side));
		canvas.width = scale * 4;
		canvas.height = scale * 3;
		const context = canvas.getContext("2d");
		if (!context || !scale) return;
		const time = posterTime(revision, duration);
		const offset = Math.min(0.5, duration * 0.08);
		for (const position of [time, time + (time > duration / 2 ? -offset : offset)]) {
			const sought = wait("seeked");
			video.currentTime = position;
			await sought;
			context.drawImage(
				video,
				(w - side * 4) / 2,
				(h - side * 3) / 2,
				side * 4,
				side * 3,
				0,
				0,
				canvas.width,
				canvas.height,
			);
			// A flat frame is a poor preview. Try just one nearby frame.
			const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
			if (data.some((value, i) => Math.abs(value - data[i % 4]) > 12)) break;
		}
		return canvas;
	} finally {
		video.remove();
		video.removeAttribute("src");
		video.load();
	}
}

// The page can be frozen before toBlob calls back. The decoder has already
// been released, and cancellation must free the queue for the next viewing.
async function encodeFrame(canvas: HTMLCanvasElement, signal: AbortSignal) {
	const encode = (mime: string) =>
		new Promise<Blob | null>((resolve) => {
			signal.throwIfAborted();
			const cancel = () => resolve(null);
			signal.addEventListener("abort", cancel, { once: true });
			canvas.toBlob(
				(blob) => {
					signal.removeEventListener("abort", cancel);
					resolve(blob);
				},
				mime,
				0.86,
			);
		});
	const webp = await encode("image/webp").catch(() => null);
	const result = webp?.type === "image/webp" ? webp : await encode("image/jpeg");
	if (
		result &&
		(result.type === "image/jpeg" || result.type === "image/webp") &&
		result.size <= 512 * 1024
	)
		return result;
}

/** Observe the first presented picture. Only the detached decoder ever seeks. */
export function capturePoster(
	player: HTMLVideoElement,
	src: string,
	revision: string,
	settled?: () => void,
) {
	const poster = videoPath(src, revision, "poster");
	if (!poster) return;
	const stop = new AbortController();
	const session = sessionClient().bound()?.sessionId;
	const capture = () => {
		const source = player.currentSrc;
		// A presented frame already proves video playback. Only the loadeddata fallback can be audio alone.
		if (!source || !session || (id === undefined && !player.videoWidth)) return;
		pending = pending
			.then(async () => {
				stop.signal.throwIfAborted();
				const { signal } = stop;
				const timer = setTimeout(() => stop.abort(), 15_000);
				try {
					const canvas = await frame(source, revision, signal);
					const body = canvas && (await encodeFrame(canvas, signal));
					if (!body || signal.aborted) return;
					const init: SessionInit = {
						method: "POST",
						body,
						headers: { [revisionHeader]: revision },
						signal,
						siluetSession: session,
					};
					const response = await fetch(poster, init);
					if (response.status === 204 || response.status === 409) settled?.();
				} finally {
					clearTimeout(timer);
				}
			})
			.catch(() => {
				/* The play symbol remains available. */
			});
	};
	const id = player.requestVideoFrameCallback?.(capture);
	if (id === undefined)
		player.addEventListener("loadeddata", capture, { once: true, signal: stop.signal });
	return () => {
		stop.abort();
		if (id !== undefined) player.cancelVideoFrameCallback(id);
	};
}
