import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { indexedSpecs, sha256 } from "../project";
import { mirrorFileLimit, mirrorPath, specPath } from "./mirror";
import { errorText } from "./report";
import { type Baseline, redirectText } from "./sources";

/** The revision HEAD names in a Git smart-HTTP ref advertisement. */
export function headRevision(advertisement: string) {
	for (let at = 0; at < advertisement.length; ) {
		const length = Number.parseInt(advertisement.slice(at, at + 4), 16);
		if (!/^[0-9a-f]{4}$/.test(advertisement.slice(at, at + 4)) || (length > 0 && length < 4))
			throw new Error("The ref advertisement is malformed.");
		if (length === 0) {
			at += 4;
			continue;
		}
		const line = advertisement.slice(at + 4, at + length);
		const match = /^([0-9a-f]{40}) HEAD(?:\0|\n)/.exec(line);
		if (match) return match[1];
		at += length;
	}
	throw new Error("The ref advertisement names no HEAD.");
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
const limits = {
	refs: mirrorFileLimit,
	catalog: mirrorFileLimit,
	index: 2 ** 20,
	spec: 2 ** 20,
	page: 2 ** 20,
};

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
	if (readdirSync(dir).length) throw new Error(`The mirror directory ${dir} must be empty.`);
	const { record } = baseline;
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

	// The pinned upstream URL names the repository and the artifact path around the revision.
	const [repository, artifact] = record.catalog.upstream
		.replace("https://raw.githubusercontent.com/", "")
		.split(`/${record.catalog.revision}/`);
	let rev: string | undefined = record.catalog.revision;
	if (revision === "head") {
		const refsUrl = `https://github.com/${repository}.git/info/refs?service=git-upload-pack`;
		const refs = await get(refsUrl, limits.refs);
		try {
			rev = refs === undefined ? undefined : headRevision(refs);
		} catch (error) {
			failures.push({ url: refsUrl, reason: errorText(error) });
			rev = undefined;
		}
	}
	if (rev) {
		save("revision", `${rev}\n`);
		const text = await fetchTo(
			`https://raw.githubusercontent.com/${repository}/${rev}/${artifact}`,
			"capability-catalog.json",
			limits.catalog,
		);
		// A head catalog that differs from the pin is compared entry by entry with the pinned one.
		if (revision === "head" && text !== undefined && sha256(text) !== record.catalog.upstreamSha256)
			await fetchTo(record.catalog.upstream, "pinned-capability-catalog.json", limits.catalog);
	}

	const index = await fetchTo(record.openapi.index, "llms.txt", limits.index);
	let listed: string[] = [];
	try {
		listed = index === undefined ? [] : indexedSpecs(index);
	} catch (error) {
		failures.push({ url: record.openapi.index, reason: errorText(error) });
	}
	const origin = new URL(record.openapi.index).origin;
	// A page can support more than one verdict. Compare every verdict against the same fetch.
	const watched = new Map(
		(revision === "head" ? baseline.pages : []).map((page) => [page.url, page]),
	);
	const jobs = [
		...listed.map((path) => () => {
			const target = specPath(path);
			if (target === null) {
				failures.push({ url: path, reason: "unsafe spec path, not fetched" });
				return Promise.resolve();
			}
			return fetchTo(`${origin}${path}`, target, limits.spec);
		}),
		// A re-pin projects only the catalog and the specs, so it reads no watched page.
		...Array.from(
			watched.values(),
			(page) => () => fetchTo(page.url, mirrorPath(page.url), limits.page, !!page.redirect),
		),
	];
	// A few requests at a time, so one run stays polite to the docs host.
	for (let at = 0; at < jobs.length; at += 6)
		await Promise.all(jobs.slice(at, at + 6).map((job) => job()));
	return failures;
}
