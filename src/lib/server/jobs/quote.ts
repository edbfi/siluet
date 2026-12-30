import { sql } from "drizzle-orm";
import type { JsonObject } from "../../core/json";
import type { Storage } from "../storage/storage";
import { textsIn, withoutRequest } from "./private-text";
import type { Requests } from "./requests";
import { type Job, list, readJob, readJobs } from "./table";

export const withheld = "Its message is left out because it may repeat your prompt.";

/** Decides which of a provider's words about a job may be kept. */
export function createQuote({ storage, requests }: { storage: Storage; requests: Requests }) {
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
	 * The provider's words without the request: `logged` is for Diagnostics and held to the strict
	 * comparison, `text` is for the job and held to it unless every request involved was saved. Either
	 * is missing when it may still repeat something. Whoever stores them asks for them and stores them
	 * in one `requests.inTurn`.
	 */
	return async function quote(
		job: Job,
		text: string | undefined,
		key: string,
	): Promise<{ text?: string; logged?: string }> {
		const sources = text ? await sourcesOf(job) : null;
		if (!text || !sources) return {};
		const { jobs, inputs } = sources;
		const safe = jobs.flatMap(({ options }) => options.flatMap(({ value }) => value));
		const compare = (strict: boolean) =>
			withoutRequest(text, { inputs }, { key, safe, strict }) ?? undefined;
		return {
			text: compare(jobs.some(({ requestKept }) => !requestKept)),
			// Diagnostics promise to hold no prompt, whatever the setting.
			logged: compare(true),
		};
	};
}
export type Quote = ReturnType<typeof createQuote>;
