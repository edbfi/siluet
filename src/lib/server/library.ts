import { type SQL, sql } from "drizzle-orm";
import type { Page } from "../core/contract";
import { jobStates } from "../core/job";
import { isObject } from "../core/json";
import { type LibrarySearch, maxLibraryIds } from "../core/library";
import { promptLine } from "../core/prompt-line";
import type { Requests } from "./jobs/requests";
import { Refused } from "./refused";
import { list } from "./storage/sql";
import type { Connection, Storage } from "./storage/storage";

type Search = Omit<LibrarySearch, "view">;
type Cursor = { at: number; seq: number };
type Candidate = Cursor & { job: string | null };

const cursor = ({ at, seq }: Cursor) => `${at}.${seq}`;
function position(value: string) {
	const [at, seq] = value.split(".").map(Number);
	return { at, seq };
}

function validCursor(value: unknown) {
	if (typeof value !== "string" || !/^-?\d{1,16}\.\d{1,16}$/.test(value)) return false;
	const { at, seq } = position(value);
	return Number.isSafeInteger(at) && Number.isSafeInteger(seq) && seq > 0;
}

const text = (value: unknown, limit: number) =>
	typeof value === "string" && value.length <= limit && !!value.trim();
const day = (value: unknown): value is string =>
	typeof value === "string" &&
	/^\d{4}-\d{2}-\d{2}$/.test(value) &&
	!Number.isNaN(Date.parse(value)) &&
	new Date(value).toISOString().startsWith(value);

export function isLibrarySearch(value: unknown): value is LibrarySearch {
	if (!isObject(value)) return false;
	const { view, filters, after, before, around, ids } = value;
	if ((view !== "gallery" && view !== "jobs") || !isObject(filters)) return false;
	const { model, provider, kind, from, to, state, prompt } = filters;
	return (
		[after, before, around, ids].filter((v) => v !== undefined).length <= 1 &&
		(after === undefined || validCursor(after)) &&
		(before === undefined || validCursor(before)) &&
		(around === undefined || text(around, 256)) &&
		(ids === undefined ||
			(Array.isArray(ids) &&
				ids.length > 0 &&
				ids.length <= maxLibraryIds &&
				ids.every((id) => text(id, 256)))) &&
		(model === undefined || text(model, 512)) &&
		(provider === undefined || text(provider, 256)) &&
		(kind === undefined ||
			kind === "image" ||
			kind === "video" ||
			(view === "gallery" && kind === "other")) &&
		(from === undefined || day(from)) &&
		(to === undefined || day(to)) &&
		(!from || !to || from <= to) &&
		(state === undefined || (view === "jobs" && jobStates.some((s) => s === state))) &&
		(prompt === undefined || text(prompt, 512))
	);
}

/** End a range at the next local midnight, including a day when the clocks change. */
function midnight(day: string, next = false) {
	const date = new Date(`${day}T00:00:00`);
	if (next) date.setHours(24, 0, 0, 0);
	return date.getTime();
}

/** The cursor belongs to the last row examined, even if its prompt did not match. */
async function candidates(db: Connection, search: LibrarySearch, limit: number) {
	const { view, filters, after, before, around, ids } = search;
	const gallery = view === "gallery";
	const time = gallery ? sql`saved_at` : sql`created_at`;
	const table = gallery ? sql`asset` : sql`job`;
	const select = gallery
		? sql`SELECT seq, saved_at AS at, job`
		: sql`SELECT seq, created_at AS at, id AS job`;
	const where: SQL[] = [];
	if (gallery) where.push(sql`missing=0`);
	if (filters.provider) where.push(sql`provider=${filters.provider}`);
	if (filters.kind) where.push(gallery ? sql`kind=${filters.kind}` : sql`output=${filters.kind}`);
	if (filters.state) where.push(sql`state=${filters.state}`);
	if (filters.from) where.push(sql`${time}>=${midnight(filters.from)}`);
	if (filters.to) where.push(sql`${time}<${midnight(filters.to, true)}`);
	if (filters.model) {
		const name = filters.model.trim();
		where.push(sql`(instr(lower(title), lower(${name})) OR instr(lower(model), lower(${name})))`);
	}
	if (filters.prompt)
		where.push(
			gallery
				? sql`EXISTS (SELECT 1 FROM job WHERE id=asset.job AND request_kept=1)`
				: sql`request_kept=1`,
		);
	const condition = where.length ? sql.join(where, sql` AND `) : sql`1`;
	if (ids) {
		// Look up the IDs first. Otherwise a filter such as kind can make Turso scan every image.
		const fields = gallery
			? sql`saved_at, job, missing, kind`
			: sql`created_at, request_kept, state, output`;
		const rows = await db.all<Candidate>(sql`WITH wanted AS MATERIALIZED (
			SELECT seq, id, provider, model, title, ${fields} FROM ${table} WHERE id IN (${list(ids)})
		) ${select} FROM wanted AS ${table} WHERE ${condition} ORDER BY ${time} DESC, seq DESC`);
		return { rows };
	}
	const query = sql`${select} FROM ${table} WHERE ${condition}`;

	function read(newer: boolean, start?: Cursor) {
		const order = newer ? sql`ASC` : sql`DESC`;
		const boundary = newer ? sql`>=` : sql`<=`;
		const beyond = newer ? sql`>` : sql`<`;
		// An explicit date bound lets the index seek straight to that day, even for a deep page.
		const range = start
			? sql`AND ${time} ${boundary} ${start.at} AND (${time} != ${start.at} OR seq ${beyond} ${start.seq})`
			: sql``;
		return db.all<Candidate>(
			sql`${query} ${range} ORDER BY ${time} ${order}, seq ${order} LIMIT ${limit + 1}`,
		);
	}

	if (around) {
		const anchor = await db.get<Candidate>(sql`${query} AND id=${around}`);
		if (!anchor) return { rows: [] };
		const newer = await read(true, anchor);
		const older = await read(false, anchor);
		const above = Math.min(newer.length, Math.max(Math.floor(limit / 2), limit - older.length - 1));
		const below = limit - above - 1;
		return {
			rows: [...newer.slice(0, above).reverse(), anchor, ...older.slice(0, below)],
			hasNewer: newer.length > above,
			hasOlder: older.length > below,
		};
	}

	const start = after ?? before;
	const found = await read(!!before, start ? position(start) : undefined);
	const rows = found.slice(0, limit);
	return {
		rows: before ? rows.reverse() : rows,
		hasNewer: before ? found.length > limit : !!after,
		hasOlder: !!before || found.length > limit,
	};
}

export function createListing<Item>({
	view,
	storage,
	requests,
	signal,
	describe,
}: {
	view: LibrarySearch["view"];
	storage: Pick<Storage, "use">;
	requests: Pick<Requests, "readKept" | "deletion">;
	signal: AbortSignal;
	describe: (where: SQL, lines?: Map<string, string>) => Promise<Item[]>;
}) {
	const gallery = view === "gallery";
	const limit = gallery ? 60 : 40;
	const order = gallery ? sql`saved_at DESC, seq DESC` : sql`created_at DESC, seq DESC`;

	return async function page(
		search: Search = { filters: {} },
		cancel?: AbortSignal,
	): Promise<Page<Item> & { deletion: string }> {
		const deletion = requests.deletion();
		function check() {
			if (signal.aborted || cancel?.aborted) throw new Refused(409, "Search stopped.");
			if (requests.deletion() !== deletion)
				throw new Refused(409, "Saved prompts changed. Search again.");
		}
		check();
		const { rows, hasNewer, hasOlder } = await storage.use((db) =>
			candidates(db, { ...search, view }, limit),
		);
		const first = rows[0];
		const last = rows.at(-1);
		const prompt = search.filters.prompt?.trim().toLowerCase();
		let matches = rows;
		let lines: Map<string, string> | undefined;
		let scanned = 0;
		if (prompt) {
			lines = new Map();
			// Outside the database turn. Open each job's sealed request once, even for several files.
			for (const id of new Set(rows.map(({ job }) => job))) {
				if (!id) continue;
				check();
				const input = await requests.readKept({ id, requestKept: 1 });
				scanned++;
				if (typeof input?.prompt !== "string" || !input.prompt.toLowerCase().includes(prompt))
					continue;
				const line = promptLine(input);
				if (line) lines.set(id, line);
			}
			matches = rows.filter(({ job }) => job && lines?.has(job));
		}
		// A selection can span several pages. Open at most one page of prompt lines at once.
		const items: Item[] = [];
		for (let start = 0; start < matches.length; start += limit) {
			check();
			const batch = matches.slice(start, start + limit).map(({ seq }) => seq);
			items.push(...(await describe(sql`seq IN (${list(batch)}) ORDER BY ${order}`, lines)));
		}
		check();
		return {
			items,
			deletion,
			...(hasNewer && first ? { previous: cursor(first) } : {}),
			...(hasOlder && last ? { next: cursor(last) } : {}),
			...(prompt
				? { scanned, moreToScan: items.length < limit && !!(search.before ? hasNewer : hasOlder) }
				: {}),
		};
	};
}
