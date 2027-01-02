import { sql } from "drizzle-orm";
import type { JsonObject } from "../../core/json";
import { list } from "../storage/sql";
import type { Storage } from "../storage/storage";
import { textsIn, withoutRequest } from "./private-text";
import type { Message, Requests } from "./requests";
import { type Job, readJob, readJobs } from "./table";

export const withheld = "Its message is left out because it may repeat your prompt.";

/** Decides which of a provider's words about a job may be kept, and where. */
export function createQuote({
	storage,
	requests,
}: {
	storage: Pick<Storage, "use">;
	requests: Pick<Requests, "read" | "keepMessage">;
}) {
	/**
	 * A job with every earlier one whose task its request names, since a provider can repeat their
	 * prompts as well. Null when one of their requests is gone.
	 */
	async function sourcesOf(job: Job) {
		const inputs: JsonObject[] = [];
		// Read again, as the owner may have stopped saving prompts since.
		const current = await storage.use((db) => readJob(db, job.id));
		const jobs = new Map([[job.id, current]]);
		for (const source of jobs.values()) {
			const input = source && (await requests.read(source));
			if (!input) return null;
			inputs.push(input);
			const earlier = await storage.use((db) =>
				readJobs(db, sql`provider=${job.provider} AND task IN (${list([...textsIn(input), ""])})`),
			);
			for (const found of earlier) if (!jobs.has(found.id)) jobs.set(found.id, found);
			// The owner may have removed the job that this one continues.
			const { continues } = source;
			if (continues && !jobs.has(continues))
				jobs.set(continues, await storage.use((db) => readJob(db, continues)));
		}
		return { jobs: [...jobs.values()].flatMap((source) => source ?? []), inputs };
	}
	/**
	 * The provider's words without the request. `text` is held to the strict comparison, so the
	 * database and Diagnostics may have it, and is missing when it may still repeat something. Whoever
	 * stores them asks for them and stores them in one `requests.inTurn`, with `answeredAt` if that
	 * changes.
	 */
	return async function quote(
		job: Job,
		text: string | undefined,
		key: string,
		answeredAt = job.answeredAt,
	) {
		const sources = text ? await sourcesOf(job) : null;
		const compare = (strict: boolean) => {
			if (!text || !sources) return;
			const safe = sources.jobs.flatMap(({ options }) => options.flatMap(({ value }) => value));
			return withoutRequest(text, { inputs: sources.inputs }, { key, safe, strict }) ?? undefined;
		};
		const strict = compare(true);
		return {
			text: strict,
			/**
			 * What to store in this column, where `say` puts the words in a sentence. If more can be said
			 * while every request involved is saved, that is sealed beside them for pages to show.
			 */
			async store(column: Message["column"], say: (text?: string) => string | null) {
				const stored = say(strict);
				const isSaved = sources?.jobs.every(({ requestKept }) => requestKept);
				const shown = isSaved ? say(strict ?? compare(false)) : stored;
				const jobs = sources?.jobs.map(({ id }) => id) ?? [];
				const message =
					shown && shown !== stored ? { column, stored, answeredAt, shown, jobs } : null;
				await requests.keepMessage(job.id, message);
				return stored;
			},
		};
	};
}
export type Quote = ReturnType<typeof createQuote>;
