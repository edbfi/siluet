import { type SQL, sql } from "drizzle-orm";
import type { Exchange } from "./net/provider-fetch";
import { redact } from "./redact";
import type { Storage } from "./storage/storage";

export const retentionMs = 30 * 86_400_000;
export const maxEvents = 5000;
const repeatMs = 60_000;
const pageSize = 50;

export const levels = ["info", "warning", "error"] as const;
export type Level = (typeof levels)[number];

/** Facts Siluet or a provider names by itself. Free text belongs in `text`, which is redacted. */
export type EventDetail = {
	method?: string;
	endpoint?: string;
	status?: number;
	ms?: number;
	requestId?: string;
	task?: string;
	code?: string;
	/** What the provider wrote. */
	text?: string;
};
export type StudioEvent = {
	id: number;
	at: number;
	level: Level;
	/** A dotted name, such as `provider.request`. */
	type: string;
	message: string;
	provider: string | null;
	job: string | null;
	detail: EventDetail;
};
export type NewEvent = Pick<StudioEvent, "level" | "type" | "message"> & {
	provider?: string;
	job?: string;
	detail?: EventDetail;
	/** Values to remove from the provider's text, such as the key and the prompt. */
	known?: readonly string[];
};

function safeDetail({ text, ...facts }: EventDetail, known?: readonly string[]) {
	const detail: Record<string, string | number> = {};
	for (const [name, value] of Object.entries(facts))
		if (typeof value === "number" || (value && /^[\w.:/{}-]{1,200}$/.test(value)))
			detail[name] = value;
	if (text) detail.text = redact(text, known);
	return detail;
}

type Row = Omit<StudioEvent, "detail"> & { detail: string };
const parse = (row: Row): StudioEvent => ({ ...row, detail: JSON.parse(row.detail) });

/** A record of what went wrong, kept on this computer for the owner. It never fails its caller. */
export function createDiagnostics(storage: Storage, now = Date.now) {
	const recent = new Map<string, number>();
	let writes = 0;

	const prune = () =>
		storage.use((db) =>
			db.run(sql`DELETE FROM event WHERE at<=${now() - retentionMs}
				OR id<=(SELECT max(id) FROM event)-${maxEvents}`),
		);
	/** The same problem again within a minute, as while a provider is down, adds nothing. */
	function repeated({ type, provider, job, message }: NewEvent) {
		for (const [key, at] of recent) if (at <= now() - repeatMs) recent.delete(key);
		const key = JSON.stringify([type, provider, job, message]);
		if (recent.has(key)) return true;
		recent.set(key, now());
		return false;
	}

	function record(event: NewEvent) {
		if (repeated(event)) return;
		const { level, type, message, provider = null, job = null, detail = {}, known } = event;
		const body = JSON.stringify(safeDetail(detail, known));
		storage
			.use((db) =>
				db.run(sql`INSERT INTO event (at, level, type, message, provider, job, detail)
					VALUES (${now()}, ${level}, ${type}, ${message}, ${provider}, ${job}, ${body})`),
			)
			.then(() => (writes++ % 100 ? undefined : prune()))
			.catch(() => {});
	}

	return {
		record,
		/** Note a provider exchange that failed or was refused. */
		recordExchange(provider: { id: string; name: string }, exchange: Exchange, job?: string) {
			const { failure, unsent, status, method, host, path, ms, requestId } = exchange;
			if (!failure && (status ?? 0) < 400) return;
			record({
				level: "warning",
				type: "provider.request",
				message: failure
					? `${provider.name} did not complete a request (${failure})${unsent ? ". Nothing was sent" : ""}.`
					: `${provider.name} answered with HTTP ${status}.`,
				provider: provider.id,
				job,
				detail: { method, endpoint: host + path, status, ms, requestId },
			});
		},
		/** Newest first. `older` continues the list. */
		async list({ level, provider, before }: { level?: Level; provider?: string; before?: number }) {
			const where: SQL[] = [sql`1`];
			if (level)
				where.push(
					sql`level IN (${sql.join(
						levels.slice(levels.indexOf(level)).map((l) => sql`${l}`),
						sql`,`,
					)})`,
				);
			if (provider) where.push(sql`provider=${provider}`);
			if (before) where.push(sql`id<${before}`);
			const rows = await storage.use((db) =>
				db.all<Row>(sql`SELECT * FROM event WHERE ${sql.join(where, sql` AND `)}
					ORDER BY id DESC LIMIT ${pageSize + 1}`),
			);
			const events = rows.slice(0, pageSize).map(parse);
			return { events, older: rows.length > pageSize ? (events.at(-1)?.id ?? null) : null };
		},
		/** One event with those before it that concern the same job, or else the same provider. */
		read: (id: number) =>
			storage.use(async (db) => {
				const row = await db.get<Row>(sql`SELECT * FROM event WHERE id=${id}`);
				if (!row) return null;
				const same = row.job ? sql`job=${row.job}` : sql`provider IS ${row.provider}`;
				const related = await db.all<Row>(sql`SELECT * FROM event
					WHERE id<${id} AND at>${row.at - 3_600_000} AND ${same} ORDER BY id DESC LIMIT 20`);
				return { event: parse(row), related: related.reverse().map(parse) };
			}),
		async clear() {
			recent.clear();
			await storage.use((db) => db.run(sql`DELETE FROM event`));
		},
	};
}
export type Diagnostics = ReturnType<typeof createDiagnostics>;
