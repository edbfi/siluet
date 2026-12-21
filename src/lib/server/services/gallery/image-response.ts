import { mediaHeaders } from "../../http/security-headers";
import type { VideoGuard } from "./video-response";

type ImageGuard = {
	signal: AbortSignal;
	enabled: () => boolean;
	release?: VideoGuard["release"];
};

/** A saved image read into memory under one of the route's read permits. */
export type OpenedImage = {
	positioned?: true;
	guard?: ImageGuard;
	mime: "image/png" | "image/jpeg" | "image/webp";
	size: number;
	/** The verified bytes; null once the response finished with them. */
	bytes: Buffer | null;
	/** Frees the read permit. Calling it again does nothing. */
	release: () => void;
};

/** A response body that nobody reads for this long errors, freeing its permit and buffer. */
export const imageIdleMs = 60_000;
const sliceBytes = 65_536;

/**
 * The saved image's headers with its exact length under `length`. Bun 1.5.0 drops a set
 * `Content-Length` from a JavaScript stream body, so a GET declares the verified length as
 * `X-Siluet-Length`, which the tab reserves (private-media.ts); a HEAD keeps `Content-Length`.
 */
const headers = (
	image: Pick<OpenedImage, "mime" | "size">,
	url: URL,
	filename: string,
	length: "content-length" | "x-siluet-length",
) => ({
	...mediaHeaders("image"),
	"content-type": image.mime,
	[length]: String(image.size),
	"content-disposition":
		url.searchParams.get("download") === "1" ? `attachment; filename="${filename}"` : "inline",
});

/** HEAD: the saved image's headers, from its row and file size alone. */
export function imageHead(image: Pick<OpenedImage, "mime" | "size">, url: URL, filename: string) {
	return new Response(null, { headers: headers(image, url, filename, "content-length") });
}

/**
 * Stream an opened image in 64 KiB slices as the client pulls them, so a paused client applies
 * backpressure. Finishing, a cancel (Bun's idle timeout on a stalled socket) or 60 s without a
 * pull release the permit and drop the buffer. A default stream, not a byte stream, which would
 * transfer the shared buffer away.
 */
export function imageResponse(image: OpenedImage, url: URL, filename: string, guard = image.guard) {
	let offset = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let abort: () => void;
	let finished = false;
	const finish = () => {
		if (finished) return;
		finished = true;
		guard?.signal.removeEventListener("abort", abort);
		clearTimeout(timer);
		image.bytes = null;
		image.release();
	};
	const arm = (controller: ReadableStreamDefaultController<Uint8Array>) => {
		clearTimeout(timer);
		timer = setTimeout(() => {
			controller.error(new Error("The saved image was not read in time."));
			finish();
		}, imageIdleMs);
	};
	const body = new ReadableStream<Uint8Array>(
		{
			start(controller) {
				if (guard) {
					abort = () => {
						controller.error(new Error("Saved file unavailable."));
						finish();
					};
					if (guard.signal.aborted || !guard.enabled()) return abort();
					guard.signal.addEventListener("abort", abort, { once: true });
				}
				arm(controller);
			},
			async pull(controller) {
				const bytes = image.bytes;
				if (!bytes || offset >= bytes.length) {
					controller.close();
					finish();
					return;
				}
				const end = Math.min(offset + sliceBytes, bytes.length);
				const last = end === bytes.length;
				const enqueue = () => {
					if (finished) return;
					if (guard && (guard.signal.aborted || !guard.enabled())) return abort();
					controller.enqueue(bytes.subarray(offset, end));
					offset = end;
					if (guard && last) {
						controller.close();
						finish();
					} else arm(controller);
				};
				if (!guard?.release) return enqueue();
				try {
					await guard.release(last, enqueue);
				} catch {
					abort();
				}
			},
			cancel: finish,
		},
		guard ? { highWaterMark: 0 } : undefined,
	);
	return new Response(body, { headers: headers(image, url, filename, "x-siluet-length") });
}
