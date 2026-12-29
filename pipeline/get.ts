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
const failureLimit = 12;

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
		for (let attempt = 1; ; attempt++) {
			const outcome = await follow(url, attempt).catch((error: Error) => error);
			if (typeof outcome === "string") return outcome;
			if (outcome instanceof FinalError) throw outcome;
			if (attempt === tries) throw new Error(`Could not read ${url}: ${outcome.message}`);
		}
	};

	async function follow(start: string, attempt: number) {
		let url = start;
		for (let hop = 0; hop <= redirects; hop++) {
			const { protocol, host } = new URL(url);
			if (protocol !== "https:" || !hosts.includes(host))
				throw new FinalError(`Refused to read ${url}`);
			const answer = await ask(url, siteOf(host), attempt);
			if (typeof answer === "string") return answer;
			url = answer.href;
		}
		throw new FinalError(`${start} redirects too often`);
	}
}

/** Makes one request. Whatever the site answers counts for that site alone. */
async function ask(url: string, site: Site, attempt: number): Promise<string | URL> {
	if (site.free) site.free--;
	else await new Promise<void>((resolve) => site.waiting.push(resolve));
	try {
		await takeTurn(site);
		const answer = await request(url).catch((error: Error) => error);
		if (!(answer instanceof Error)) {
			// A redirect may still lead to a refusal.
			if (typeof answer === "string") site.failures = 0;
			return answer;
		}
		const isFinal = answer instanceof FinalError;
		// The site works, but not this page.
		if (isFinal && answer.status !== 401 && answer.status !== 403) {
			site.failures = 0;
			throw answer;
		}
		const asked = answer instanceof BusyError ? answer.breakMs : 0;
		if (asked > longestBreakMs)
			site.closed ??= new FinalError("The site asks for a long break, so it was not read.");
		if (attempt === 1 && ++site.failures >= failureLimit)
			site.closed ??= new FinalError("The site failed too often, so the rest was not read.");
		// After the last try nothing waits for this page.
		const own = attempt < tries ? attempt * 5_000 : 0;
		if (!isFinal) site.resume = Math.max(site.resume, Date.now() + Math.max(asked, own));
		throw site.closed ?? answer;
	} finally {
		const following = site.waiting.shift();
		if (following) following();
		else site.free++;
	}
}

/** Waits for a start that keeps the pause. A break that begins meanwhile needs another one. */
async function takeTurn(site: Site) {
	let start: number;
	do {
		start = Math.max(site.next, site.resume, Date.now());
		if (start > site.deadline)
			site.closed ??= new FinalError("The site took too long, so the rest was not read.");
		if (site.closed) throw site.closed;
		site.next = start + pauseMs;
		await Bun.sleep(start - Date.now());
	} while (site.resume > start);
	if (site.closed) throw site.closed;
}

async function request(url: string) {
	const response = await fetch(url, {
		headers: { "user-agent": "catalog-builder" },
		redirect: "manual",
		signal: AbortSignal.timeout(30_000),
	});
	const target = response.headers.get("location");
	if (response.status < 300 || response.status > 399 || !target) return read(response);
	await response.body?.cancel();
	return new URL(target, url);
}

async function read(response: Response) {
	const { ok, status, url, headers } = response;
	if (!ok) {
		await response.body?.cancel();
		const message = `${url} answered with HTTP ${status}`;
		const isBreak = status === 403 && headers.has("retry-after");
		if (status >= 500 || status === 408 || status === 429 || isBreak)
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
