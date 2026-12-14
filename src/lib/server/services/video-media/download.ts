import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { deliveryResponse, direct } from "../gallery/download";
import { check } from "./errors";
import { videoByteLimit } from "./limits";

// A refused transfer is a failed download; only a file over the size limit is unsupported.
function ensure(condition: unknown): asserts condition {
	if (!condition) throw new Error("The video transfer was refused.");
}

export type VideoDelivery = { url: string; fallback: string | null };
/** Download one video within 60 seconds. A caller `signal` (shutdown) aborts the transfer. */
export async function downloadVideo(
	source: VideoDelivery,
	path: string,
	transport = direct,
	signal?: AbortSignal,
	stopped?: () => Promise<boolean>,
) {
	const timeout = AbortSignal.timeout(60_000);
	const budget = signal ? AbortSignal.any([timeout, signal]) : timeout;
	const response = await deliveryResponse(source, transport, budget, undefined, stopped);
	const length = response.headers.get("content-length");
	const encoding = response.headers.get("content-encoding");
	const body = response.body;
	ensure(body);
	const reader = body.getReader();
	const abort = () => {
		void reader.cancel().catch(() => {});
	};
	budget.addEventListener("abort", abort, { once: true });
	try {
		ensure(
			response.status === 200 &&
				!response.headers.has("content-range") &&
				(!encoding || encoding.toLowerCase() === "identity"),
		);
		ensure(length === null || /^\d+$/.test(length));
		check(length === null || Number(length) <= videoByteLimit, "file size");
		const file = await open(path, "wx", 0o600);
		let size = 0;
		const digest = createHash("sha256");
		try {
			for (;;) {
				budget.throwIfAborted();
				const part = await reader.read();
				if (part.done) break;
				size += part.value.length;
				check(size <= videoByteLimit, "file size");
				digest.update(part.value);
				await file.writeFile(part.value);
			}
			budget.throwIfAborted();
			ensure(size > 0 && (length === null || size === Number(length)));
			await file.sync();
			return { size, digest: digest.digest("hex") };
		} finally {
			await file.close();
		}
	} finally {
		budget.removeEventListener("abort", abort);
		// A stream that already failed rejects cancel(); keep the original error.
		await reader.cancel().catch(() => {});
	}
}
