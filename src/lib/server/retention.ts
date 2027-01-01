import { sql } from "drizzle-orm";
import {
	type CleanupPreview,
	maxRetentionDays,
	type RetentionKind,
	retentionKinds,
	type StorageSummary,
} from "../core/retention";
import { eventDays } from "./diagnostics";
import type { Gallery } from "./gallery";
import type { Attachments } from "./jobs/attachments";
import type { Requests } from "./jobs/requests";
import { list } from "./jobs/table";
import { hour, minute } from "./jobs/timing";
import { oneAtATime } from "./one-at-a-time";
import { Refused } from "./refused";
import { copies, measure } from "./retention-queries";
import type { Connection, Storage, Transaction } from "./storage/storage";

const day = 24 * hour;
const batch = 32;
type Rule = {
	kind: RetentionKind;
	days: number | null;
	lastRun: number | null;
	failed: number;
	cutoff: number | null;
};

async function rules(db: Pick<Connection, "all">) {
	const rows = await db.all<Rule>(
		sql`SELECT kind, days, last_run AS lastRun, failed, cutoff FROM retention`,
	);
	return retentionKinds.map(
		(kind) =>
			rows.find((row) => row.kind === kind) ?? {
				kind,
				days: kind === "events" ? eventDays : null,
				lastRun: null,
				failed: 0,
				cutoff: null,
			},
	);
}

function age(days: number) {
	if (!Number.isInteger(days) || days < 0 || days > maxRetentionDays)
		throw new Refused(400, "Choose how long to keep these items.");
	return days * day;
}

/** Durable lists of IDs keep an interrupted cleanup from growing to include newer files. */
export function createRetention({
	storage,
	requests,
	attachments,
	gallery,
	now,
	signal,
}: {
	storage: Storage;
	requests: Requests;
	attachments: Attachments;
	gallery: Gallery;
	now: () => number;
	signal: AbortSignal;
}) {
	const inTurn = oneAtATime();
	const retry = new Map<RetentionKind, number>();
	const check = () => {
		if (signal.aborted) throw new Refused(409, "Siluet is locking. Try again after that.");
	};

	async function finish(tx: Transaction, kind: RetentionKind) {
		await tx.run(
			sql`UPDATE retention SET cutoff=NULL, failed=0, last_run=${now()} WHERE kind=${kind}`,
		);
	}

	async function begin(
		tx: Transaction,
		kind: RetentionKind,
		days: number | null,
		configure: boolean,
		expected?: CleanupPreview,
	) {
		const at = now();
		const cutoff = days === null ? null : at - age(days);
		if (cutoff !== null && expected) {
			const review = await measure(tx, kind, at, cutoff);
			if (
				review.revision !== expected.revision ||
				review.count !== expected.count ||
				review.bytes !== expected.bytes ||
				review.repeats !== expected.repeats
			)
				throw new Refused(409, "The items have changed. Review the cleanup again.");
		}
		const initial = kind === "events" ? eventDays : null;
		await tx.run(sql`INSERT INTO retention (kind, days, cutoff) VALUES
			(${kind}, ${configure ? days : initial}, ${cutoff}) ON CONFLICT (kind) DO UPDATE SET
			days=${configure ? sql`excluded.days` : sql`retention.days`}, cutoff=excluded.cutoff, failed=0`);
		await tx.run(sql`DELETE FROM cleanup WHERE kind=${kind}`);
		if (cutoff === null) return;
		const candidates = copies(kind, at, cutoff);
		if (kind === "events") {
			await tx.run(sql`DELETE FROM event WHERE id IN (SELECT id FROM (${candidates}))`);
			return finish(tx, kind);
		}
		await tx.run(sql`INSERT INTO cleanup (kind,id) SELECT ${kind}, id FROM (${candidates})`);
	}

	async function remove(kind: RetentionKind, cutoff: number, ids: string[]) {
		const eligible = copies(kind, now(), cutoff, ids);
		if (kind === "inputs") return attachments.expire(eligible);
		const rows = await storage.use((db) => db.all<{ id: string }>(eligible));
		if (kind === "prompts") return requests.expire(rows.map((row) => row.id));
		for (const { id } of rows) {
			check();
			await gallery.remove(id);
		}
	}

	/** One batch per turn so sends can interleave and a lock waits for at most one batch. */
	async function advance(rule: Rule) {
		const { kind, cutoff } = rule;
		if (cutoff === null) return;
		try {
			const rows = await storage.use((db) =>
				db.all<{ id: string }>(sql`SELECT id FROM cleanup
				WHERE kind=${kind} ORDER BY id LIMIT ${batch}`),
			);
			const ids = rows.map(({ id }) => id);
			check();
			if (ids.length) await remove(kind, cutoff, ids);
			await storage.transaction(async (tx) => {
				if (ids.length)
					await tx.run(sql`DELETE FROM cleanup WHERE kind=${kind} AND id IN (${list(ids)})`);
				if (ids.length < batch) await finish(tx, kind);
			});
			retry.delete(kind);
		} catch {
			if (!signal.aborted) {
				retry.set(kind, now() + 5 * minute);
				await storage.use((db) => db.run(sql`UPDATE retention SET failed=1 WHERE kind=${kind}`));
			}
		}
	}

	async function run(
		kind: RetentionKind,
		days: number | null,
		configure: boolean,
		expected?: CleanupPreview,
	) {
		if (configure && (days === 0 || (days === null && kind === "events")))
			throw new Refused(400, "Choose how long to keep these items.");
		await inTurn(async () => {
			check();
			const current = (await storage.use(rules)).find((row) => row.kind === kind);
			if (current && current.cutoff !== null && !current.failed)
				throw new Refused(409, "Cleanup is already running. Refresh to see its progress.");
			await storage.transaction((tx) => begin(tx, kind, days, configure, expected));
			retry.delete(kind);
			// Finish small cleanups here. The worker takes the rest in the background.
			if (days === null || kind === "events") return;
			const rule = (await storage.use(rules)).find((row) => row.kind === kind);
			if (rule) await advance(rule);
			check();
		});
	}

	return {
		async read(): Promise<StorageSummary> {
			const summary = {} as StorageSummary;
			const queued = await storage.use((db) =>
				db.all<{ kind: RetentionKind; n: number }>(
					sql`SELECT kind, count(*) AS n FROM cleanup GROUP BY kind`,
				),
			);
			for (const { kind, days, lastRun, failed } of await storage.use(rules)) {
				const { count, bytes } = await storage.use((db) => measure(db, kind, now()));
				const remaining = queued.find((row) => row.kind === kind)?.n ?? 0;
				summary[kind] = { days, lastRun, failed: !!failed, count, bytes, remaining };
			}
			return summary;
		},
		preview: (kind: RetentionKind, days: number) =>
			storage.use((db) => measure(db, kind, now(), now() - age(days))),
		configure: (kind: RetentionKind, days: number | null, expected?: CleanupPreview) =>
			run(kind, days, true, expected),
		clean: (kind: RetentionKind, days: number, expected?: CleanupPreview) =>
			run(kind, days, false, expected),
		/** After opening and daily while open. A failed batch is retried after a short rest. */
		step: () =>
			inTurn(async () => {
				if (signal.aborted) return false;
				const due = (await storage.use(rules)).find(
					({ kind, days, lastRun, cutoff }) =>
						(retry.get(kind) ?? 0) <= now() &&
						(cutoff !== null || (days !== null && (lastRun === null || lastRun <= now() - day))),
				);
				if (!due) return false;
				if (due.cutoff !== null) await advance(due);
				else await storage.transaction((tx) => begin(tx, due.kind, due.days, false));
				return true;
			}),
		close: () => inTurn(async () => {}),
	};
}
export type Retention = ReturnType<typeof createRetention>;
