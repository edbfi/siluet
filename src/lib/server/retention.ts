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
import { hour, minute } from "./jobs/timing";
import { oneAtATime } from "./one-at-a-time";
import { Refused } from "./refused";
import { copies, measure } from "./retention-queries";
import { list } from "./storage/sql";
import type { Connection, Storage, Transaction } from "./storage/storage";

const day = 24 * hour;
const batch = 32;
type Rule = {
	kind: RetentionKind;
	days: number | null;
	startedAt: number;
	lastRun: number | null;
	failed: number;
	cutoff: number | null;
};

async function rules(db: Pick<Connection, "all">) {
	const rows = await db.all<Rule>(
		sql`SELECT kind, days, started_at AS startedAt, last_run AS lastRun, failed, cutoff FROM retention`,
	);
	return retentionKinds.map(
		(kind) =>
			rows.find((row) => row.kind === kind) ?? {
				kind,
				days: kind === "events" ? eventDays : null,
				startedAt: 0,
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
	requests: Pick<Requests, "expire">;
	attachments: Pick<Attachments, "expire">;
	gallery: Pick<Gallery, "remove">;
	now: () => number;
	signal: AbortSignal;
}) {
	const inTurn = oneAtATime();
	const retry = new Map<RetentionKind, number>();
	// Leave failed IDs in the durable queue, but finish the rest before retrying them.
	const after = new Map<RetentionKind, string>();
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
		const includeDrafts =
			!!expected?.includeDrafts && kind === "inputs" && !configure && days === 0;
		if (cutoff !== null && expected) {
			const review = await measure(tx, kind, at, cutoff, includeDrafts);
			if (
				review.revision !== expected.revision ||
				review.count !== expected.count ||
				review.bytes !== expected.bytes ||
				review.repeats !== expected.repeats
			)
				throw new Refused(409, "The items have changed. Review the cleanup again.");
		}
		const initial = kind === "events" ? eventDays : null;
		await tx.run(sql`INSERT INTO retention (kind, days, cutoff, started_at) VALUES
			(${kind}, ${configure ? days : initial}, ${cutoff}, ${at}) ON CONFLICT (kind) DO UPDATE SET
			started_at=excluded.started_at,
			days=${configure ? sql`excluded.days` : sql`retention.days`}, cutoff=excluded.cutoff, failed=0`);
		await tx.run(sql`DELETE FROM cleanup WHERE kind=${kind}`);
		if (cutoff === null) return;
		const candidates = copies(kind, at, cutoff, undefined, includeDrafts);
		if (kind === "events") {
			await tx.run(sql`DELETE FROM event WHERE id IN (SELECT id FROM (${candidates}))`);
			return finish(tx, kind);
		}
		await tx.run(sql`INSERT INTO cleanup (kind,id) SELECT ${kind}, id FROM (${candidates})`);
		if (includeDrafts)
			await tx.run(sql`DELETE FROM attachment_draft WHERE attachment IN
				(SELECT id FROM cleanup WHERE kind='inputs')`);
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

	/** On a partial failure, recheck each copy so one bad file need not hold up the rest. */
	async function removeBatch(kind: RetentionKind, cutoff: number, ids: string[]) {
		if (!ids.length) return [];
		try {
			await remove(kind, cutoff, ids);
			return ids;
		} catch {
			const done: string[] = [];
			if (ids.length === 1) return done;
			for (const id of ids) {
				check();
				try {
					await remove(kind, cutoff, [id]);
					done.push(id);
				} catch {
					// Its ID stays in the queue.
				}
			}
			return done;
		}
	}

	/** One batch per turn so sends can interleave and a lock waits for at most one batch. */
	async function advance(rule: Rule) {
		const { kind, cutoff } = rule;
		if (cutoff === null) return;
		try {
			const rows = await storage.use((db) =>
				db.all<{ id: string }>(sql`SELECT id FROM cleanup
				WHERE kind=${kind} AND id>${after.get(kind) ?? ""} ORDER BY id LIMIT ${batch + 1}`),
			);
			const ids = rows.slice(0, batch).map(({ id }) => id);
			check();
			const done = await removeBatch(kind, cutoff, ids);
			check();
			const more = rows.length > batch;
			const failed = await storage.transaction(async (tx) => {
				if (done.length)
					await tx.run(sql`DELETE FROM cleanup WHERE kind=${kind} AND id IN (${list(done)})`);
				if (more) return false;
				if (await tx.get(sql`SELECT id FROM cleanup WHERE kind=${kind} LIMIT 1`)) {
					await tx.run(sql`UPDATE retention SET failed=1 WHERE kind=${kind}`);
					return true;
				}
				await finish(tx, kind);
				return false;
			});
			if (more) after.set(kind, ids.at(-1) ?? "");
			else after.delete(kind);
			if (failed) retry.set(kind, now() + 5 * minute);
			else retry.delete(kind);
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
			after.delete(kind);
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
		preview: (kind: RetentionKind, days: number, includeDrafts = false) =>
			storage.use((db) =>
				measure(
					db,
					kind,
					now(),
					now() - age(days),
					includeDrafts && kind === "inputs" && days === 0,
				),
			),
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
				if (due.cutoff === null)
					await storage.transaction((tx) => begin(tx, due.kind, due.days, false));
				else if (due.failed && due.days !== null && due.startedAt <= now() - day) {
					// Keep retrying the original IDs. Only the daily rule can add new ones.
					const at = now();
					const cutoff = at - age(due.days);
					const candidates = copies(due.kind, at, cutoff);
					await storage.transaction(async (tx) => {
						await tx.run(sql`INSERT OR IGNORE INTO cleanup (kind,id)
							SELECT ${due.kind}, id FROM (${candidates})`);
						await tx.run(sql`UPDATE retention SET started_at=${at}, cutoff=max(cutoff,${cutoff}), failed=0
							WHERE kind=${due.kind}`);
					});
					after.delete(due.kind);
				} else await advance(due);
				return true;
			}),
		close: () => inTurn(async () => {}),
	};
}
export type Retention = ReturnType<typeof createRetention>;
