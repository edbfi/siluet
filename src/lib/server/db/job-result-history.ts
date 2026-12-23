import { wanMediaAddress } from "../../shared/media-catalog/toapis-wan26";
import type { ResultKeys } from "./job-result-crypto";
import type { ResultLink } from "./job-result-links";

export type Entry = [position: number, role: ResultLink["role"], digest: string, deadline: number];
export type AddressHistory = {
	entries: Entry[];
	admitUntil?: number;
	redirects?: string[];
	/** Those of the redirects that led to a clip or sound the job submitted. */
	returned?: string[];
	/** The primaries whose backup was, or led to, one of those files. It explains only their failure. */
	returnedWith?: string[];
	exhausted?: true;
	/** Pair windows can initially contain gaps alone, without a dated link. */
	firstObservedAt?: number;
};

// Only Jobs needs the position history. Save compares the current response.
export function rememberAddress(
	stored: AddressHistory,
	{ position, role, url }: ResultLink,
	end: number,
	keys: Pick<ResultKeys, "digest">,
	mode: "ordinary" | "pair",
	exhausted = stored.exhausted === true,
) {
	const history = stored.entries;
	const pair = mode === "pair";
	if (pair && position !== 1 && position !== 2) return null;
	const digest = keys.digest(pair ? wanMediaAddress(new URL(url)) : url);
	const known = history.filter((entry) => entry[2] === digest);
	if (pair && (known.some((entry) => entry[0] !== position) || (!known.length && exhausted)))
		return null;
	// An address keeps its earliest deadline, even when it switches roles.
	const deadline = Math.min(end, ...known.map((entry) => entry[3]));
	for (const entry of known) entry[3] = deadline;
	if (!known.some((entry) => entry[0] === position && entry[1] === role)) {
		const count = history.filter((entry) => entry[0] === position && entry[1] === role).length;
		if (count < 32) history.push([position, role, digest, deadline]);
		else if (!known.length) {
			if (!pair) return { deadline, untracked: true };
			// A cutoff cannot establish which position saw an untracked address.
			stored.exhausted = true;
			return null;
		}
	}
	return { deadline };
}
