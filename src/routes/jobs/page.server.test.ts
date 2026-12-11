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

test("Jobs checks report eligibility for an interrupted batch and its failed attempts", async () => {
	const requested: string[][] = [];
	const locals = {
		studio: {
			gallery: { list: async () => [] },
			jobs: {
				history: async () => ({
					jobs: [
						{ id: "uncertain", state: "unknown" },
						{ id: "completed", state: "completed" },
					],
					batches: [
						{
							id: "batch",
							reason: "interrupted",
							requests: [
								{
									attempts: [
										{ id: "failed-attempt", state: "failed" },
										{ id: "running-attempt", state: "running" },
									],
								},
							],
						},
					],
				}),
			},
			autoSave: {
				progress: () => null,
				missingRetries: () => new Set(),
				retryingMissing: () => false,
			},
			diagnostics: {
				ready: Promise.resolve(),
				jobsWithReports: async (ids: string[]) => {
					requested.push(ids);
					return ids.filter((id) => id === "batch");
				},
			},
		},
	};
	const data = (await load({ locals, depends: () => {} } as never)) as Record<string, unknown>;
	expect(requested).toEqual([["uncertain", "failed-attempt", "batch"]]);
	expect(data.reports).toEqual(["batch"]);
});
