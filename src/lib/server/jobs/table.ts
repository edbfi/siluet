import { type SQL, sql } from "drizzle-orm";
import type { Charge, TaskState } from "../../core/driver";
import type { JobState } from "../../core/job";
import type { Json } from "../../core/json";
import type { OutputKind } from "../../core/model";
import type { Estimate } from "../../core/price";
import type { Connection, Transaction } from "../storage/storage";

/** The request that continues a task, as its driver describes it. */
type NextStep = Pick<Extract<TaskState, { state: "needs-input" }>, "operation" | "input">;

export type Job = {
	seq: number;
	id: string;
	send: string;
	position: number;
	batchJobs: number;
	provider: string;
	operation: string;
	model: string;
	title: string;
	output: OutputKind;
	options: { label: string; value: Json }[];
	estimate: Estimate;
	catalogBuiltAt: string;
	referenceField: string | null;
	continues: string | null;
	claimedBy: string | null;
	keyRevision: number;
	requestKept: number;
	state: JobState;
	paused: number;
	attempts: number;
	message: string | null;
	notice: string | null;
	progress: number | null;
	task: string | null;
	next: NextStep | null;
	charge: Charge | null;
	createdAt: number;
	sentAt: number | null;
	answeredAt: number | null;
	endedAt: number | null;
	actAt: number | null;
	chargeAt: number | null;
};

export type Changes = Partial<Omit<Job, "seq" | "id">>;

/** Each property's column, in the order they are read. */
const columns = {
	seq: "seq",
	id: "id",
	send: "send",
	position: "position",
	batchJobs: "batch_jobs",
	provider: "provider",
	operation: "operation",
	model: "model",
	title: "title",
	output: "output",
	options: "options",
	estimate: "estimate",
	catalogBuiltAt: "catalog_built_at",
	referenceField: "reference_field",
	continues: "continues",
	claimedBy: "claimed_by",
	keyRevision: "key_revision",
	requestKept: "request_kept",
	state: "state",
	paused: "paused",
	attempts: "attempts",
	message: "message",
	notice: "notice",
	progress: "progress",
	task: "task",
	next: "next",
	charge: "charge",
	createdAt: "created_at",
	sentAt: "sent_at",
	answeredAt: "answered_at",
	endedAt: "ended_at",
	actAt: "act_at",
	chargeAt: "charge_at",
} satisfies Record<keyof Job, string>;

const selected = sql.raw(
	Object.entries(columns)
		.map(([property, column]) => `${column} AS ${property}`)
		.join(", "),
);
const stored = (value: unknown) =>
	typeof value === "object" && value !== null ? JSON.stringify(value) : value;
const parsed = ["options", "estimate", "next", "charge"] as const;

type Row = Record<keyof Job, unknown>;
function readRow(row: Row) {
	for (const name of parsed)
		if (typeof row[name] === "string") row[name] = JSON.parse(row[name] as string);
	return row as Job;
}

export const list = (values: readonly unknown[]) =>
	sql.join(
		values.map((value) => sql`${value}`),
		sql`, `,
	);

/** Jobs that meet a condition, which may end in an order and a limit. */
export const readJobs = async (db: Pick<Connection, "all">, where: SQL) =>
	(await db.all<Row>(sql`SELECT ${selected} FROM job WHERE ${where}`)).map(readRow);

export const readJob = async (db: Pick<Connection, "all">, id: string) =>
	(await readJobs(db, sql`id=${id}`))[0];

export function insertJob(tx: Transaction, job: Omit<Job, "seq">, requestBytes = 0) {
	const names = Object.keys(job) as (keyof typeof job)[];
	return tx.run(sql`INSERT INTO job (request_bytes, ${sql.raw(names.map((name) => columns[name]).join(", "))})
		VALUES (${requestBytes}, ${list(names.map((name) => stored(job[name])))})`);
}

/**
 * Change a job if it is still in one of these states, and say whether it was. The owner can cancel or
 * remove it at any time, so every step of the worker goes through here. A job whose task another job
 * has claimed changes only on behalf of that job, so one task is never followed or billed twice.
 */
export async function changeJob(
	db: Pick<Connection, "get">,
	id: string,
	from: readonly JobState[],
	changes: Changes,
	claimedBy: string | null = null,
) {
	const set = Object.entries(changes).map(
		([name, value]) => sql`${sql.raw(columns[name as keyof Job])}=${stored(value)}`,
	);
	return !!(await db.get(sql`UPDATE job SET ${sql.join(set, sql`, `)}
		WHERE id=${id} AND state IN (${list(from)}) AND claimed_by IS ${claimedBy} RETURNING id`));
}
