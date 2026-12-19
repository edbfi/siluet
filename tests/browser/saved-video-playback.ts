import { expect, type Locator, type Page } from "@playwright/test";

/** Request playback explicitly. An unsupported codec may immediately unmount the player. */
export async function loadSavedVideo(page: Page) {
	await page.getByRole("button", { name: "Load video", exact: true }).click();
	return page.getByLabel("Saved video playback");
}

/**
 * With the saved clip's native controls focused: seek by keyboard while paused, before any
 * playback, then play with Space to the end. No "can't play" note may appear.
 */
export async function seekThenPlay(page: Page, video: Locator) {
	expect(await video.evaluate((v: HTMLVideoElement) => v.autoplay)).toBe(false);
	if (!(await playsH264(video))) {
		// Playwright's Linux Firefox has no H.264 decoder: Gallery says so and keeps Download.
		await expect(
			page.getByText("This browser can't play this video.", { exact: false }),
		).toBeVisible();
		return false;
	}
	await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
	await watchNote(video);
	const duration = await video.evaluate((v: HTMLVideoElement) => {
		v.dataset.seeked = "0";
		v.addEventListener("seeked", () => {
			v.dataset.seeked = String(Number(v.dataset.seeked) + 1);
		});
		return v.duration;
	});
	await video.focus();
	await video.press("ArrowRight");
	await expect
		.poll(() =>
			video.evaluate((v: HTMLVideoElement) => ({
				seeked: Number(v.dataset.seeked) > 0,
				moved: v.currentTime > 0,
				paused: v.paused,
			})),
		)
		.toEqual({ seeked: true, moved: true, paused: true });
	await video.press("Space");
	await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
	await expect
		.poll(() => video.evaluate((v: HTMLVideoElement) => v.played.length && v.played.end(0)))
		.toBeGreaterThan(0);
	// Gallery says a clip cannot play when it ends with no frame shown, so play it to the end.
	// A keyboard seek may advance only a fraction of a 15-second clip.
	const timeout = Math.max(15_000, Math.ceil(duration * 1000) + 5000);
	await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.ended), { timeout }).toBe(true);
	// Gallery decides at the end only after two rendering turns, so wait them out first.
	await video.evaluate(
		() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
	);
	expect(await framesShown(video)).toBeGreaterThan(0);
	expect(await noteShown(video)).toBe(false);
}

/**
 * Record whether Gallery's status beside the player ever holds text from now on, and every
 * frame the player presents to the page.
 */
export const watchNote = (video: Locator) =>
	video.evaluate((v: HTMLVideoElement) => {
		const status = v.nextElementSibling;
		if (status?.getAttribute("role") !== "status") throw new Error("No status after the player");
		v.dataset.noteShown = String(Boolean(status.textContent?.trim()));
		new MutationObserver(() => {
			if (status.textContent?.trim()) v.dataset.noteShown = "true";
		}).observe(status, { childList: true, characterData: true, subtree: true });
		v.dataset.frames = "0";
		const count: VideoFrameRequestCallback = (_, frame) => {
			v.dataset.frameTime = String(frame.mediaTime);
			v.dataset.frames = String(Number(v.dataset.frames) + 1);
			v.requestVideoFrameCallback(count);
		};
		if (typeof v.requestVideoFrameCallback === "function") v.requestVideoFrameCallback(count);
	});
/** Whether the status beside the player held text since `watchNote`. */
export const noteShown = (video: Locator) =>
	video.evaluate((v: HTMLVideoElement) => v.dataset.noteShown !== "false");
/** Frames the player presented since `watchNote`. */
export const framesShown = (video: Locator) =>
	video.evaluate((v: HTMLVideoElement) => Number(v.dataset.frames));

/** Ask the player to play without waiting on a promise an engine may leave pending. */
export const startPlayback = (video: Locator) =>
	video.evaluate((v: HTMLVideoElement) => {
		v.play().catch((error: Error) => {
			v.dataset.playRejected = `${error.name}: ${error.message}`;
		});
	});

/** The player's media state, for a failure message. */
export const playerState = (video: Locator) =>
	video.evaluate((v: HTMLVideoElement) =>
		JSON.stringify({
			error: v.error?.code ?? null,
			playRejected: v.dataset.playRejected ?? null,
			networkState: v.networkState,
			readyState: v.readyState,
			paused: v.paused,
			ended: v.ended,
			currentTime: v.currentTime,
			duration: v.duration,
			size: [v.videoWidth, v.videoHeight],
			frameCallbacks: typeof v.requestVideoFrameCallback === "function",
			frames: v.dataset.frames ?? null,
			noteShown: v.dataset.noteShown ?? null,
			canPlay: v.canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"'),
		}),
	);

/** Whether this engine decodes the H.264 fixture clips at all. */
export const playsH264 = (video: Locator) =>
	video.evaluate((v: HTMLVideoElement) => v.canPlayType('video/mp4; codecs="avc1.42E01E"') !== "");

/** Linux WebKit ignores ArrowRight on native controls. Verify decoded playback after a seek. */
export async function checkOfflinePlayback(page: Page, video: Locator) {
	if (process.platform === "linux" && page.context().browser()?.browserType().name() === "webkit")
		await playAfterSeek(video, 1);
	else await seekThenPlay(page, video);
}

/** Seek while paused, then require a presented frame beyond the seek point. */
export async function playAfterSeek(video: Locator, target: number) {
	// A seek before metadata loads can finish at zero in WebKit.
	await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
	await watchNote(video);
	await video.evaluate((v: HTMLVideoElement, at) => {
		v.addEventListener(
			"seeked",
			() => {
				v.dataset.seeked = "yes";
			},
			{ once: true },
		);
		v.currentTime = at;
	}, target);
	await expect(video).toHaveAttribute("data-seeked", "yes");
	expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(target);
	await startPlayback(video);
	await expect
		.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
		.toBeGreaterThan(target);
	// Audio may advance the clock even if only the paused seek frame was decoded.
	await expect
		.poll(() => video.evaluate((v: HTMLVideoElement) => Number(v.dataset.frameTime)))
		.toBeGreaterThan(target);
	expect(await noteShown(video)).toBe(false);
	await video.evaluate((v: HTMLVideoElement) => v.pause());
}

/** Resizing the workspace must not change the file or move controls off the screen. */
export async function checkViewerFit(
	page: Page,
	video: Locator,
	loadingSize?: readonly [number, number],
) {
	const initial = page.viewportSize();
	const source = await video.evaluate(
		(v: HTMLVideoElement) => [v.currentSrc, v.videoWidth, v.videoHeight] as const,
	);
	const [nativeWidth, nativeHeight] = loadingSize ?? [source[1], source[2]];
	try {
		for (const [width, height] of [
			[320, 740],
			[900, 360],
			[2560, 1440],
		]) {
			await page.setViewportSize({ width, height });
			const size = await video.evaluate((v: HTMLVideoElement) => {
				const frame = v.closest("section")?.getBoundingClientRect();
				if (!frame) throw new Error("Missing Gallery viewer");
				const box = v.getBoundingClientRect();
				return {
					source: [v.currentSrc, v.videoWidth, v.videoHeight] as const,
					fit: getComputedStyle(v).objectFit,
					overflow: document.documentElement.scrollWidth - innerWidth,
					offset: Math.abs(box.left + box.right - frame.left - frame.right) / 2,
					width: box.width,
					height: box.height,
					space: frame.width,
				};
			});
			expect(size.source).toEqual(source);
			expect(size.fit).toBe("contain");
			expect(size.overflow).toBeLessThanOrEqual(1);
			expect(size.height).toBeLessThan(height);
			expect(size.width).toBeLessThanOrEqual(size.space + 1);
			expect(size.offset).toBeLessThan(2);
			const expected = Math.min(
				nativeWidth,
				size.space,
				(height * 0.75 * nativeWidth) / nativeHeight,
			);
			expect(Math.abs(size.width - expected)).toBeLessThan(2);
			expect(Math.abs(size.height - (expected * nativeHeight) / nativeWidth)).toBeLessThan(2);
		}
	} finally {
		if (initial) await page.setViewportSize(initial);
	}
}
