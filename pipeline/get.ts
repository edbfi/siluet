import type { Get } from "./source";

const byteLimit = 8_000_000;
const pauseMs = 250;
const tries = 3;

/** Reads public pages one at a time from the given hosts only. */
export function politeGet(hosts: readonly string[]): Get {
	let next = 0;
	return async (url, { token } = {}) => {
		const { protocol, host } = new URL(url);
		if (protocol !== "https:" || !hosts.includes(host)) throw new Error(`Refused to read ${url}`);
		for (let attempt = 1; ; attempt++) {
			await Bun.sleep(Math.max(0, next - Date.now()));
			next = Date.now() + pauseMs;
			const outcome = await read(url, token).catch((error: Error) => error);
			if (typeof outcome === "string") return outcome;
			if (attempt === tries) throw new Error(`Could not read ${url}: ${outcome.message}`);
			next = Date.now() + attempt * 5_000;
		}
	};
}

async function read(url: string, token?: string) {
	const headers: Record<string, string> = { "user-agent": "catalog-builder" };
	if (token) headers.authorization = `Bearer ${token}`;
	const response = await fetch(url, {
		headers,
		// A redirect could leave the allowed hosts.
		redirect: "error",
		signal: AbortSignal.timeout(30_000),
	});
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	for await (const chunk of response.body ?? []) {
		bytes += chunk.byteLength;
		if (bytes > byteLimit) throw new Error("the reply is too large");
		chunks.push(chunk);
	}
	return new TextDecoder().decode(Buffer.concat(chunks));
}
