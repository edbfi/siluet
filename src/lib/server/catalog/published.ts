import { readBounded } from "../net/read-bounded";
import type { ReadFile } from "./check";

/** Where the daily build publishes. It is fixed, so nothing can point Siluet at another catalog. */
export const repository = "edbfi/siluet";
export const branch = "catalog";

export const isCommit = (name: string) => /^[0-9a-f]{40}$/.test(name);
export type CatalogFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Pin every file to the same commit, even if the branch moves during the download. */
export async function openPublished(fetch: CatalogFetch, signal: AbortSignal) {
	async function get(url: string, limit: number, headers: Record<string, string> = {}) {
		const response = await fetch(url, {
			// GitHub wants a name. This one is the same for everyone.
			headers: { "user-agent": "siluet", ...headers },
			credentials: "omit",
			redirect: "error",
			signal,
		});
		if (!response.ok) throw new Error(`GitHub answered with HTTP ${response.status}.`);
		return response.body ? readBounded(response.body, limit, signal) : new Uint8Array();
	}

	const answer = await get(`https://api.github.com/repos/${repository}/commits/${branch}`, 100, {
		accept: "application/vnd.github.sha",
	});
	const commit = new TextDecoder().decode(answer).trim();
	if (!isCommit(commit)) throw new Error("GitHub did not name a commit.");
	const read: ReadFile = (path, limit) =>
		get(`https://raw.githubusercontent.com/${repository}/${commit}/${path}`, limit);
	return { commit, read };
}
