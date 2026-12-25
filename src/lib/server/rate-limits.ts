import { sql } from "drizzle-orm";
import type { ProviderId } from "../../shared/providers/connections";
import type { InstallationTransaction } from "./installation";
import { pendingSubmitHolds, storedSubmitHold } from "./submit-holds";

// https://docs.poyo.ai/#10-rate-limits-concurrency
// https://docs.toapis.com/docs/en/api-reference/rate-limits/async-tasks
// Poyo permits 20 submissions/10s. ToAPIs' default group permits 5/s,
// 50/10s and 300/min. A rolling one-second ceiling of five satisfies all three.
const submitWindows = {
	poyo: { span: 10_000, limit: 20 },
	toapis: { span: 1_000, limit: 5 },
} satisfies Record<ProviderId, { span: number; limit: number }>;
// Siluet caps status queries at two per second on every provider (G13e).
export const queryWindow = { span: 1_000, limit: 2 };
const longestWindow = Math.max(
	queryWindow.span,
	...Object.values(submitWindows).map(({ span }) => span),
);

export async function nextProviderStart(
	tx: Pick<InstallationTransaction, "get">,
	provider: ProviderId,
	kind: "submit" | "query",
	now: number,
) {
	const { span, limit } = kind === "query" ? queryWindow : submitWindows[provider];
	const window = sql`COALESCE((
		SELECT started+${span} FROM provider_start WHERE provider=${provider} AND kind=${kind}
		AND started>${now - span} ORDER BY started DESC LIMIT 1 OFFSET ${limit - 1}
	),0)`;
	// Even a missing submit deadline must leave the rolling start limit intact.
	const gate = await tx.get<{ until: number }>(
		kind === "query"
			? sql`SELECT MAX(query_after,${window}) AS until FROM provider_gate WHERE provider=${provider}`
			: sql`SELECT MAX(COALESCE((SELECT ${storedSubmitHold} FROM provider_gate WHERE provider=${provider}),0),${window}) AS until`,
	);
	if (kind === "query") return gate?.until ?? 0;
	return Math.max(gate?.until ?? 0, (await pendingSubmitHolds(tx))?.get(provider) ?? 0);
}

export function queryWindowEnd(at: number) {
	return Math.min(8.64e15, at + queryWindow.span);
}

/** After handoff, keep the reply even if the adjustment or fallback hold fails. */
export async function retimeQueryStart(
	tx: InstallationTransaction,
	provider: ProviderId,
	row: number,
	at: number,
) {
	if (!Number.isSafeInteger(at)) throw new Error("Invalid query start.");
	try {
		if (
			await tx.get(sql`UPDATE provider_start SET started=${at}
			WHERE rowid=${row} AND provider=${provider} AND kind='query' RETURNING rowid`)
		)
			return;
	} catch {
		// The original start may expire early. Block new queries for a full window.
	}
	await recordQueryHold(tx, provider, queryWindowEnd(at)).catch(() => {});
}

export async function recordQueryHold(
	db: Pick<InstallationTransaction, "run">,
	provider: ProviderId,
	until: number,
) {
	await db.run(
		sql`UPDATE provider_gate SET query_after=MAX(query_after,${until}) WHERE provider=${provider}`,
	);
}

export async function submitCooldown(
	tx: Pick<InstallationTransaction, "get">,
	provider: ProviderId,
) {
	const gate = await tx.get<{ submit_after: number }>(
		sql`SELECT ${storedSubmitHold} AS submit_after FROM provider_gate WHERE provider=${provider}`,
	);
	return Math.max(gate?.submit_after ?? 0, (await pendingSubmitHolds(tx))?.get(provider) ?? 0);
}

/** Record a send start and return its row, so a positively unsent POST can withdraw it. */
export async function recordProviderStart(
	tx: InstallationTransaction,
	provider: ProviderId,
	kind: "submit" | "query",
	now: number,
) {
	await tx.run(sql`DELETE FROM provider_start WHERE started<=${now - longestWindow}`);
	const marked = await tx.get<{ id: number }>(
		sql`INSERT INTO provider_start VALUES(${provider},${kind},${now}) RETURNING rowid AS id`,
	);
	if (!marked) throw new Error("Provider start unavailable.");
	return marked.id;
}

/** Withdraw only the exact submit reservation that refused transport. */
export async function withdrawSubmitStart(
	tx: InstallationTransaction,
	provider: ProviderId,
	start: number,
	time: number,
) {
	const removed = await tx.get(sql`DELETE FROM provider_start WHERE rowid=${start}
		AND provider=${provider} AND kind='submit' AND started=${time} RETURNING rowid`);
	if (!removed) throw new Error("Submit reservation changed.");
}

export function retryTime(value: string | null, now: number) {
	if (!value) return now;
	if (/^\d+$/.test(value)) return Math.min(8.64e15, now + 1_000 * Number(value));
	const absolute = Date.parse(value);
	return Number.isFinite(absolute) ? Math.max(now, absolute) : now;
}

/**
 * A durable provider hold before which no upload starts (SPEC-upload-activity §5). Holds merge
 * to the later deadline and carry across jobs and restarts. Uploads never write `submit_after`.
 */
export async function recordUploadHold(
	tx: Pick<InstallationTransaction, "run">,
	provider: ProviderId,
	until: number,
) {
	await tx.run(
		sql`UPDATE provider_gate SET upload_after=MAX(upload_after,${until}) WHERE provider=${provider}`,
	);
}

// Only a terminal upload still occupying a dispatch place can owe a hold.
// An ordinary cooldown or a model submission also uses retry_at, but never matches.
export const pendingHold = sql`file_dispatch_place=1 AND retry_at IS NOT NULL AND task_id IS NULL
	AND state IN ('rejected','unknown') AND file_stop IS NOT 'cooldown'
	AND file_phase IN ('upload-rejected','upload-unknown','stored','unsent')`;

export async function readUploadHold(
	tx: Pick<InstallationTransaction, "get">,
	provider: ProviderId,
) {
	const gate = await tx.get<{ upload_after: number }>(
		sql`SELECT upload_after FROM provider_gate WHERE provider=${provider}`,
	);
	return gate?.upload_after ?? 0;
}
