import type { Get } from "./source";

const byteLimit = 8_000_000;
const pauseMs = 250;
const tries = 3;
const redirects = 3;

/** An answer that asking again would not change. */
export class FinalError extends Error {
	constructor(
		message: string,
		readonly status?: number,
	) {
		super(message);
	}
}

/** Reads public pages one at a time from the given hosts only. */
export function politeGet(hosts: readonly string[]): Get {
	let next = 0;
	return async (url) => {
		for (let attempt = 1; ; attempt++) {
			const outcome = await follow(url).catch((error: Error) => error);
			if (typeof outcome === "string") return outcome;
			if (outcome instanceof FinalError) throw outcome;
			if (attempt === tries) throw new Error(`Could not read ${url}: ${outcome.message}`);
			next = Date.now() + attempt * 5_000;
		}
	};

	async function follow(start: string) {
		let url = start;
		for (let hop = 0; hop <= redirects; hop++) {
			const { protocol, host } = new URL(url);
			if (protocol !== "https:" || !hosts.includes(host))
				throw new FinalError(`Refused to read ${url}`);
			await Bun.sleep(Math.max(0, next - Date.now()));
			next = Date.now() + pauseMs;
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
	if (!response.ok) {
		await response.body?.cancel();
		const message = `${response.url} answered with HTTP ${response.status}`;
		throw response.status < 500 ? new FinalError(message, response.status) : new Error(message);
	}
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	for await (const chunk of response.body ?? []) {
		bytes += chunk.byteLength;
		if (bytes > byteLimit) throw new Error("the reply is too large");
		chunks.push(chunk);
	}
	return new TextDecoder().decode(Buffer.concat(chunks));
}
