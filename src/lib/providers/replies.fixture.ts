import type { DriverContext } from "../core/driver";
import type { Json } from "../core/json";

/** `source` says whether a reply was recorded from a real call or copied from the documentation. */
export type Reply = {
	source: string;
	status: number;
	headers?: Record<string, string>;
	body: Json;
};
export function answer({ status, headers, body }: Reply) {
	return new Response(JSON.stringify(body), { status, headers });
}

/** A context whose `fetch` gives one prepared answer and records what was sent. */
export function connect(reply: () => Response | Promise<Response>) {
	const sent: { url: string; init: RequestInit }[] = [];
	const context: DriverContext = {
		key: "test-key",
		signal: new AbortController().signal,
		fetch: async (url, init) => {
			sent.push({ url, init });
			return reply();
		},
	};
	return { context, sent };
}
