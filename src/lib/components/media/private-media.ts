import type { Attachment } from "svelte/attachments";
import { largestImageBytes, thumbnailByteLimit } from "#lib/shared/gallery/limits.ts";
import { byteRange } from "#lib/shared/media/range.ts";
import type { SessionInit } from "#lib/shared/owner/authenticated-fetch.ts";
import { sessionClient } from "#lib/shared/owner/session-client.ts";

/**
 * Private media reaches the page only through authenticated reads, never as a URL another page
 * could open ([browser key sessions](../../../../docs/SPEC-browser-key.md#media)).
 */
const MiB = 1024 * 1024;
export const mediaLimits = {
	video: 64 * MiB,
	image: largestImageBytes,
	staged: 32_000_000,
	thumbnail: thumbnailByteLimit,
} as const;
export type MediaKind = keyof typeof mediaLimits;
/** Per tab: reads in flight and bytes held. */
const maxReads = 4;
/**
 * The tab's read cap: bytes held and in flight. A measured constant (D5): two of the largest
 * images (257 MiB each, the 8K profile's) and one standard 80 MiB image, so a shown file and a
 * download of the largest kind always fit, and a held standard download never blocks the largest.
 * Gallery pages render it as `data-read-cap`.
 */
export const readCap = 594 * MiB;
/**
 * Shown files keep one read: downloads take at most three, and pin at most the cap less the
 * largest kind (337 MiB), so the largest shown file still fits.
 */
const maxDownloadReads = maxReads - 1;
const tabLimits = (kinds: Record<MediaKind, number>, cap: number) => ({
	kinds,
	readCap: cap,
	downloadCap: cap - Math.max(...Object.values(kinds)),
});
const production = tabLimits(mediaLimits, readCap);
export const downloadCap = production.downloadCap;
/** The limits the tab enforces: `production` outside tests. */
let limits = production;
/**
 * Tests only: divide every byte limit by `divisor`, a positive integer that must divide each, so
 * the cap and share arithmetic runs on small blobs in the production ratios. Returns a function
 * that restores the limits in force before the call.
 */
export function scaleLimitsForTests(divisor: number) {
	if (!Number.isSafeInteger(divisor) || divisor < 1)
		throw new RangeError("Media limit scale must be a positive integer.");
	const scale = (bytes: number) => {
		if (!Number.isSafeInteger(bytes / divisor)) throw new RangeError("Uneven media limit scale.");
		return bytes / divisor;
	};
	const kinds = Object.fromEntries(
		Object.entries(mediaLimits).map(([kind, bytes]) => [kind, scale(bytes)]),
	) as Record<MediaKind, number>;
	const previous = limits;
	limits = tabLimits(kinds, scale(readCap));
	return () => {
		limits = previous;
	};
}
/** A download link outlives its click long enough for the browser to start saving. */
const downloadMs = 60000;

export const revisionHeader = "x-siluet-revision";
export class MediaUnavailable extends Error {}
class MissingFile extends MediaUnavailable {}
const readError = () => new TypeError("The file could not be read.");

// Admit visible thumbnails in order, giving explicit focus or hover priority. A full grid
// must settle instead of repeatedly evicting and re-reading the same visible files.
let previews = new Set<(admit: boolean) => void>();

type Holder = {
	revision?: string;
	src: string;
	blob: Blob | null;
	visibleAt: number;
	evict: () => void;
};
const holders = new Set<Holder>();
const offscreen = new Set<Holder>();
/** Download blobs whose link is not yet revoked, once per link. */
const downloads: Blob[] = [];
/**
 * Bytes that reads in flight declared and are still streaming, and the share downloads have
 * taken: a download holds its saved image size or the limit for its kind until it declares
 * its length.
 */
let reserved = 0;
let downloadReserved = 0;
const sum = (blobs: Iterable<Blob>, from: number) =>
	[...new Set(blobs)].reduce((total, blob) => total + blob.size, from);
const held = () =>
	sum([...downloads, ...[...holders].flatMap((h) => (h.blob ? [h.blob] : []))], reserved);
/** Bytes download links hold or downloads in flight have taken. */
const pinned = () => sum(downloads, downloadReserved);

let reads = 0;
let downloadReads = 0;
/** Shown reads waiting for a read, oldest first. */
const shownWaiting: (() => void)[] = [];
/** Downloads waiting for their share and, unless they reuse a shown blob, a read: in click order. */
type Turn = {
	/** A chosen file always gets a new integrity-checked read. */
	src: string | null;
	/** The share a fresh read takes: the saved image size or the limit for its kind. */
	share: Share;
	/** False once the download's session or page is gone; it then leaves the queue. */
	live: () => boolean;
	drop: () => void;
	start: (from: { shown: Blob } | { share: Share }) => void;
};
const turns: Turn[] = [];
const shownBlob = (src: string) => [...holders].find((h) => h.src === src && h.blob)?.blob;
let dispatching = false;
/** Admit the oldest download if its share and a read are free, then shown reads. */
function dispatch() {
	// A download dropped here re-enters through its abort; this loop sees the change.
	if (dispatching) return;
	dispatching = true;
	try {
		admit();
	} finally {
		dispatching = false;
	}
}
function admit() {
	for (;;) {
		const turn = turns[0];
		if (turn && !turn.live()) {
			turns.shift();
			turn.drop();
			continue;
		}
		if (turn) {
			const shown = turn.src && shownBlob(turn.src);
			const need = shown ? shown.size : turn.share.bytes;
			const fits = (shown && downloads.includes(shown)) || pinned() + need <= limits.downloadCap;
			// A shown file goes first unless no download is reading, so neither can starve.
			const read =
				reads < maxReads &&
				downloadReads < maxDownloadReads &&
				(downloadReads === 0 || shownWaiting.length === 0);
			if (fits && (shown || read)) {
				turns.shift();
				if (shown) {
					downloads.push(shown);
					turn.start({ shown });
				} else {
					reads++;
					downloadReads++;
					downloadReserved += need;
					turn.start({ share: turn.share });
				}
				continue;
			}
		}
		if (reads >= maxReads || !shownWaiting.length) return;
		reads++;
		shownWaiting.shift()?.();
	}
}
/** Wait in the queue `add` joins until `dispatch` starts this entry. An abort leaves at once. */
function enqueue<T, E>(
	signal: AbortSignal,
	add: (start: (value: T) => void) => E,
	remove: (entry: E) => void,
) {
	signal.throwIfAborted();
	return new Promise<T>((resolve, reject) => {
		const abort = () => {
			remove(entry);
			reject(signal.reason);
			dispatch();
		};
		const entry = add((value) => {
			signal.removeEventListener("abort", abort);
			resolve(value);
		});
		signal.addEventListener("abort", abort, { once: true });
		dispatch();
	});
}
const without = <T>(list: T[], entry: T) => {
	const index = list.indexOf(entry);
	if (index >= 0) list.splice(index, 1);
};
/** Take one of the tab's reads for a shown file. */
const slot = (signal: AbortSignal) =>
	enqueue<void, () => void>(
		signal,
		(start) => {
			const entry = () => start();
			shownWaiting.push(entry);
			return entry;
		},
		(entry) => without(shownWaiting, entry),
	);
function free(download: boolean) {
	reads--;
	if (download) downloadReads--;
	dispatch();
}
/**
 * Make room for `size` bytes, evicting the least recently visible holders first. Nothing is
 * evicted when evicting every shown file would still leave too little room.
 */
function makeRoom(size: number, keep: Holder | null) {
	// A blob a download link still holds frees nothing when its tile is evicted.
	const linked = new Set(downloads);
	const others = [...holders]
		.filter((h) => h !== keep && h.blob && !linked.has(h.blob))
		.sort(
			(a, b) => Number(offscreen.has(b)) - Number(offscreen.has(a)) || a.visibleAt - b.visibleAt,
		);
	const evictable = new Set(others.flatMap((h) => (h.blob ? [h.blob] : [])));
	const freeable = [...evictable].reduce((sum, blob) => sum + blob.size, 0);
	if (held() - freeable + size > limits.readCap) return;
	while (held() + size > limits.readCap && others.length) others.shift()?.evict();
}
/** Reads waiting for other reads or download links to release their bytes. */
const roomWaiters = new Set<() => void>();
function released() {
	for (const wake of [...roomWaiters]) wake();
	dispatch();
}
/** Wait until something releases bytes. */
function roomFreed(signal: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		const abort = () => {
			roomWaiters.delete(wake);
			reject(signal.reason);
		};
		const wake = () => {
			roomWaiters.delete(wake);
			signal.removeEventListener("abort", abort);
			resolve();
		};
		roomWaiters.add(wake);
		signal.addEventListener("abort", abort, { once: true });
	});
}
/**
 * Reserve `size` bytes of the tab's limit: evict what is shown, then wait for reads in flight
 * and download links, which cannot be evicted, to release theirs.
 */
async function reserve(size: number, keep: Holder | null, signal: AbortSignal) {
	for (;;) {
		signal.throwIfAborted();
		makeRoom(size, keep);
		if (held() + size <= limits.readCap) {
			reserved += size;
			return;
		}
		await roomFreed(signal);
	}
}
/**
 * The byte length a response declares: `X-Siluet-Length` when present, which the Gallery's
 * streamed image GET sends because Bun drops a streamed body's `Content-Length`, else
 * `Content-Length`. A malformed value declares nothing, and a malformed Siluet value never
 * falls back to `Content-Length`.
 */
function declaredLength(headers: Headers) {
	const value = (headers.get("x-siluet-length") ?? headers.get("content-length"))?.trim();
	return value && /^\d+$/.test(value) ? Number(value) : Number.NaN;
}

/** Only images reserve their saved size before headers. A chosen file of any kind
 * must still match its saved size before the writer starts. */
type Share = {
	bytes: number;
	saved?: number;
	segment?: { revision: string; request: string; range: string; length: number };
};
function shareOf(kind: MediaKind, size: number | undefined, stream: boolean): Share {
	const limit = limits.kinds[kind];
	if (size === undefined || !Number.isSafeInteger(size) || size < 0 || (!stream && size > limit))
		return { bytes: limit };
	return { bytes: kind === "image" ? Math.min(size, limit) : limit, saved: size };
}

/** The session a read belongs to, captured before it waits for a read. */
const currentSession = () => sessionClient().bound()?.sessionId;

/**
 * Read one private file through the page's authenticated fetch once it has a read, refusing
 * more than the kind's limit. The blob's type is the saved type, never the response's. Its
 * `owner`, a holder or the download list, takes the blob before the read releases its
 * reservation, so the bytes never go uncounted. A download arrives with its share taken.
 */
async function read(
	src: string,
	mime: string,
	kind: MediaKind,
	signal: AbortSignal,
	owner: Holder | Blob[] | null,
	session: string | undefined,
	share: Share = { bytes: 0 },
	file?: FileSystemFileHandle,
) {
	const download = Array.isArray(owner);
	const holder = download ? null : owner;
	let reservation = 0;
	try {
		const init: SessionInit = { signal, cache: "no-store", siluetSession: session };
		// A tab can outlive a removal or replacement in another window. Only reattach a
		// retained thumbnail after the server confirms the exact saved revision.
		if (holder?.revision && (holder.blob || kind === "video"))
			init.headers = { [revisionHeader]: holder.revision };
		const { segment } = share;
		if (segment) init.headers = { Range: segment.request, [revisionHeader]: segment.revision };
		const response = await fetch(src, init);
		if (
			response.status === 204 &&
			holder?.blob &&
			holder.revision &&
			response.headers.get(revisionHeader) === holder.revision
		)
			return holder.blob;
		if (kind === "thumbnail" && holder && !signal.aborted) {
			holder.blob = null;
			holder.revision = response.headers.get(revisionHeader) ?? undefined;
			released();
		}
		if (response.status === 404 || response.status === 410) throw new MissingFile();
		if (!response.ok || !response.body) throw readError();
		const body = response.body;
		const cancel = () => body.cancel().catch(() => {});
		const type = response.headers.get("content-type");
		const limit = limits.kinds[kind];
		const declared = declaredLength(response.headers);
		if (
			(!file && declared > limit) ||
			(segment &&
				(response.status !== 206 ||
					declared !== segment.length ||
					response.headers.get("content-range") !== segment.range ||
					type !== mime)) ||
			(kind === "thumbnail" && type?.split(";")[0].trim().toLowerCase() !== "image/webp")
		) {
			await cancel();
			throw new MediaUnavailable();
		}
		// A file of unknown or malformed length may use the kind's whole limit.
		const expected = Number.isFinite(declared) ? declared : limit;
		if (download) {
			// Require exact size and MIME for disk writes. A blob must fit its reservation.
			if (
				file
					? response.status !== 200 || declared !== share.saved || type !== mime
					: share.saved !== undefined && !(declared <= share.saved)
			) {
				await cancel();
				throw readError();
			}
			if (expected < share.bytes) {
				// Release unused capacity after headers. Large files stream directly to disk.
				downloadReserved -= share.bytes - expected;
				share.bytes = expected;
				released();
			}
		}
		const budget = file ? share.bytes : expected;
		try {
			await reserve(budget, holder, signal);
		} catch (error) {
			await cancel();
			throw error;
		}
		reservation = budget;
		if (file) {
			// The server checks SHA-256. Only close the browser's temporary file on an exact
			// byte count. pipeTo aborts the write on cancellation, truncation or stream errors.
			const sink = await file.createWritable().catch((error) => {
				void cancel();
				throw error;
			});
			let left = expected;
			return await body
				.pipeThrough(
					new TransformStream<Uint8Array, Uint8Array>({
						transform(chunk, target) {
							left -= chunk.byteLength;
							if (left < 0) throw new Error();
							target.enqueue(chunk);
						},
						flush() {
							if (left) throw new Error();
						},
					}),
				)
				.pipeTo(sink, { signal });
		}
		const chunks: Uint8Array<ArrayBuffer>[] = [];
		let size = 0;
		const reader = body.getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > expected) {
				await reader.cancel();
				// A body longer than its declared length is a failed read, as a shorter one is; an
				// undeclared one past the kind's limit is unavailable.
				if (Number.isFinite(declared)) throw readError();
				throw new MediaUnavailable();
			}
			chunks.push(value);
		}
		if (Number.isFinite(declared) && size !== declared) throw readError();
		const blob = new Blob(chunks, { type: mime });
		if (!signal.aborted) {
			if (Array.isArray(owner)) owner.push(blob);
			else if (owner) owner.blob = blob;
		}
		return blob;
	} finally {
		reserved -= reservation;
		downloadReserved -= share.bytes;
		share.bytes = 0;
		free(download);
		released();
	}
}

/** Read one private file for a shown element or a caller, waiting for one of the tab's reads. */
export async function readPrivate(
	src: string,
	mime: string,
	kind: MediaKind,
	signal: AbortSignal,
	holder: Holder | null = null,
	session = currentSession(),
) {
	await slot(signal);
	// Shown reads never pass a file handle, so read returns their blob.
	return read(src, mime, kind, signal, holder, session) as Promise<Blob>;
}

/** One seek or continuation, bounded even when the player requests the rest of the file. */
export async function readVideoRange(
	src: string,
	size: number,
	request: string,
	signal: AbortSignal,
	revision: string,
) {
	const session = currentSession();
	if (!session || !Number.isSafeInteger(size) || size <= 0) throw new MediaUnavailable();
	const requested = byteRange(request, size);
	if (!requested || requested === "unsatisfiable") throw new MediaUnavailable();
	const [start, last] = requested;
	const end = Math.min(start + MiB - 1, last);
	const range = `bytes ${start}-${end}/${size}`;
	await slot(signal);
	const blob = await read(src, "video/mp4", "video", signal, null, session, {
		bytes: 0,
		segment: { revision, request: `bytes=${start}-${end}`, range, length: end - start + 1 },
	});
	signal.throwIfAborted();
	return { blob, start, last, size };
}

/**
 * Show a private file in an `<img>` or `<video>`, loading thumbnails only while visible. Its object URL
 * is revoked on unmount or when the tab needs the room for a more recently visible file.
 */
export function privateSource(
	src: string,
	mime: string,
	kind: MediaKind,
	on: {
		failed?: (unavailable: boolean) => void;
		deferred?: (value: boolean) => void;
		revision?: string;
	} = {},
): Attachment<HTMLImageElement | HTMLVideoElement> {
	return (element) => {
		let controller: AbortController | null = null;
		let url: string | null = null;
		let visible = false;
		const thumbnail = kind === "thumbnail";
		function detach() {
			element.removeAttribute("src");
			if (url) URL.revokeObjectURL(url);
			url = null;
		}
		const holder: Holder = {
			revision: on.revision,
			src,
			blob: null,
			visibleAt: 0,
			evict() {
				offscreen.delete(holder);
				controller?.abort();
				controller = null;
				holder.blob = null;
				detach();
				if (thumbnail && visible) on.deferred?.(true);
				released();
			},
		};
		holders.add(holder);
		async function load() {
			if (controller) return;
			const current = new AbortController();
			controller = current;
			try {
				const blob = await readPrivate(src, mime, kind, current.signal, holder);
				// `readPrivate` already gave the holder its blob.
				if (controller !== current) return;
				url = URL.createObjectURL(blob);
				element.src = url;
				if (thumbnail) await (element as HTMLImageElement).decode();
			} catch (error) {
				if (controller !== current || (!thumbnail && (error as Error)?.name === "AbortError"))
					return;
				if (thumbnail) {
					visible = false;
					prioritize();
				}
				on.failed?.(thumbnail ? error instanceof MissingFile : error instanceof MediaUnavailable);
			} finally {
				if (controller === current) controller = null;
			}
		}
		function show(next: boolean) {
			if (next) {
				if (controller || url) return;
				on.deferred?.(false);
				void load();
			} else if (holder.blob || controller || url) holder.evict();
			else if (visible) on.deferred?.(true);
		}
		function prioritize(event?: Event) {
			// Keyboard focus can scroll a card into view before the observer fires.
			if (visible) {
				offscreen.delete(holder);
				if (event || card?.matches(":focus, :hover")) previews = new Set([show, ...previews]);
				else previews.add(show);
			} else {
				previews.delete(show);
				if (holder.blob && !controller) {
					detach();
					offscreen.add(holder);
				} else show(false);
			}
			// Retain completed tiles on scroll. Visible tiles have first claim on the 32 slots.
			for (const cached of offscreen) {
				if (offscreen.size + previews.size <= 32) break;
				cached.evict();
			}
			let remaining = 32;
			for (const update of previews) update(remaining-- > 0);
		}
		const card = thumbnail ? element.closest("a") : null;
		card?.addEventListener("focus", prioritize);
		card?.addEventListener("pointerenter", prioritize);
		const observer = new IntersectionObserver(
			(entries) => {
				visible = entries.at(-1)?.isIntersecting ?? false;
				if (visible) holder.visibleAt = performance.now();
				if (thumbnail) prioritize();
				else if (visible && !holder.blob) void load();
			},
			{ rootMargin: thumbnail ? "0px" : "200px" },
		);
		observer.observe(element);
		// Viewers and staged copies load at once.
		if (!thumbnail) {
			holder.visibleAt = performance.now();
			void load();
		}
		return () => {
			observer.disconnect();
			card?.removeEventListener("focus", prioritize);
			card?.removeEventListener("pointerenter", prioritize);
			visible = false;
			holder.evict();
			if (thumbnail) prioritize();
			holders.delete(holder);
		};
	};
}

/** Downloads still reading, by session generation and source: a second click joins the first. */
const downloading = new Map<string | FileSystemFileHandle, Promise<void>>();

/**
 * Download a private file under its Gallery name, reusing a blob already shown on the page.
 * Downloads take their share and read in click order: a saved image passes its `size`, and a
 * download without a valid one takes its kind's limit. The temporary link is revoked a minute
 * after the click; until then its bytes count against the downloads' share. A remount stops a
 * download at once; one whose tab is leaving is dropped before it starts or saves nothing.
 */
export function downloadPrivate(
	src: string,
	mime: string,
	kind: MediaKind,
	name: string,
	size?: number,
	destination?: { file: FileSystemFileHandle; controller: AbortController },
) {
	const client = sessionClient();
	const started = client.remountKey;
	const key = destination?.file ?? `${started}:${src}`;
	const pending = downloading.get(key);
	if (pending) return pending;
	const session = currentSession();
	const controller = destination?.controller ?? new AbortController();
	const { signal } = controller;
	const live = () => sessionClient().remountKey === started && !sessionClient().leaving;
	const unsubscribe = client.subscribe(() => {
		if (!live()) controller.abort();
	});
	const download = (async () => {
		/** The blob this download added to the link list, once. */
		let linked: Blob | null = null;
		let url: string | null = null;
		try {
			const from = await enqueue<{ shown: Blob } | { share: Share }, Turn>(
				signal,
				(start) => {
					const turn: Turn = {
						src: destination ? null : src,
						share: shareOf(kind, size, !!destination && mime === "application/octet-stream"),
						live,
						drop: () => controller.abort(),
						start,
					};
					turns.push(turn);
					return turn;
				},
				(entry) => without(turns, entry),
			);
			if ("shown" in from) linked = from.shown;
			else {
				// The blob joins the link list before the read releases its share, unless it stopped.
				const blob = await read(
					src,
					mime,
					kind,
					signal,
					downloads,
					session,
					from.share,
					destination?.file,
				);
				if (blob && downloads.includes(blob)) linked = blob;
			}
			if (!linked || !live()) return;
			url = URL.createObjectURL(linked);
			const link = document.createElement("a");
			link.href = url;
			link.download = name;
			link.hidden = true;
			document.body.append(link);
			link.click();
			link.remove();
		} catch (error) {
			// A stale download stops quietly; only a live one reports a failure.
			if (live() || destination) throw error;
		} finally {
			unsubscribe();
			const href = url;
			const kept = linked;
			const forget = () => {
				if (href) URL.revokeObjectURL(href);
				if (kept) without(downloads, kept);
				released();
			};
			if (href) setTimeout(forget, downloadMs);
			else forget();
		}
	})().finally(() => downloading.delete(key));
	downloading.set(key, download);
	return download;
}

/** The host chooses the output path. Never send a browser path or file name. */
export async function exportOnMachine(src: string, signal: AbortSignal) {
	const init: SessionInit = {
		method: "POST",
		cache: "no-store",
		signal,
		siluetSession: currentSession(),
	};
	const response = await fetch(
		src.replace(/\/media(\/(?:[12]\/[a-f0-9]{32}|\d+))?$/, "/export$1"),
		init,
	);
	if (response.status === 404 || response.status === 410) throw new MissingFile();
	if (response.status === 501) return "No copy exported. The exports folder must allow hard links.";
	if (response.status === 507) return "Free space on the Siluet machine and retry.";
	if (!response.ok) throw new Error();
	const { path, syncUnconfirmed } = await response.json();
	if (typeof path !== "string" || !path) throw new Error();
	return syncUnconfirmed
		? `Exported to ${path}. The filesystem could not confirm the copy will survive a power loss.`
		: `Exported to ${path}`;
}
