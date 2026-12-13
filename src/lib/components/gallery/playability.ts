import type { Attachment } from "svelte/attachments";

/** Show the fallback note after this much visible playback without a frame. */
export const pictureWaitMs = 3000;

export type PlaybackIssue = "slow" | "failed" | null;

/**
 * A late frame clears a slow-start note. A media error or visible playback ending
 * without a picture signals failure. WebKit can play just the audio without an
 * error. Browsers without requestVideoFrameCallback report errors only.
 */
export function playability(report: (issue: PlaybackIssue) => void): Attachment<HTMLVideoElement> {
	return (video) => {
		const page = video.ownerDocument;
		const view = page.defaultView;
		const frames = typeof video.requestVideoFrameCallback === "function";
		let shown = false;
		let reported: PlaybackIssue = null;
		let request: number | null = null;
		let timer: ReturnType<typeof setTimeout> | null = null;
		let turn: number | null = null;
		const tell = (issue: PlaybackIssue) => {
			if (reported === issue) return;
			reported = issue;
			report(issue);
		};
		const stop = () => {
			if (timer !== null) clearTimeout(timer);
			timer = null;
		};
		const undefer = () => {
			if (turn !== null) view?.cancelAnimationFrame(turn);
			turn = null;
		};
		/**
		 * At the end, let a rendering turn pass before saying so: a frame composited up to the end
		 * delivers its callback first. Frame callbacks run before animation frames in a turn.
		 */
		const defer = () => {
			undefer();
			if (!view) return tell("failed");
			turn = view.requestAnimationFrame(() => {
				turn = view.requestAnimationFrame(() => {
					turn = null;
					tell("failed");
				});
			});
		};
		/** Wait for the first frame of the current source. */
		const watch = () => {
			if (!frames) return;
			if (request !== null) video.cancelVideoFrameCallback(request);
			request = video.requestVideoFrameCallback(() => {
				request = null;
				shown = true;
				stop();
				undefer();
				if (!video.error) tell(null);
			});
		};
		// Engines present no frames to a hidden page, and may skip them for a viewer off screen.
		const Observer = view?.IntersectionObserver;
		let onScreen = !Observer;
		const observer = Observer
			? new Observer((entries) => {
					// A batch can hold several entries for the video, oldest first.
					onScreen = entries.at(-1)?.isIntersecting ?? false;
					time();
				})
			: null;
		const attached = () => video.networkState !== video.NETWORK_EMPTY && video.currentSrc !== "";
		/** Time playback of an attached source, on screen, until a frame shows. */
		function time() {
			stop();
			if (!frames || shown || video.error || video.paused || !attached()) return;
			if (page.visibilityState !== "visible" || !onScreen) return;
			timer = setTimeout(() => {
				timer = null;
				tell("slow");
			}, pictureWaitMs);
		}
		const onError = () => {
			stop();
			undefer();
			tell("failed");
		};
		const onPlay = () => {
			undefer();
			time();
		};
		// A new source is judged afresh: playback requested before it carries on into it.
		const onLoad = () => {
			shown = false;
			undefer();
			tell(null);
			watch();
			time();
		};
		// Browsers pause with `ended` set, then fire `ended`.
		const onPause = () => {
			if (video.ended && (timer !== null || reported === "slow")) defer();
			stop();
		};
		const listeners = new AbortController();
		const options = { signal: listeners.signal };
		video.addEventListener("error", onError, options);
		video.addEventListener("loadstart", onLoad, options);
		video.addEventListener("play", onPlay, options);
		video.addEventListener("pause", onPause, options);
		video.addEventListener("ended", onPause, options);
		page.addEventListener("visibilitychange", time, options);
		observer?.observe(video);
		// An error raised before the viewer attached leaves the element in its error state.
		if (video.error) tell("failed");
		watch();
		time();
		return () => {
			stop();
			undefer();
			observer?.disconnect();
			if (request !== null) video.cancelVideoFrameCallback(request);
			listeners.abort();
		};
	};
}
