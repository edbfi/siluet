import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { DeliveryStopped, deliveryResponse, direct } from "../gallery/download";
import { check } from "./errors";
import { videoByteLimit } from "./limits";

// A refused transfer is a failed download; only a file over the size limit is unsupported.
function ensure(condition: unknown): asserts condition {
	if (!condition) throw new Error("The video transfer was refused.");
}

// A stalled DNS lookup, request or body pull holds the sole video slot.
// Check the claim during the wait and again before accepting the result.
async function whileAuthorized<T extends object>(
	pending: Promise<T> | (() => Promise<T>),
	stopped: () => Promise<boolean>,
	budget: AbortSignal,
) {
	const aborted = Promise.withResolvers<never>();
	const abort = () => aborted.reject(budget.reason);
	const checkClaim = async () => {
		budget.throwIfAborted();
		if (await Promise.race([stopped(), aborted.promise])) throw new DeliveryStopped();
		budget.throwIfAborted();
	};
	budget.addEventListener("abort", abort, { once: true });
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		// Header requests already check the claim before each hop. Check again
		// before starting each body pull.
		if (typeof pending === "function") {
			await checkClaim();
			pending = pending();
		}
		for (;;) {
			const tick = new Promise<null>((resolve) => {
				timer = setTimeout(() => resolve(null), 200);
			});
			const part = await Promise.race([pending, tick, aborted.promise]);
			await checkClaim();
			if (part) return part;
		}
	} finally {
		clearTimeout(timer);
		budget.removeEventListener("abort", abort);
	}
}

export type VideoDelivery = {
	url: string;
	fallback: string | null;
	/** Reject an input echoed by a result CDN, including on an alternate download. */
	distinctOutput?: (url: string) => boolean;
};
/** Download one video within 60 seconds. A caller `signal` (shutdown) aborts the transfer. */
export async function downloadVideo(
	source: VideoDelivery,
	path: string,
	transport = direct,
	signal?: AbortSignal,
	stopped?: () => Promise<boolean>,
	checkStream = false,
) {
	const timeout = AbortSignal.timeout(60_000);
	const budget = signal ? AbortSignal.any([timeout, signal]) : timeout;
	const guard = checkStream && stopped;
	const controller = guard ? new AbortController() : null;
	const pending = deliveryResponse(
		source,
		transport,
		controller ? AbortSignal.any([budget, controller.signal]) : budget,
		undefined,
		stopped,
	);
	let response: Response;
	try {
		response = guard ? await whileAuthorized(pending, guard, budget) : await pending;
	} catch (error) {
		// Headers may have arrived during the final authority check.
		if (controller) {
			controller.abort();
			void pending.then((late) => late.body?.cancel()).catch(() => {});
		}
		throw error;
	}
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
				const part = guard
					? await whileAuthorized(() => reader.read(), guard, budget)
					: await reader.read();
				if (part.done) break;
				if (checkStream) budget.throwIfAborted();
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
	} catch (error) {
		controller?.abort();
		throw error;
	} finally {
		budget.removeEventListener("abort", abort);
		// A stalled extension source may also stall cancellation. Release the
		// slot as soon as the reader closes, even if the source is still cleaning up.
		if (checkStream) abort();
		else await reader.cancel().catch(() => {});
	}
}
