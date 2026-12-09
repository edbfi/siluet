import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { StoredEvent } from "../../shared/diagnostics/event";
import type { Connection, Queries, Step, Wrap } from "./diagnostic-store";

async function sizes(folder: string) {
	let db = 0;
	let wal = 0;
	let other = 0;
	for (const name of await readdir(folder)) {
		if (name !== "diagnostics.db" && !name.startsWith("diagnostics.db-")) continue;
		const size = (await lstat(join(folder, name)).catch(() => null))?.size ?? 0;
		if (name === "diagnostics.db") db = size;
		else if (name === "diagnostics.db-wal") wal = size;
		else other += size;
	}
	return { db, wal, other, total: db + wal + other };
}

/**
 * A connection wrapper that injects driver faults by step and measures the files after
 * every statement and transaction. A checkpoint's peak is bounded by the main file after it
 * plus the WAL before it, since backfill grows the file before the WAL is truncated.
 */
export function measuring() {
	const state = {
		peak: 0,
		growth: { insert: 0, prune: 0 } as Record<string, number>,
		steps: [] as Step[],
		/** Return a driver message to throw for this step, or null. */
		fault: (_step: Step): string | null => null,
		/** Runs after the page cap is set, as a real lower cap would. */
		afterPageCap: null as ((queries: Queries) => Promise<void>) | null,
	};
	const wrap: Wrap = (inner: Connection, folder: string) => {
		const measure = async () => {
			state.peak = Math.max(state.peak, (await sizes(folder)).total);
		};
		const inject = (step: Step) => {
			state.steps.push(step);
			const message = state.fault(step);
			if (message) throw new Error(message);
		};
		// Within a transaction the files only grow until commit, so measuring after it suffices.
		const queries = (q: Queries, inTransaction = false): Queries => ({
			async all(step, query) {
				inject(step);
				if (step === "checkpoint") {
					const before = await sizes(folder);
					const rows = await q.all(step, query);
					const after = await sizes(folder);
					state.peak = Math.max(state.peak, after.db + before.wal + before.other, after.total);
					return rows as never;
				}
				const rows = await q.all(step, query);
				if (step === "page-cap" && state.afterPageCap) await state.afterPageCap(q);
				if (!inTransaction) await measure();
				return rows as never;
			},
			async run(step, query) {
				inject(step);
				await q.run(step, query);
				if (!inTransaction) await measure();
			},
		});
		return {
			...queries(inner),
			async transaction(step, work) {
				const before = (await sizes(folder)).wal;
				const result = await inner.transaction(step, (tx) => work(queries(tx, true)));
				const after = await sizes(folder);
				state.growth[step] = Math.max(state.growth[step] ?? 0, after.wal - before);
				state.peak = Math.max(state.peak, after.total);
				return result;
			},
			close: () => inner.close(),
		};
	};
	return { state, wrap };
}

const letters = "abcdefghijklmnopqrstuvwxyz";
/** Random lowercase words: no pattern or known value hides them, so they keep their size. */
export function words(length: number) {
	const bytes = crypto.getRandomValues(new Uint8Array(length));
	let text = "";
	for (let i = 0; i < length; i++) text += i % 7 === 6 ? " " : letters[bytes[i] % 26];
	return text;
}

const levels = ["info", "warn", "error"] as const;
const categories = ["upload", "app", "diagnostics"] as const;

/** A stored event of about 4 KiB with dispersed index keys. */
export function maximumEvent(at: number, index: number): StoredEvent {
	const event: StoredEvent = {
		v: 1,
		at: new Date(at).toISOString(),
		level: levels[index % 3],
		category: categories[index % 3],
		type: "upload.failed",
		summary: words(200),
		provider: index % 4 === 0 ? null : index % 2 ? "poyo" : "toapis",
		model: null,
		operation: null,
		ids: {
			runtime: "runtime",
			job: crypto.randomUUID(),
			request: crypto.randomUUID(),
			providerRequest: null,
			providerTask: null,
		},
		attempt: null,
		http: null,
		providerCode: null,
		detail: {},
		excerpt: {},
	};
	const base = Buffer.byteLength(JSON.stringify(event));
	event.excerpt = { message: words(4096 - base - 16) };
	return event;
}
