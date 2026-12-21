import { type SQL, sql } from "drizzle-orm";
import type { ProviderId } from "../../shared/providers/connections";
import { resultWindowMs } from "../services/jobs/result-window";
import { resultEnd } from "./set-retry";

const firstReadDelay = 5_000;
export const readAllowedAt = (job: { next_read_at: number | null; created_at: number }) =>
	job.next_read_at ?? job.created_at + firstReadDelay;
export const readAllowedAtSql = sql`COALESCE(next_read_at, created_at + ${firstReadDelay})`;

/**
 * When automatic status reads run (G13e). The owner's direction (2026-12-01): check for
 * 5 minutes, pause, then check for the next 5 minutes, respecting the providers' APIs.
 *
 * The first span runs from acknowledgement to the job's stored deadline `d0` (`poll_deadline`, or
 * a video's own window). Then a 300 s pause and a 300 s span repeat, measured from `d0`.
 * Siluet adds the provider's documented retention duration to acknowledgement to cap the cycles.
 * A reported expiry can end them earlier:
 * - Poyo.ai `index.md` §8 (SHA-256 `00d01043d96b1829b480fd771e9f0a4ea8c343136881cd5957227152d3b6086e`):
 *   "Generated media files · Stored for 3 days, then automatically deleted". `image-status.md`
 *   (`cf439b0a…`) and `video-status.md` (`4ab63b2677026a2f01d47c196003e50591c19693723598082eb759bba2d0b2a4`):
 *   "accessible for 3 days after creation".
 * - ToAPIs retains generated images for 30 days (`tasks/image-status.md`, `6dca954b…`,
 *   re-read 2026-12-11, lines 514–522) and generated videos for 30 days (`tasks/video-status.md`,
 *   `36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63`, re-read 2026-12-09, line 561).
 *   A stored `expires_at` ends reads defensively. ToAPIs documents the field on completion
 *   for both media types, and Poyo.ai returns none.
 */
export const statusCycle = {
	activeMs: 300_000,
	cooldownMs: 300_000,
	endMs: resultWindowMs,
} satisfies { activeMs: number; cooldownMs: number; endMs: Record<ProviderId, number> };

/** What the schedule reads from a job: its first span's end, provider, acknowledgement and expiry. */
export type CycleSpan = {
	d0: number | null;
	provider: ProviderId;
	acknowledgedAt: number | null;
	expiresAt: number | null;
};

export type CycleEnd = { endAt: number; kind: "retention" | "expiry" };
export type Cycle = { open: true; closesAt: number } | { open: false; opensAt: number };

/** The local retention cutoff from acknowledgement, or an earlier reported expiry. */
export function endOf({ d0, provider, acknowledgedAt, expiresAt }: CycleSpan): CycleEnd | null {
	if (d0 === null || acknowledgedAt === null) return null;
	const retention = acknowledgedAt + statusCycle.endMs[provider];
	return expiresAt !== null && expiresAt < retention
		? { endAt: expiresAt, kind: "expiry" }
		: { endAt: retention, kind: "retention" };
}

/** The span or pause at `at`, or null once automatic reads have ended. */
export function cycleAt(span: CycleSpan, at: number): Cycle | null {
	const end = endOf(span);
	if (!end || span.d0 === null || at >= end.endAt) return null;
	const { activeMs, cooldownMs } = statusCycle;
	const { d0 } = span;
	let opensAt = d0 + cooldownMs;
	if (at < d0) return { open: true, closesAt: Math.min(d0, end.endAt) };
	if (at >= opensAt) {
		const phase = (at - opensAt) % (activeMs + cooldownMs);
		if (phase < activeMs)
			return { open: true, closesAt: Math.min(at - phase + activeMs, end.endAt) };
		opensAt = at - phase + activeMs + cooldownMs;
	}
	return opensAt >= end.endAt ? null : { open: false, opensAt };
}

/**
 * The next automatic read: the later of `now`, the stored next read (null counts as 0) and
 * `earliest`, moved to the next span's start when it falls in a pause. Null when reads have ended.
 */
export function nextCheckAt(
	span: CycleSpan,
	nextReadAt: number | null,
	now: number,
	earliest: number,
): number | null {
	const candidate = Math.max(now, nextReadAt ?? 0, earliest);
	const cycle = cycleAt(span, candidate);
	if (!cycle) return null;
	return cycle.open ? candidate : cycle.opensAt;
}

/**
 * Whether automatic reads run now: a span is open and the stored next read (null counts as 0)
 * falls inside it. Otherwise a job rests until `nextCheckAt`, or is manual when that is null.
 */
export function readsInSpan(span: CycleSpan, nextReadAt: number | null, now: number) {
	const current = cycleAt(span, now);
	return current?.open === true && (nextReadAt ?? 0) < current.closesAt;
}

// image_job.provider is CHECKed to poyo or toapis, so the ELSE branch is ToAPIs.
const retentionSql = sql`(image_job.submission_recorded_at+CASE image_job.provider WHEN 'poyo' THEN ${statusCycle.endMs.poyo} ELSE ${statusCycle.endMs.toapis} END)`;
const endSql = sql`MIN(${retentionSql},COALESCE(${resultEnd},${retentionSql}))`;

/** The SQL twin of `cycleAt(span, now)?.open` over image_job, given its deadline expression. */
export function cycleOpenSql(deadlineSql: SQL, now: number) {
	const { activeMs, cooldownMs } = statusCycle;
	return sql`(${deadlineSql} IS NOT NULL AND image_job.submission_recorded_at IS NOT NULL
		AND ${now}<${endSql}
		AND (${now}<${deadlineSql} OR (${now}>=${deadlineSql}+${cooldownMs}
			AND (${now}-${deadlineSql}-${cooldownMs})%${activeMs + cooldownMs}<${activeMs})))`;
}

/** The SQL twin of `readsInSpan(span, image_job.next_read_at, now)`, given its deadline expression. */
export function readsInSpanSql(deadlineSql: SQL, now: number) {
	const { activeMs, cooldownMs } = statusCycle;
	// An open span closes at d0 before the first pause, or `activeMs` after its own start.
	const closesAt = sql`MIN(${endSql}, CASE WHEN ${now}<${deadlineSql} THEN ${deadlineSql}
		ELSE ${now}-(${now}-${deadlineSql}-${cooldownMs})%${activeMs + cooldownMs}+${activeMs} END)`;
	return sql`(${cycleOpenSql(deadlineSql, now)} AND COALESCE(image_job.next_read_at,0)<${closesAt})`;
}

/** When the current span closes or the next opens. Used to expire a Jobs filter match. */
export function cycleBoundarySql(deadline: SQL, now: number) {
	const { activeMs, cooldownMs } = statusCycle;
	const period = activeMs + cooldownMs;
	const phase = sql`((${now}-${deadline})%${period})`;
	return sql`CASE WHEN ${now}<${endSql} THEN
		CASE WHEN ${now}<${deadline} THEN MIN(${endSql},${deadline})
		WHEN ${phase}<${cooldownMs} THEN
			CASE WHEN ${now}-${phase}+${cooldownMs}<${endSql} THEN ${now}-${phase}+${cooldownMs} END
		ELSE MIN(${endSql},${now}-${phase}+${period}) END END`;
}
