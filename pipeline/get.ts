import type { Get } from "./source";

const byteLimit = 8_000_000;
const atOnce = 4;
const pauseMs = 100;
const tries = 3;
const redirects = 3;
/** After this time the rest of a site is left for another day. */
const patienceMs = 6 * 60_000;
/** A site that asks for a longer break is left for another day too. */
const longestBreakMs = 60_000;
/** So is one that fails or refuses this many pages in a row. */
const failureLimit = 5;

/** An answer that asking again would not change. */
export class FinalError extends Error {
	constructor(
		message: string,
		readonly status?: number,
	) {
		super(message);
	}
}

/** An answer that may change after a while. */
class BusyError extends Error {
	constructor(
		message: string,
		readonly breakMs = 0,
	) {
		super(message);
	}
}

type Site = {
	deadline: number;
	/** When the next request may start. */
	next: number;
	/** The end of a break after a failure. */
	resume: number;
	free: number;
	waiting: (() => void)[];
	failures: number;
	/** Why the site is asked nothing more. */
	closed?: FinalError;
};

/**
 * Reads public pages from the given hosts only, a few at a time and with a pause between them. Each host
 * has its own limits, so a slow one takes no time from the others.
 */
export function politeGet(hosts: readonly string[]): Get {
	const sites = new Map<string, Site>();
	const siteOf = (host: string) => {
		const known = sites.get(host);
		if (known) return known;
		const deadline = Date.now() + patienceMs;
		const site: Site = { deadline, next: 0, resume: 0, free: atOnce, waiting: [], failures: 0 };
		sites.set(host, site);
		return site;
	};

	return async (url) => {
		const site = siteOf(new URL(url).host);
		if (site.free) site.free--;
		else await new Promise<void>((resolve) => site.waiting.push(resolve));
		try {
			const text = await insist(url, site);
			site.failures = 0;
			return text;
		} catch (error) {
			// A missing page is an answer like any other.
			if (error instanceof FinalError && error.status === 404) site.failures = 0;
			else if (++site.failures >= failureLimit)
				site.closed ??= new FinalError("The site failed too often, so the rest was not read.");
			throw error;
		} finally {
			const following = site.waiting.shift();
			if (following) following();
			else site.free++;
		}
	};

	async function insist(url: string, site: Site) {
		for (let attempt = 1; ; attempt++) {
			const outcome = await follow(url).catch((error: Error) => error);
			if (typeof outcome === "string") return outcome;
			if (outcome instanceof FinalError) throw outcome;
			const asked = outcome instanceof BusyError ? outcome.breakMs : 0;
			if (asked > longestBreakMs) {
				site.closed ??= new FinalError("The site asks for a long break, so it was not read.");
				throw site.closed;
			}
			site.resume = Math.max(site.resume, Date.now() + Math.max(asked, attempt * 5_000));
			if (attempt === tries) throw new Error(`Could not read ${url}: ${outcome.message}`);
		}
	}

	/** Waits for the next start that keeps the pause, and for the end of a break that began meanwhile. */
	async function takeTurn(site: Site) {
		const start = Math.max(site.next, site.resume, Date.now());
		site.next = start + pauseMs;
		const check = (at: number) => {
			if (site.closed) throw site.closed;
			if (at > site.deadline)
				throw new FinalError("The site took too long, so the rest was not read.");
		};
		check(start);
		await Bun.sleep(start - Date.now());
		if (site.resume > start) {
			check(site.resume);
			await Bun.sleep(site.resume - Date.now());
		}
		check(start);
	}

	async function follow(start: string) {
		let url = start;
		for (let hop = 0; hop <= redirects; hop++) {
			const { protocol, host } = new URL(url);
			if (protocol !== "https:" || !hosts.includes(host))
				throw new FinalError(`Refused to read ${url}`);
			await takeTurn(siteOf(host));
			const response = await fetch(url, {
				headers: { "user-agent": "catalog-builder" },
				redirect: "manual",
				signal: AbortSignal.timeout(30_000),
			});
			const target = response.headers.get("location");
			if (response.status < 300 || response.status > 399 || !target) return read(response);
			await response.body?.cancel();
			url = new URL(target, url).href;
		}
		throw new FinalError(`${start} redirects too often`);
	}
}

async function read(response: Response) {
	const { ok, status, url, headers } = response;
	if (!ok) {
		await response.body?.cancel();
		const message = `${url} answered with HTTP ${status}`;
		if (status >= 500 || status === 408 || status === 429)
			throw new BusyError(message, breakOf(headers.get("retry-after")));
		throw new FinalError(message, status);
	}
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	for await (const chunk of response.body ?? []) {
		bytes += chunk.byteLength;
		if (bytes > byteLimit) throw new FinalError("The reply is too large.");
		chunks.push(chunk);
	}
	return new TextDecoder().decode(Buffer.concat(chunks));
}

/** The header holds seconds or a date. */
function breakOf(header: string | null) {
	if (!header) return 0;
	const ms = /^\d+$/.test(header) ? Number(header) * 1_000 : Date.parse(header) - Date.now();
	return Math.max(0, ms || 0);
}
