import { createHash } from "node:crypto";
import { type FileHandle, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { SaxesParser } from "saxes";
import { databaseFull } from "../../db/database-error";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { closeAfterFailure, diskFull, reserveDisk, ScratchFull } from "../media-staging/disk-space";
import type { VideoDelivery } from "../video-media/download";
import {
	DeliveryPolicyError,
	DeliveryStopped,
	DeliveryUnavailable,
	deliveryResponse,
	type Transport,
} from "./download";
import { syncDirectory } from "./storage";

type Delivery = ({ kind: "image"; url: string } | ({ kind: "video" } & VideoDelivery)) & {
	syncDiscard?: boolean;
	reserveDestination?: (url: string) => boolean;
};
export type CaptureBudget = { bytes: number; headersMs: number; stallMs: number; totalMs: number };

const refused = () => new Error("The result transfer failed.");

export class CaptureCleanupFailed extends Error {
	constructor(
		readonly retry: () => Promise<void>,
		readonly disk: boolean,
	) {
		super("Could not remove the partial result.");
	}
}

export function captureDiskFull(error: unknown) {
	return (
		diskFull(error) || databaseFull(error) || (error instanceof CaptureCleanupFailed && error.disk)
	);
}

function deliveryHeaders({ status, headers }: Response, kind: Delivery["kind"], limit: number) {
	const length = headers.get("content-length");
	const mime = headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
	const encoding = headers.get("content-encoding");
	if (
		status !== 200 ||
		headers.has("content-range") ||
		(encoding !== null && encoding.toLowerCase() !== "identity") ||
		(mime !== undefined &&
			mime !== "application/octet-stream" &&
			mime !== "binary/octet-stream" &&
			!(kind === "video" && mime === "application/mp4") &&
			!(mime.startsWith(`${kind}/`) && /^[a-z]+\/[\w.+-]+$/.test(mime)))
	)
		throw refused();
	if (length !== null && (!/^\d+$/.test(length) || Number(length) < 1 || Number(length) > limit))
		throw refused();
	return { length: length === null ? null : Number(length), svg: mime === "image/svg+xml" };
}

type Transfer = {
	syncDiscard?: boolean;
	reader: ReadableStreamDefaultReader<Uint8Array>;
	length: number | null;
	svg: boolean;
	limit: number;
	check(): void;
	progress(): void;
	endBody(): void;
};

// A binary size field can look like "<a" or "{}" in UTF-16. Check the
// tag boundary and parse complete JSON documents within the sniffing window.
function documentPrefix(text: string, truncated: boolean) {
	if (/^<(?:[a-z][\w:.-]*(?=[\s/>])|!--|!doctype\s|\?xml\s)/i.test(text)) return true;
	if (!text.startsWith("{") && !text.startsWith("[")) return false;
	if (truncated) {
		// UTF-16 NULs inside a decoded string cannot be part of a JSON document.
		return !text.includes("\0") && /^(?:\{\s*"|\[\s*(?:["{[]|-?\d|true|false|null))/.test(text);
	}
	try {
		JSON.parse(text);
		return true;
	} catch {
		return false;
	}
}

// Only inspect the root in the bounded prefix. This does not verify the file for display.
function svgRoot(start: Buffer) {
	const encoding = start[0] === 0xff ? "utf-16le" : start[0] === 0xfe ? "utf-16be" : "utf-8";
	const parser = new SaxesParser({ xmlns: true });
	// Keep declared entity names literal. Never expand a DTD or infer a namespace from one.
	parser.on("doctype", (doctype) => {
		for (const [, name] of doctype.matchAll(/<!ENTITY\s+([^\s%]+)\s/g))
			parser.ENTITIES[name] ??= `&${name};`;
	});
	let svg: boolean | undefined;
	parser.on("opentag", ({ local, uri }) => {
		svg = local === "svg" && uri === "http://www.w3.org/2000/svg";
	});
	// Stop at the root. Content such as entity references belongs to classification.
	for (const char of new TextDecoder(encoding).decode(start)) {
		parser.write(char);
		if (svg !== undefined) return svg;
	}
	return false;
}

async function stream(
	file: FileHandle,
	disk: ReturnType<typeof reserveDisk>,
	{ reader, length, limit, svg, check, progress, endBody }: Transfer,
) {
	let size = 0;
	const digest = createHash("sha256");
	const prefix = Buffer.alloc(512);
	for (;;) {
		check();
		const part = await reader.read();
		check();
		if (part.done) break;
		const bytes = part.value;
		if (!(bytes instanceof Uint8Array) || bytes.length > (length ?? limit) - size) throw refused();
		if (!bytes.length) continue;
		progress();
		if (length === null) disk.grow(size + bytes.length);
		if (size < prefix.length) prefix.set(bytes.subarray(0, prefix.length - size), size);
		digest.update(bytes);
		await file.writeFile(bytes);
		disk.written(bytes.length);
		size += bytes.length;
	}
	if (!size || (length !== null && size !== length)) throw refused();
	endBody();
	// UTF-16 text contains binary NULs. Check both byte orders before applying
	// the MIME sniffing definition of a binary byte to a mislabeled response.
	const start = prefix.subarray(0, size);
	if (svg) {
		if (!svgRoot(start)) throw refused();
	} else if (
		(start[0] === 0xff && start[1] === 0xfe) ||
		(start[0] === 0xfe && start[1] === 0xff) ||
		!start.some((byte) => byte < 9 || (byte > 13 && byte < 27) || (byte > 27 && byte < 32)) ||
		/^(?:<|\{|\[)/.test(new TextDecoder().decode(start).trimStart()) ||
		["utf-16le", "utf-16be"].some((encoding) =>
			documentPrefix(new TextDecoder(encoding).decode(start).trimStart(), size > start.length),
		)
	)
		throw refused();
	await file.sync();
	if ((await file.stat()).size !== size) throw refused();
	return { size, digest: digest.digest("hex") };
}

// Keep only the outstanding cleanup and the shortage indication. A completed
// cleanup must not run again if the same name is later used by another writer.
export function cleanupCapture(discard: () => Promise<void>, disk = false) {
	let cleanup: Promise<void> | undefined;
	const retry = (): Promise<void> =>
		(cleanup ??= discard().catch((error: unknown) => {
			cleanup = undefined;
			disk ||= captureDiskFull(error);
			throw new CaptureCleanupFailed(retry, disk);
		}));
	return retry();
}

async function saveAttempt(installation: RuntimeInstallation, transfer: Transfer) {
	const { limit, length, check } = transfer;
	const path = join(installation.directory, `capture-${crypto.randomUUID()}.part`);
	const disk = reserveDisk(installation, installation.directory, limit, { initial: length ?? 0 });
	const file = await open(path, "wx", 0o600).catch((error) => {
		disk.release();
		throw error;
	});
	try {
		const result = await stream(file, disk, transfer).catch((error: unknown) =>
			closeAfterFailure(file, error),
		);
		await file.close();
		check();
		await syncDirectory(installation.directory);
		check();
		// All reserved bytes are now on disk. Publication owns the synced attempt.
		disk.release();
		return { path, ...result };
	} catch (error) {
		let partial = true;
		await cleanupCapture(async () => {
			if (partial) await rm(path, { force: true });
			partial = false;
			if (transfer.syncDiscard) await syncDirectory(installation.directory);
			disk.release();
		}, captureDiskFull(error));
		throw error;
	}
}

/** Receive an already authorized delivery. The caller owns the synced attempt on success. */
export async function captureOriginal(
	installation: RuntimeInstallation,
	source: Delivery,
	transport: Transport,
	shutdown: AbortSignal,
	{ bytes, headersMs, stallMs, totalMs }: CaptureBudget,
	stopped?: () => Promise<boolean>,
) {
	if (
		!Number.isSafeInteger(bytes) ||
		bytes < 1 ||
		[headersMs, stallMs, totalMs].some(
			(ms) => !Number.isSafeInteger(ms) || ms < 1 || ms > 2147483647,
		)
	)
		throw new RangeError("Invalid transfer budget.");
	const timeout = new AbortController();
	const signal = AbortSignal.any([
		runtimeEntry(installation).closing.signal,
		shutdown,
		timeout.signal,
	]);
	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
	const cancel = () => {
		void reader?.cancel().catch(() => {});
	};
	signal.addEventListener("abort", cancel, { once: true });
	const stop = () => {
		if (!signal.aborted) timeout.abort();
	};
	const end = performance.now() + totalMs;
	let until = end;
	let timer: ReturnType<typeof setTimeout> | undefined;
	function arm(ms: number) {
		clearTimeout(timer);
		const now = performance.now();
		until = Math.min(end, now + ms);
		if (until <= now) stop();
		else timer = setTimeout(stop, Math.ceil(until - now));
	}
	const check = () => {
		if (performance.now() >= until) stop();
		signal.throwIfAborted();
	};
	const progress = () => arm(stallMs);
	arm(headersMs);
	try {
		check();
		const response = await deliveryResponse(
			source.kind === "video"
				? source
				: { url: source.url, reserveDestination: source.reserveDestination },
			transport,
			signal,
			// Reserve half the shared header window for a fallback, even under a shorter total cap.
			Math.min(30_000, Math.floor(Math.min(headersMs, totalMs) / 2)),
			stopped,
		);
		if (!response.body) throw refused();
		reader = response.body.getReader();
		check();
		progress();
		// After EOF local sync and handoff are bounded only by the original total deadline.
		return await saveAttempt(installation, {
			syncDiscard: source.syncDiscard,
			reader,
			limit: bytes,
			...deliveryHeaders(response, source.kind, bytes),
			check,
			progress,
			endBody: () => arm(totalMs),
		});
	} catch (error) {
		if (error instanceof CaptureCleanupFailed || error instanceof DeliveryPolicyError) throw error;
		if (stopped && error instanceof DeliveryStopped) throw error;
		if (stopped && source.kind === "video" && error instanceof DeliveryUnavailable) throw error;
		if (captureDiskFull(error)) throw new ScratchFull();
		if (timeout.signal.aborted) throw new Error("The result transfer timed out.");
		if (signal.aborted) throw new Error("The result transfer was cancelled.");
		throw refused();
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", cancel);
		cancel();
		reader?.releaseLock();
	}
}
