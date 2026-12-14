import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fetchPoyoCatalog } from "../providers/poyo/fetch-catalog";
import { documentLimit } from "./mirror";
import { mirrorPath } from "./pages";
import { errorText } from "./report";
import { type Baseline, redirectText } from "./sources";

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** The whole fetch stays well under the workflow job's 10 minutes. */
const fetchDeadlineMs = 5 * 60_000;
const pastDeadline = "not fetched: the overall fetch deadline passed";

/** One anonymous GET, bounded in size and time, decoded as strict UTF-8. */
async function getText(fetcher: Fetcher, url: string, maxBytes: number, deadline: AbortSignal) {
	const response = await fetcher(url, {
		redirect: "error",
		signal: AbortSignal.any([AbortSignal.timeout(30_000), deadline]),
	});
	if (!response.ok || !response.body) {
		await response.body?.cancel().catch(() => {});
		throw new Error(`HTTP ${response.status}`);
	}
	const declared = Number(response.headers.get("content-length"));
	if (declared > maxBytes) {
		await response.body.cancel();
		throw new Error("over the size limit");
	}
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > maxBytes) throw new Error("over the size limit");
			chunks.push(value);
		}
	} catch (error) {
		await reader.cancel().catch(() => {});
		throw error;
	}
	return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
}

/**
 * One anonymous GET that never follows a redirect, recorded as `redirectText`: its status and
 * `Location`, or its status alone when it does not redirect.
 */
async function getRedirect(fetcher: Fetcher, url: string, deadline: AbortSignal) {
	const response = await fetcher(url, {
		redirect: "manual",
		signal: AbortSignal.any([AbortSignal.timeout(30_000), deadline]),
	});
	await response.body?.cancel().catch(() => {});
	const location = response.headers.get("location");
	return location === null
		? `${response.status}\n`
		: redirectText({ status: response.status, location });
}

/** All downloads into a mirror share a deadline and record failures in encounter order. */
function mirrorDownloads(dir: string, fetcher: Fetcher, deadlineMs: number) {
	if (readdirSync(dir).length) throw new Error(`The mirror directory ${dir} must be empty.`);
	const deadline = AbortSignal.timeout(deadlineMs);
	const failures: { url: string; reason: string }[] = [];
	const save = (path: string, text: string) => {
		const file = join(dir, path);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, text);
	};
	const get = async (url: string, maxBytes: number, redirect = false) => {
		try {
			if (deadline.aborted) throw new Error(pastDeadline);
			return redirect
				? await getRedirect(fetcher, url, deadline)
				: await getText(fetcher, url, maxBytes, deadline);
		} catch (error) {
			failures.push({ url, reason: deadline.aborted ? pastDeadline : errorText(error) });
			return undefined;
		}
	};
	const fetchTo = async (url: string, path: string, maxBytes: number, redirect = false) => {
		const text = await get(url, maxBytes, redirect);
		if (text !== undefined) save(path, text);
		return text;
	};
	return { get, save, fetchTo, failures };
}
export type MirrorDownloads = ReturnType<typeof mirrorDownloads>;

/**
 * Fetches the upstream into an empty directory in the mirror layout `drift` and `repinCheck`
 * read: at the head, the catalog, the docs index, its specs and every watched page; at the pin,
 * only what a re-pin projects. A file that cannot be fetched, including every one still pending
 * at the overall deadline, is left out and returned as a failure, so the comparison reports it
 * rather than passing.
 */
export async function fetchMirror(
	dir: string,
	baseline: Baseline,
	{
		revision,
		fetcher,
		deadlineMs = fetchDeadlineMs,
	}: { revision: "head" | "pinned"; fetcher: Fetcher; deadlineMs?: number },
) {
	const downloads = mirrorDownloads(dir, fetcher, deadlineMs);
	const specs = await fetchPoyoCatalog(baseline.record, revision, downloads);
	// A page can support more than one verdict. Compare every verdict against the same fetch.
	const watched = new Map(
		(revision === "head" ? baseline.pages : []).map((page) => [page.url, page]),
	);
	const jobs = [
		...specs,
		// A re-pin projects only the catalog and the specs, so it reads no watched page.
		...Array.from(
			watched.values(),
			(page) => () =>
				downloads.fetchTo(page.url, mirrorPath(page.url), documentLimit, !!page.redirect),
		),
	];
	// A few requests at a time, so one run stays polite to the docs host.
	for (let at = 0; at < jobs.length; at += 6)
		await Promise.all(jobs.slice(at, at + 6).map((job) => job()));
	return downloads.failures;
}
