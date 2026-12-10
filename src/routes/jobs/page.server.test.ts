import { expect, test } from "bun:test";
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
					return { jobs: [{ id: "set" }], batches: [] };
				},
			},
			autoSave: {
				progress: () => null,
				missingRetries: () => new Set(read ? [] : ["set"]),
				retryingMissing: () => !read,
			},
		},
	};
	const data = (await load({ locals, depends: () => {} } as never)) as Record<string, unknown>;
	expect(data.retrying).toEqual({ set: true });
});
