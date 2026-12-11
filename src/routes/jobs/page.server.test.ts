import { expect, test } from "bun:test";
import { promptReadHeader } from "#lib/shared/prompts/jobs-read.ts";
import { load } from "./+page.server";

function jobsRequest() {
	return new Request("http://localhost/jobs", { headers: { [promptReadHeader]: "4" } });
}

test("Jobs keeps refreshing a set whose Retry missing positions finished during the history read", async () => {
	let read = false;
	const locals = {
		studio: {
			gallery: { list: async () => [] },
			jobs: {
				history: async () => {
					// The retry finishes, and its new saved count commits, just after this read.
					read = true;
					return { jobs: [{ id: "set" }], batches: [{ id: "batch", requests: [] }] };
				},
			},
			prompts: {
				previews: async (ids: string[]) => {
					expect(ids).toEqual(["set", "batch"]);
					return {
						state: "available",
						revision: 3,
						previews: { set: "preview" },
						studios: { set: "image" },
					};
				},
			},
			diagnostics: {
				ready: Promise.resolve(),
				jobsWithReports: async () => {
					throw new Error("Diagnostics unavailable");
				},
			},
			autoSave: {
				progress: () => null,
				missingRetries: () => new Set(read ? [] : ["set"]),
				retryingMissing: () => !read,
			},
		},
	};
	const data = await load({ locals, request: jobsRequest(), depends: () => {} } as never);
	if (!data) throw new Error("Missing Jobs data.");
	expect(data.promptRead).toBe(4);
	expect(data.reports).toEqual([]);
	expect(data.retrying).toEqual({ set: true });
	expect(data.prompts).toEqual({
		state: "available",
		revision: 3,
		previews: { set: "preview" },
		studios: { set: "image" },
	});
});

test("Jobs checks report eligibility for an interrupted batch and its failed attempts", async () => {
	const reportIds: string[][] = [];
	const promptIds: string[][] = [];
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
			prompts: {
				previews: async (ids: string[]) => {
					promptIds.push(ids);
					throw new Error("Prompt store unavailable");
				},
			},
			diagnostics: {
				ready: Promise.resolve(),
				jobsWithReports: async (ids: string[]) => {
					reportIds.push(ids);
					return ids.filter((id) => id === "batch");
				},
			},
		},
	};
	const data = await load({ locals, request: jobsRequest(), depends: () => {} } as never);
	if (!data) throw new Error("Missing Jobs data.");
	expect(reportIds).toEqual([["uncertain", "failed-attempt", "batch"]]);
	expect(promptIds).toEqual([["uncertain", "completed", "batch"]]);
	expect(data.reports).toEqual(["batch"]);
	expect(data.prompts).toEqual({ state: "unavailable", revision: null, previews: {}, studios: {} });
});
