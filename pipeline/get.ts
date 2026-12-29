import type { Get } from "./source";

const byteLimit = 8_000_000;
const atOnce = 4;
const pauseMs = 100;
const tries = 3;
const redirects = 3;
/** After this time the rest is left for another day, so a slow site does not hold up the others. */
const patienceMs = 8 * 60_000;
/** A site that asks for a longer break is asked again another day. */
const longestBreakMs = 60_000;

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

/** Reads public pages from the given hosts only, a few at a time and with a pause between them. */
export function politeGet(hosts: readonly string[]): Get {
	const deadline = Date.now() + patienceMs;
	let next = 0;
	let free = atOnce;
	const waiting: (() => void)[] = [];

	return async (url) => {
		if (free) free--;
		else await new Promise<void>((resolve) => waiting.push(resolve));
		try {
			return await insist(url);
		} finally {
			const following = waiting.shift();
			if (following) following();
			else free++;
		}
	};

	async function insist(url: string) {
		for (let attempt = 1; ; attempt++) {
			const outcome = await follow(url).catch((error: Error) => error);
			if (typeof outcome === "string") return outcome;
			if (outcome instanceof FinalError) throw outcome;
			if (attempt === tries) throw new Error(`Could not read ${url}: ${outcome.message}`);
			const asked = outcome instanceof BusyError ? outcome.breakMs : 0;
			if (asked > longestBreakMs) throw new Error(`${url} asks for a break of ${asked / 1_000} s`);
			// Every other page waits too.
			next = Math.max(next, Date.now() + Math.max(asked, attempt * 5_000));
		}
	}

	/** Waits for the next start that keeps the pause. */
	async function takeTurn() {
		const start = Math.max(next, Date.now());
		if (start > deadline) throw new FinalError("The provider took too long, so it was not read.");
		next = start + pauseMs;
		await Bun.sleep(start - Date.now());
	}

	async function follow(start: string) {
		let url = start;
		for (let hop = 0; hop <= redirects; hop++) {
			const { protocol, host } = new URL(url);
			if (protocol !== "https:" || !hosts.includes(host))
				throw new FinalError(`Refused to read ${url}`);
			await takeTurn();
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
