import { expect, test } from "bun:test";
import { promptReadHeader } from "#lib/shared/prompts/jobs-read.ts";
import { load } from "./+page.server";

test("Jobs keeps refreshing a set whose Retry missing positions finished during the history read", async () => {
	let read = false;
	const locals = {
		studio: {
			gallery: { list: async () => [] },
			jobs: {
				history: async () => {
					// The retry finishes, and its new saved count commits, just after this read.
					read = true;
					return { jobs: [{ id: "set" }], batches: [{ id: "batch" }] };
				},
			},
			prompts: {
				previews: async (ids: string[]) => {
					expect(ids).toEqual(["set", "batch"]);
					return { state: "available", revision: 3, previews: { set: "preview" } };
				},
			},
			autoSave: {
				progress: () => null,
				missingRetries: () => new Set(read ? [] : ["set"]),
				retryingMissing: () => !read,
			},
		},
	};
	const request = new Request("http://localhost/jobs", { headers: { [promptReadHeader]: "4" } });
	const data = (await load({ locals, request, depends: () => {} } as never)) as Record<
		string,
		unknown
	>;
	expect(data.promptRead).toBe(4);
	expect(data.retrying).toEqual({ set: true });
	expect(data.prompts).toEqual({ state: "available", revision: 3, previews: { set: "preview" } });
});
