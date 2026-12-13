import { expect, test } from "bun:test";
import { promptReadHeader } from "#lib/shared/prompts/jobs-read.ts";
import { load } from "./+page.server";

const job = (id: string, state = "completed") => ({
	id,
	state,
	modelDisplay: { name: "Seedream" },
	provider: "poyo",
	createdAt: 100,
	quote: { status: "unknown", reason: "missing-feed" },
});
const group = (first: string, state = "completed") => ({
	type: "job",
	id: first,
	anchor: job(first, state),
	started: 100,
	total: 1,
	href: `/jobs/${first}`,
	thumbnails: [],
	counts: { completed: 1 },
	checksResumeAt: null,
	cost: { credits: null },
});
const dispatch = (attempts: unknown[] = []) => ({
	...group("batch"),
	type: "dispatch",
	dispatch: {
		id: "batch",
		provider: "poyo",
		reason: "interrupted",
		requests: [{ attempts, slot: 1 }],
		counts: {},
		quote: { status: "unknown" },
	},
});

function jobsRequest() {
	return new Request("http://localhost/jobs", { headers: { [promptReadHeader]: "4" } });
}

test("Jobs keeps refreshing a set whose Retry missing positions finished during the history read", async () => {
	let read = false;
	const locals = {
		studio: {
			gallery: { list: async () => [] },
			jobs: {
				overview: async () => {
					// The retry finishes, and its new saved count commits, just after this read.
					read = true;
					return { items: [group("set"), dispatch()], total: 2, next: null };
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
				missingRetries: async () => new Set(read ? [] : ["set"]),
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
				overview: async () => ({
					items: [
						group("uncertain", "unknown"),
						group("completed"),
						dispatch([job("failed-attempt", "failed"), job("running-attempt", "running")]),
					],
					total: 3,
					next: null,
				}),
			},
			autoSave: {
				progress: () => null,
				missingRetries: async () => new Set(),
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

test("the overview pages filtered groups without reading every job or gallery entry", async () => {
	const jobs = {
		overview: async (query: unknown) => {
			expect(query).toEqual({ filter: "attention", after: { started: 90, id: "a" } });
			return {
				items: [
					{
						...group("first"),
						type: "draft",
						anchor: { ...job("first"), operation: "reference-image-edit" },
						id: "draft",
						total: 23,
						counts: { failed: 2, saved: 21 },
						href: "/jobs/batch/draft",
						cost: { credits: "11.1", basis: "part-estimate", subtotal: true, unknownUploads: 1 },
					},
				],
				total: 46,
				next: { started: 82, id: "b" },
			};
		},
	};
	const data = await open(jobs, {}, "?filter=attention&started=90&after=a");
	expect(data.title).toContain("46");
	expect(data.rows[0]).toMatchObject({ href: "/jobs/batch/draft" });
	expect(data.rows[0].description).toContain("Image references");
	expect(JSON.stringify(data.rows)).toContain("part estimate");
	expect(JSON.stringify(data.rows)).toContain("known subtotal");
	expect(data.links).toContainEqual({
		label: "Older jobs",
		href: "/jobs?filter=attention&started=82&after=b",
	});
});

function open(jobs: unknown, params: Record<string, string>, search = "") {
	const studio = {
		jobs,
		diagnostics: { ready: Promise.resolve(), jobsWithReports: async () => [] },
		prompts: {
			previews: async () => ({ previews: {}, studios: {}, revision: 1, state: "available" }),
		},
		autoSave: { progress: () => null, missingRetries: async () => new Set() },
	};
	return load({
		locals: { studio },
		params,
		request: jobsRequest(),
		url: new URL(`http://localhost/jobs${search}`),
		depends() {},
	} as never);
}

test("member navigation and independent copy and use cursors stay in the same batch", async () => {
	const jobs = {
		detail: async () => ({
			job: job("b"),
			draft: { batch: "draft", total: 50, position: 22, previous: "a", next: "c" },
		}),
		batch: async (id: string, cursor: unknown) => {
			expect(id).toBe("draft");
			expect(cursor).toEqual({ membersAfter: 20, copiesAfter: { file: 2, copy: 1 } });
			return {
				batch: id,
				total: 50,
				counts: { saved: 50 },
				checksResumeAt: null,
				cost: { credits: null },
				members: [{ position: 21, job: job("a") }],
				copies: [
					{
						file: 2,
						copy: 2,
						positions: [2, 4],
						assigned: 50,
						used: 49,
						outcome: "stored",
						attempts: 3,
						replacement: "expired",
						uncertain: 1,
						retriesUsed: 2,
					},
				],
				totalCopies: 2,
				nextMember: 40,
				nextCopy: null,
			};
		},
		copyUses: async (key: unknown, after: number) => {
			expect(key).toEqual({ batch: "draft", file: 2, copy: 2 });
			expect(after).toBe(20);
			return {
				assigned: 50,
				used: 49,
				members: [{ position: 21, job: "a", used: true }],
				next: 40,
			};
		},
	};
	const detail = await open(jobs, { jobId: "b" });
	expect(detail.links.map((link) => link.href)).toEqual([
		"/jobs",
		"/jobs/batch/draft",
		"/jobs/a",
		"/jobs/c",
	]);
	const batch = await open(
		jobs,
		{ batchId: "draft" },
		"?members=20&copies=2.1&uses=2.2&afterUse=20",
	);
	expect(JSON.stringify(batch.copies)).toContain("expired");
	expect(JSON.stringify(batch.copies)).toContain("afterUse=40");
	expect(batch.rows[0].href).toBe("/jobs/a");
});

test("diagnostics links to a Seedream attempt start the overview at its dispatch", async () => {
	const jobs = {
		detail: async () => null,
		dispatchAnchor: async (id: string) => {
			expect(id).toBe("attempt");
			return { started: 10, id: "batch" };
		},
		overview: async (query: unknown) => {
			expect(query).toEqual({ filter: "all", at: { started: 10, id: "batch" } });
			return { items: [dispatch([job("attempt")])], total: 45, next: null };
		},
	};
	const target = "?started=10&at=batch#job-attempt";
	await expect(open(jobs, { jobId: "attempt" })).rejects.toMatchObject({
		status: 307,
		location: `/jobs${target}`,
	});
	const data = await open(jobs, {}, target);
	expect(data.batches[0].requests[0].attempts[0].id).toBe("attempt");
	expect(data.links).toContainEqual({ label: "Newest jobs", href: "/jobs" });
});

test("missing jobs and batches and invalid cursors never fall back to all history", async () => {
	const jobs = { detail: async () => null, dispatchAnchor: async () => null };
	await expect(open(jobs, { jobId: "missing" })).rejects.toMatchObject({
		status: 404,
	});
	await expect(open({ batch: async () => null }, { batchId: "missing" })).rejects.toMatchObject({
		status: 404,
	});
	await expect(open({}, { batchId: "draft" }, "?copies=1.-1")).rejects.toMatchObject({
		status: 400,
	});
	await expect(open({}, {}, "?started=1e2&after=cursor")).rejects.toMatchObject({ status: 400 });
	await expect(open({}, {}, "?started=10&after=a&at=b")).rejects.toMatchObject({ status: 400 });
});
