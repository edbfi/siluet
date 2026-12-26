const maxWidth = 640;
const captureMs = 15_000;

/** Every pixel is nearly the same, as in a fade or a black opening. */
function isFlat({ data }: ImageData) {
	return !data.some((value, i) => Math.abs(value - data[i % 4]) > 12);
}

/**
 * Take a still from a video for its preview, as a WebP or JPEG file. Null when the browser cannot
 * show the video or save a picture from it.
 */
export async function capturePoster(url: string, signal?: AbortSignal): Promise<Blob | null> {
	const late = AbortSignal.timeout(captureMs);
	const stop = signal ? AbortSignal.any([signal, late]) : late;
	const video = document.createElement("video");
	video.muted = true;
	video.playsInline = true;
	video.preload = "auto";
	video.inert = true;
	// WebKit paints black from a player without a box in the window, so it gets one nobody sees.
	Object.assign(video.style, {
		position: "fixed",
		top: "0",
		left: "0",
		width: "1px",
		height: "1px",
		opacity: "0",
		pointerEvents: "none",
	});
	const wait = (event: string) =>
		new Promise<void>((resolve, reject) => {
			const fail = () => reject(new Error("The video cannot be shown."));
			if (stop.aborted) fail();
			stop.addEventListener("abort", fail, { once: true });
			video.addEventListener("error", fail, { once: true });
			video.addEventListener(event, () => resolve(), { once: true });
		});
	document.body.append(video);
	try {
		const loaded = wait("loadeddata");
		video.src = url;
		await loaded;
		const { duration, videoWidth, videoHeight } = video;
		if (!videoWidth || !Number.isFinite(duration)) return null;
		const canvas = document.createElement("canvas");
		const scale = Math.min(1, maxWidth / videoWidth);
		canvas.width = Math.max(1, Math.round(videoWidth * scale));
		canvas.height = Math.max(1, Math.round(videoHeight * scale));
		const context = canvas.getContext("2d");
		if (!context) return null;
		for (const place of [0.3, 0.6]) {
			const sought = wait("seeked");
			video.currentTime = duration * place;
			await sought;
			context.drawImage(video, 0, 0, canvas.width, canvas.height);
			if (!isFlat(context.getImageData(0, 0, canvas.width, canvas.height))) break;
		}
		const encode = (type: string) =>
			new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.86));
		const webp = await encode("image/webp");
		return webp?.type === "image/webp" ? webp : await encode("image/jpeg");
	} catch {
		return null;
	} finally {
		video.remove();
		video.removeAttribute("src");
		video.load();
	}
}
