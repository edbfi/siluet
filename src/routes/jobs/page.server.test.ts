import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { originalName } from "#lib/server/db/gallery-original.ts";
import { imageJobStore } from "#lib/server/db/image-job-store.ts";
import { providerStore } from "#lib/server/db/provider-store.ts";
import { openRuntimeInstallation } from "#lib/server/db/runtime-installation.ts";
import { createAutoSave } from "#lib/server/services/gallery/auto-save.ts";
import { createGallery } from "#lib/server/services/gallery/gallery.ts";
import {
	type DeliveryFixture,
	openDelivery,
	now as start,
} from "#lib/server/services/gallery/original-delivery.fixture.ts";
import { createHistoryReader } from "#lib/server/services/jobs/history-reader.ts";
import { createJobTracking } from "#lib/server/services/jobs/tracking.ts";
import { positionedContract } from "#lib/server/services/queue/positioned-contract.ts";
import { promptReadHeader } from "#lib/shared/prompts/jobs-read.ts";
import { createOwnerDirectory } from "../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../tests/fixtures/reference-image";
import { actions, load as loadHistory } from "./+page.server";
import { jobAnnouncement } from "./presentation";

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

async function load(event: Parameters<typeof loadHistory>[0]) {
	const data = await loadHistory({ ...event, isDataRequest: true });
	if (!("historyDelay" in data)) throw new Error("Expected projected Jobs data.");
	return data;
}

function jobsRequest() {
	return new Request("http://localhost/jobs", {
		headers: { [promptReadHeader]: "4", "x-siluet-jobs": "2" },
	});
}

test("a Jobs tab opened before the upgrade keeps its rows and poll inputs on invalidation", async () => {
	const first = group("first");
	const batch = dispatch([{ ...job("attempt", "unsent"), batchId: "batch" }]);
	const request = new Request("http://localhost/jobs", { headers: { [promptReadHeader]: "4" } });
	const data = await loadHistory({
		isDataRequest: true,
		request,
		depends() {},
		locals: { studio: historyStudio({ overview: () => ({ items: [first, batch], total: 2 }) }) },
	} as never);
	expect(data).toMatchObject({
		jobs: [first.anchor],
		batches: [batch.dispatch],
		rows: [{ job: first.anchor }, { batch: batch.dispatch }],
		polling: false,
		checksResumeAt: null,
		promptRead: 4,
		views: { attempt: { update: "Not submitted", inputs: "", retryRemoval: false } },
	});
});

test("Jobs follows a pair whose files change while its row stays completed", async () => {
	const refresh = async (fields: object) => {
		const items = [{ ...group("clip"), counts: { saving: 1 }, ...fields }];
		const studio = historyStudio({ overview: () => ({ items, total: 1, next: null }) });
		const event = { locals: { studio }, request: jobsRequest(), depends() {} };
		return (await load(event as never)).historyDelay;
	};
	expect(await refresh({ timedPairs: true })).toBe(2000);
	expect(await refresh({})).toBe(Infinity);
});

test("Jobs keeps refreshing a set whose Retry missing positions finished during the history read", async () => {
	let read = false;
	const locals = {
		studio: {
			gallery: { originals: async () => [] },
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
			gallery: { originals: async () => [] },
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

function historyStudio(
	jobs: unknown,
	originals: (ids: readonly string[]) => Promise<unknown[]> = async () => [],
) {
	return {
		jobs,
		gallery: { originals, get: async () => ({ available: true }) },
		diagnostics: { ready: Promise.resolve(), jobsWithReports: async () => [] },
		prompts: {
			previews: async () => ({ previews: {}, studios: {}, revision: 1, state: "available" }),
		},
		autoSave: { progress: () => null, missingRetries: async () => new Set() },
	};
}

function open(
	jobs: unknown,
	params: Record<string, string>,
	search = "",
	originals?: (ids: readonly string[]) => Promise<unknown[]>,
) {
	return load({
		locals: { studio: historyStudio(jobs, originals) },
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
	expect(data.rows[0].batch?.requests[0].attempts[0]).toBe("attempt");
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

const capture = (
	position: number,
	classification = "unsupported",
	reason: string | null = "codec",
) => ({
	jobId: "original",
	kind: "image",
	position,
	revision: String(position).padStart(32, "0"),
	size: 345,
	classification,
	reason,
	available: true,
	path: "private/path",
	digest: "secret",
	url: "https://delivery.invalid",
});

test("incomplete layers keep separate Jobs files without publishing a composition or exposing private metadata", async () => {
	const detail = async () => ({
		job: {
			...job("original"),
			operation: "image-layer-decomposition",
			library: "unsupported",
			message: "Nothing from this result was saved.",
		},
	});
	const data = await open({ detail }, { jobId: "original" }, "", async (ids) => {
		expect(ids).toEqual(["original"]);
		return [
			capture(1, "verified", null),
			capture(3, "unsupported", "dimensions"),
			{ ...capture(4), available: false },
		];
	});
	const view = data.views.original;
	expect(view.library).toContain("2 originals saved");
	expect(view.notes.join(" ")).toContain("composition");
	expect(view.notes.join(" ")).not.toContain("Nothing");
	expect(view.originals).toEqual([
		{
			position: 1,
			status: "Original saved · Verified",
			available: true,
			revision: capture(1).revision,
			size: 345,
			kind: "image",
		},
		{
			position: 3,
			status: "Original saved · Preview unavailable · Unsupported dimensions",
			available: true,
			revision: capture(3).revision,
			size: 345,
			kind: "image",
		},
		{
			position: 4,
			status: "File unavailable",
			available: false,
			revision: capture(4).revision,
			size: 345,
			kind: "image",
		},
	]);
	expect(JSON.stringify(data)).not.toMatch(/private\/path|secret|delivery.invalid|\/gallery\//);
});
test.each(["expired", "needs-key"])(
	"originals survive %s status and are independent of Gallery",
	async (library) => {
		const detail = async () => ({ job: { ...job("original"), library, video: true } });
		const data = await open({ detail }, { jobId: "original" }, "", async () => [
			{ ...capture(1), kind: "video" },
		]);
		expect(data.views.original.library).toBe(
			"Original saved · Preview unavailable · Unsupported codec",
		);
		expect(data.views.original.originals?.[0]).toMatchObject({
			kind: "video",
			revision: capture(1).revision,
		});
		expect(data.views.original.update.text).not.toContain("Not saved");
	},
);
test("Jobs polls pending captures and names damaged files and space recovery without claiming verification", async () => {
	const detail = async () => ({
		job: { ...job("original"), library: "failed", retryable: true, diskFull: true },
	});
	const data = await open({ detail }, { jobId: "original" }, "", async () => [
		capture(1, "damaged", "decode"),
		capture(2, "pending", null),
	]);
	expect(data.historyDelay).toBe(2000);
	const view = data.views.original;
	expect(view.originals?.map((file) => file.status)).toEqual([
		"Original saved · Damaged · Decoding failed",
		"Original saved · Verification pending",
	]);
	expect(view.notes.join(" ")).toContain("Free space and retry");
	expect(view.notes.join(" ")).toContain("verified replacement");
});
test("one page query supplies overview summaries and exportable inline dispatch attempts", async () => {
	const jobs = {
		overview: async () => ({
			items: [
				group("first"),
				group("waiting", "waiting"),
				dispatch([{ ...job("attempt"), batchId: "batch" }]),
			],
			total: 3,
			next: null,
		}),
	};
	let queries = 0;
	const data = await open(jobs, {}, "", async (ids) => {
		queries++;
		expect(ids).toEqual(["first", "attempt"]);
		return ids.map((jobId) => ({ ...capture(1), jobId }));
	});
	expect(queries).toBe(1);
	expect(data.views.first.library).toContain("Original saved");
	expect(data.views.first.originals).toBeUndefined();
	expect(data.views.attempt.originals).toHaveLength(1);
	expect(data.fileCopy?.warning).toContain("Export only files you trust.");
});
test("Jobs can retry a failed unlink after reloading", async () => {
	const directory = await createOwnerDirectory();
	const db = await openRuntimeInstallation(directory);
	const gallery = createGallery(db);
	const revision = capture(1).revision;
	const path = join(directory, originalName(revision));
	const submit = (id: string, confirm: string) =>
		actions.remove({
			locals: { studio: { gallery } },
			request: new Request("http://localhost/jobs?/remove", {
				method: "POST",
				body: new URLSearchParams({ id, confirm }),
			}),
		} as never);
	const reload = () =>
		load({
			locals: {
				studio: {
					gallery,
					jobs: {
						detail: async () => ({
							job: { ...job("original"), library: "removed", retryable: true },
						}),
					},
					prompts: { previews: async () => ({}) },
					autoSave: { progress: () => null, missingRetries: async () => new Set() },
				},
			},
			params: { jobId: "original" },
			request: jobsRequest(),
			depends() {},
		} as never);
	try {
		await fs.writeFile(path, "x");
		await db.use(async (tx) => {
			for (const id of ["original", "other"])
				await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,save_due)
					VALUES(${id},${id},'poyo',1,'{}','completed','seedream-5.5',0,0)`);
			await tx.run(sql`INSERT INTO gallery_original(job_id,position,revision,writing_attempt,kind,size,file_identity,digest,classification,available,candidate)
				VALUES('original',1,${revision},${crypto.randomUUID()},'image',1,'0/0/0',${"a".repeat(64)},'pending',1,0)`);
		});
		expect(await submit("original", "")).toMatchObject({ status: 400 });
		expect(await submit("original", "retry")).toMatchObject({ status: 409 });
		expect(await submit("gone", "remove")).toMatchObject({ status: 409 });
		expect(await submit("other", "remove")).toMatchObject({ status: 409 });
		{
			using _fail = spyOn(fs, "rm").mockRejectedValueOnce(new Error("busy"));
			expect(await submit("original", "remove")).toMatchObject({ status: 503 });
		}
		expect(await gallery.originals(["original"])).toEqual([]);
		expect(await fs.readFile(path, "utf8")).toBe("x");
		const pending = await reload();
		expect(pending.views.original.actions).toEqual([{ action: "remove", label: "Retry removal" }]);
		expect(pending.views.original.library).toBe("File removal incomplete");
		expect(pending.views.original.originals).toBeUndefined();
		expect(await submit("other", "retry")).toMatchObject({ status: 409 });
		expect(
			await db.use((tx) => tx.get(sql`SELECT save_due,save_hold FROM image_job WHERE id='other'`)),
		).toEqual({ save_due: 0, save_hold: null });
		expect(await submit("original", "retry")).toMatchObject({ id: "original" });
		expect((await reload()).views.original.actions).toEqual([
			{ action: "download", label: "Download again", held: false },
		]);
		await expect(fs.stat(path)).rejects.toMatchObject({ code: "ENOENT" });
		expect(await submit("original", "remove")).toMatchObject({ status: 409 });
	} finally {
		await db.close();
		await fs.rm(directory, { recursive: true, force: true });
	}
});

test("an expired single-file layer capture never reports a verified composition", async () => {
	const detail = async () => ({
		job: {
			...job("original"),
			operation: "image-layer-decomposition",
			library: "unsupported",
			expiresAt: 1,
			message: "Nothing from this result was saved.",
		},
	});
	const data = await open({ detail }, { jobId: "original" }, "", async () => [
		capture(3, "verified", null),
	]);
	expect(data.views.original.library).toBe("1 original saved");
	expect(data.views.original.notes.join(" ")).toContain("expired");
	expect(data.views.original.originals?.[0].status).toBe("Original saved · Verified");
});

test("a grouped overview polls saved originals until their preview checks finish", async () => {
	for (const verifying of [true, false]) {
		const overview = async () => ({
			items: [{ ...group("draft"), type: "draft", total: 2, counts: { saved: 2 }, verifying }],
			total: 1,
			next: null,
		});
		const data = await open({ overview }, {});
		expect(data.historyDelay).toBe(verifying ? 2000 : Infinity);
	}
});

test("Jobs tells the creator to free space before retrying only the missing set positions", async () => {
	const detail = async () => ({
		job: {
			...job("original"),
			library: "saved",
			set: { saved: 1, requested: 2, members: [] },
			missingRetryable: true,
			diskFull: true,
		},
	});
	const data = await open({ detail }, { jobId: "original" }, "", async () => [
		capture(1, "verified", null),
	]);
	expect(data.views.original.library).toBe("Saved 1 of 2");
	expect(data.views.original.notes).toContain("Original saved · Verified");
	expect(data.views.original.notes.join(" ")).toContain("Free space and retry");
});

test("a missing Gallery link retries the displayed revision without a disk warning", async () => {
	const file = capture(1, "verified", null);
	const detail = async () => ({
		job: {
			...job("original"),
			library: "unavailable",
			retryPreview: true,
			previewRevision: file.revision,
		},
	});
	const data = await open({ detail }, { jobId: "original" }, "", async () => [file]);
	const notes = data.views.original.notes.join(" ");
	expect(notes).toContain("No download is needed");
	expect(notes).not.toContain("Free space");
	const submit = (revision: string) =>
		actions.preview({
			locals: {
				studio: {
					autoSave: {
						retryPreview: async (id: string, value: string) =>
							id === "original" && value === file.revision,
					},
				},
			},
			request: new Request("http://localhost/jobs?/preview", {
				method: "POST",
				body: new URLSearchParams({ id: "original", revision }),
			}),
		} as never);
	expect(await submit(file.revision)).toMatchObject({ id: "original" });
	expect(await submit("stale")).toMatchObject({ status: 400 });
	expect(await submit("0".repeat(32))).toMatchObject({ status: 409 });
});

test("a local preview retry never requests another download", async () => {
	const detail = async () => ({
		job: { ...job("original"), library: "failed", diskFull: true, retryPreview: true },
	});
	const data = await open({ detail }, { jobId: "original" }, "", async () => [
		capture(1, "verified", null),
	]);
	const notes = data.views.original.notes.join(" ");
	expect(notes).toContain("Free space and retry the preview");
	expect(notes).not.toContain("provider");
	let available = true;
	const submit = () =>
		actions.preview({
			locals: {
				studio: {
					autoSave: { retryPreview: async (id: string) => id === "original" && available },
				},
			},
			request: new Request("http://localhost/jobs?/preview", {
				method: "POST",
				body: new URLSearchParams({ id: "original" }),
			}),
		} as never);
	expect(await submit()).toMatchObject({ id: "original" });
	available = false;
	expect(await submit()).toMatchObject({ status: 409 });
});

test("Jobs separates Gallery counts from captured originals, including when none have a preview", async () => {
	const pending = await open(
		{ overview: async () => ({ items: [group("original")], total: 1, next: null }) },
		{},
		"",
		async () => [capture(1, "verified", null), capture(3, "pending", null)],
	);
	expect(pending.views.original.positions).toEqual({
		1: "Original saved · Verified",
		3: "Original saved · Verification pending",
	});
	expect(pending.views.original.originals).toBeUndefined();
	const detail = async () => ({
		job: {
			...job("original"),
			library: "unsupported",
			unsupportedImageResult: true,
			message: "Gallery saved nothing from this result.",
			set: {
				requested: 3,
				delivered: 2,
				saved: 0,
				members: [
					{ position: 1, state: "refused", reason: "mime" },
					{ position: 2, state: "undelivered", reason: "undelivered" },
					{ position: 3, state: "refused", reason: "decode" },
				],
			},
		},
	});
	const data = await open({ detail }, { jobId: "original" }, "", async () => [
		capture(1, "unsupported", "format"),
		capture(3, "damaged", "decode"),
	]);
	const view = data.views.original;
	expect(view.library).toBe("2 originals saved");
	expect(view.notes.join(" ")).not.toContain("Gallery saved nothing");
	expect(view.setCounts).toBe("Requested 3 · delivered 2 · in Gallery 0");
	expect(view.positions).toMatchObject({
		2: "undelivered · The provider did not deliver this image.",
	});
	expect(view.update.captured).toEqual({
		1: "Original saved · Preview unavailable · Unsupported file format",
		3: "Original saved · Damaged · Decoding failed",
	});
});

test("Jobs announces verification once whether it polls before or after Gallery publication", async () => {
	const completed = { ...job("original"), batchId: null, slot: null, attempt: null };
	const saved = {
		requested: 2,
		delivered: 2,
		saved: 2,
		members: [
			{ position: 1, state: "saved" },
			{ position: 2, state: "saved" },
		],
	};
	async function poll(stage: "first" | "pending" | "verified" | "published" | "legacy") {
		const published = stage === "published";
		const legacy = stage === "legacy";
		const set = legacy
			? {
					...saved,
					saved: 1,
					members: [saved.members[0], { position: 2, state: "unavailable", reason: "transfer" }],
				}
			: published
				? saved
				: undefined;
		const data = await open(
			{ detail: async () => ({ job: { ...completed, library: set ? "saved" : "saving", set } }) },
			{ jobId: "original" },
			"",
			async () => {
				if (published) throw new Error("Published sets need no originals lookup.");
				if (stage === "first") return [capture(1, "pending", null)];
				return legacy ? [] : [capture(1, "verified", null), capture(2, stage, null)];
			},
		);
		expect(data.views.original.label).toBe("Seedream job original");
		return data.views.original.update;
	}
	const pending = await poll("pending");
	const verified = await poll("verified");
	const published = await poll("published");
	const message = "Seedream job original. Image 2: Original saved · Verified.";
	const label = "Seedream job original";
	expect(jobAnnouncement(label, published, await poll("first"))).toBe(
		"Seedream job original. Image 1: Original saved · Verified.",
	);
	expect(jobAnnouncement(label, published, pending)).toBe(message);
	expect(jobAnnouncement(label, verified, pending)).toBe(message);
	expect(jobAnnouncement(label, published, verified)).toBeUndefined();
	expect(jobAnnouncement(label, published, published)).toBeUndefined();
	expect(jobAnnouncement(label, published, await poll("legacy"))).toBeUndefined();
});

test("Jobs sends the dispatch lines instead of the raw price and balance readings", async () => {
	const batch = dispatch();
	const read = async (facts: object) => {
		const item = {
			...batch,
			dispatch: {
				...batch.dispatch,
				retryLimit: 2,
				requests: [{ slot: 1, attempts: [], used: 1, outcome: "failed" }],
				counts: {
					successful: 0,
					failed: 1,
					rejected: 0,
					uncertain: 0,
					unsent: 0,
					pending: 0,
					paused: 0,
				},
				...facts,
			},
		};
		const data = await open({ overview: () => ({ items: [item], total: 1 }) }, {});
		return data.rows[0].batch;
	};
	const stopped = await read({
		quote: { status: "known", batch: "9" },
		wallet: {
			status: "observed",
			before: "10",
			after: "9",
			delta: "-1",
			beforeAt: 0,
			afterAt: 1000,
		},
	});
	expect(stopped?.lines).toEqual([
		"1 requests · 2 extra attempts per request",
		"Dispatch was interrupted.",
		"Accepted initial estimate · 9 credits",
		"0 successful · 1 failed · 0 rejected · 0 uncertain · 0 unsent · 0 pending · 0 paused",
		"Account balance movement · -1 credits (10 at Thu, 01 Jan 1970 00:00:00 GMT, 9 at Thu, 01 Jan 1970 00:00:01 GMT). Top-ups, reservations and other account activity can affect this balance.",
	]);
	expect(stopped?.requests[0]).toMatchObject({
		title: "Request 1 · Failed",
		canRunAgain: true,
		usage: "1 of 3 attempts used · remaining attempts skipped",
	});
	expect(stopped).not.toHaveProperty("wallet");
	expect(stopped).not.toHaveProperty("quote");
	const active = await read({
		reason: null,
		deadline: 0,
		provider: "toapis",
		settlement: { complete: false, credits: "7", usd: "0.07" },
	});
	expect(active?.lines).toEqual([
		"1 requests · 2 extra attempts per request",
		"Dispatch authorized until Thu, 01 Jan 1970 00:00:00 GMT",
		"Accepted initial estimate · Unknown",
		"Total unknown · known subtotal · 7 credits · $0.07 USD",
	]);
	expect(active?.requests[0].usage).toBe("1 of 3 attempts used");
});

test("Jobs explains unverified Poyo video inputs once and keeps status and local preview repair", async () => {
	await using f = await openDelivery();
	await f.db.use((db) =>
		db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,created_at,model,operation,
			task_id,video_terms,save_hold,pause_reason,save_outcome) VALUES
			('frames','damaged','poyo',1,'{}','completed',${start},'h3-max','first-frame-to-video',
			'task-1','[]','failed','result-unavailable',NULL),
			('references','damaged','poyo',1,'{}','completed',${start},'muse-video-2','reference-to-video',
			'task-2','[]','failed','unsupported-video-result','{"reason":"disk","preview":true}')`),
	);
	const jobs = createHistoryReader(f.db, providerStore(f.db).jobReadability, () => start);
	const views = (await open(jobs, {})).views;
	expect(views.frames.actions.map(({ action }) => action)).toEqual(["refresh"]);
	expect(views.references.actions.map(({ action }) => action)).toEqual(["preview", "refresh"]);
	expect(views.references.notes.join(" ")).toContain("Poyo.ai history with task ID task-2");
	const detail = (await open(jobs, { jobId: "frames" })).views.frames;
	expect(detail.notes).toEqual([
		"Siluet cannot verify the submitted addresses, so provider links and downloads are unavailable. Check Poyo.ai history with task ID task-1.",
	]);
});

test("a missing provider link offers a read without restarting Save and points to provider history", async () => {
	const data = await open(
		{
			detail: () => ({
				job: {
					...job("a"),
					taskId: "task-10",
					canRefresh: true,
					library: "failed",
					retryable: true,
				},
			}),
			resultMetadata: async () => new Map(),
		},
		{ jobId: "a" },
	);
	const view = data.views.a;
	expect(view.resultLinks).toMatchObject([{ state: "unavailable", label: "Image" }]);
	expect(view.notes.join(" ")).toContain("Poyo.ai history with task ID task-10");
	expect(view.actions.map((a) => a.action)).toEqual(["download", "refresh"]);
	const overview = await open(
		{
			overview: () => ({
				items: [
					{
						...group("a"),
						anchor: {
							...job("a"),
							taskId: "task-10",
							canRefresh: true,
							library: "paused",
							retryable: true,
						},
					},
				],
				total: 1,
			}),
		},
		{},
	);
	expect(overview.views.a.resultLinks).toBeUndefined();
	expect(overview.fileCopy).toBeUndefined();
	expect(overview.views.a.actions.map((a) => a.action)).toEqual(["download", "refresh"]);
	const calls: unknown[] = [];
	await actions.refresh({
		locals: { studio: { jobs: { refresh: (...args: unknown[]) => calls.push(args) } } },
		request: new Request("http://localhost/jobs?/refresh", {
			method: "POST",
			body: new URLSearchParams({ id: "a" }),
		}),
	} as never);
	expect(calls).toEqual([["a", "status"]]);
});

const day = 86_400_000;

function completedImage(link: string) {
	return Response.json({
		code: 200,
		data: {
			task_id: "task",
			status: "finished",
			files: [
				{ file_type: "image", file_url: `https://cdn.example.net/${link}`, layer: { z_index: 0 } },
			],
		},
	});
}

async function submittedImage(f: DeliveryFixture, layers = false) {
	const contract = layers ? positionedContract(2, "image/png", false) : null;
	await f.db.use((db) =>
		db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,created_at,model,operation,contract,task_id,submission_recorded_at)
			VALUES('original','binding','poyo',1,'{}','waiting',${start},
			${contract?.operationKey.model ?? "seedream-5.5"},${contract?.operationKey.operation ?? "text-to-image"},
			${contract && JSON.stringify(contract)},'task',${start})`),
	);
}

function jobAction(
	action: "refresh" | "download",
	jobs: ReturnType<typeof createJobTracking>,
	autoSave?: DeliveryFixture["worker"],
) {
	return actions[action]({
		locals: { studio: { jobs, autoSave } },
		request: new Request(`http://localhost/jobs?/${action}`, {
			method: "POST",
			body: new URLSearchParams({ id: "original" }),
		}),
	} as never);
}

test.each([
	["authorization", () => new Response(null, { status: 401 })],
	["missing-task", () => new Response(null, { status: 404 })],
	[
		"unknown-status",
		() => Response.json({ code: 200, data: { task_id: "task", status: "unrecognized" } }),
	],
] as const)(
	"only Retry download resumes Save after link expiry (pause reason %s)",
	async (reason, pause) => {
		await using f = await openDelivery();
		await submittedImage(f);
		let now = start + 5000;
		using _clock = spyOn(Date, "now").mockImplementation(() => now);
		const credentials = providerStore(f.db);
		const reads: string[] = [];
		const downloads: string[] = [];
		const jobs = createJobTracking(f.db, credentials, {
			fetch: async (url, init) => {
				reads.push(`${init.method} ${new URL(url).pathname}`);
				return reads.length === 2 ? pause() : completedImage(`read-${reads.length}`);
			},
			onDelivery: (id, delivery) => f.worker?.deliver(id, delivery),
		});
		try {
			await jobs.refresh("original");
			// Start the worker without the initial handoff, as on restart after one failed transfer.
			await f.db.use((db) => db.run(sql`UPDATE image_job SET save_tries=1 WHERE id='original'`));
			now += 10_000;
			const worker = createAutoSave(f.db, {
				readability: credentials.jobReadability,
				readForSave: jobs.readForSave,
				transferImage: async (link) => {
					downloads.push(link);
					return referencePng;
				},
			});
			f.worker = worker;
			worker.start();
			await worker.idle();
			const get = () => imageJobStore(f.db).get("original");
			const paused = await get();
			if (!paused) throw new Error("Missing paused job");
			expect(paused).toMatchObject({
				pause_reason: reason,
				save_tries: 1,
				save_attempt: null,
				save_due: start + 5000,
			});
			const page = async () => (await open(jobs, { jobId: "original" })).views.original;
			const visible = await page();
			expect(visible.resultLinks?.[0]).toMatchObject({
				state: "available",
				deadline: start + 5000 + day,
			});
			now = start + 5000 + day;
			const expired = await page();
			expect(expired.resultLinks?.[0].state).toBe("expired");
			expect(expired.actions.map(({ label }) => label)).toEqual([
				"Retry download",
				"Refresh status",
			]);
			await jobAction("refresh", jobs);
			await worker.idle();
			expect(await get()).toEqual({ ...paused, next_read_at: expect.any(Number) });
			expect(downloads).toEqual([]);
			expect(await jobAction("download", jobs, worker)).toMatchObject({ status: 409 });
			expect(reads).toHaveLength(3);
			expect((await page()).actions.map(({ held }) => held)).toEqual([true, true]);
			now += 10_000;
			const renewed = await page();
			expect(renewed.resultLinks?.[0].state).toBe("available");
			expect(renewed.actions).toEqual([
				{ action: "download", label: "Retry download", held: false },
				{ action: "refresh", label: "Refresh status", held: false },
			]);
			expect(renewed.library).toBe("Download paused");
			expect(renewed.notes.join(" ")).toContain("Retry download checks the task again");
			expect(renewed.notes.join(" ")).not.toContain("Refresh status to check again");
			expect(await jobAction("download", jobs, worker)).toMatchObject({
				message: "Download requested.",
			});
			await worker.idle();
			expect(reads).toEqual(Array(4).fill("GET /api/generate/status/task"));
			expect(downloads).toEqual(["https://cdn.example.net/read-4"]);
			expect((await jobs.detail("original"))?.job.library).toBe("saved");
		} finally {
			await jobs.close();
		}
	},
);

test("a renewed layer link stays available after the Gallery download deadline", async () => {
	await using f = await openDelivery();
	await submittedImage(f, true);
	let now = start + 5000;
	using _clock = spyOn(Date, "now").mockImplementation(() => now);
	let reads = 0;
	const jobs = createJobTracking(f.db, providerStore(f.db), {
		fetch: async () => completedImage(`layers-${++reads}`),
	});
	try {
		await jobs.refresh("original");
		now += day;
		await jobAction("refresh", jobs);
		const view = (await open(jobs, { jobId: "original" })).views.original;
		expect(view.resultLinks?.[0]).toMatchObject({ state: "available", deadline: now + day });
		expect(view.actions.map((a) => a.action)).toEqual(["refresh"]);
		expect(view.library).toBe("Not saved · the Gallery download window has expired");
		expect(view.update.text).toBe(view.library);
		expect(view.notes).toContain("New layer links cannot restart the Gallery download.");
		const partial = await open(jobs, { jobId: "original" }, "", async () => [
			capture(1, "verified", null),
		]);
		const notes = partial.views.original.notes.join(" ");
		expect(notes).toContain("You can still export available originals.");
		expect(notes).not.toMatch(/link (has expired|expiry)/i);
		expect(reads).toBe(2);
	} finally {
		await jobs.close();
	}
});

test("Jobs keeps an attempt's base and layer numbers and refreshes local metadata at expiry", async () => {
	const deadline = Date.now() + 60_000;
	const data = await open(
		{
			overview: () => ({
				items: [
					dispatch([
						{
							...job("attempt"),
							taskId: "t",
							batchId: "batch",
							operation: "image-layer-decomposition",
						},
					]),
				],
				total: 1,
			}),
			resultMetadata: async (ids: string[]) => {
				expect(ids).toEqual(["attempt"]);
				return new Map([
					[
						"attempt",
						["available", "invalid", "failed", "available"].map((state, i) => ({
							state,
							role: "primary",
							position: i + 1,
							deadline,
							kind: "retention",
						})),
					],
				]);
			},
		},
		{},
	);
	expect(data.views.attempt.resultLinks?.map((m) => m.label)).toEqual([
		"Base image",
		"Layer 1",
		"Layer 2",
		"Layer 3",
	]);
	expect(data.historyDelay).toBe(deadline - data.now + 50);
});

test("Jobs keeps status and recovery actions ordered and holds only the affected buttons", async () => {
	const read = async (facts: object) => {
		const data = await open({ detail: () => ({ job: { ...job("a"), ...facts } }) }, { jobId: "a" });
		return data.views.a;
	};
	const cooldown = { canRefresh: true, nextReadAt: Date.now() + 60_000 };
	const paused = await read({ ...cooldown, library: "paused", retryable: true });
	expect(paused.actions).toEqual([
		{ action: "download", label: "Retry download", held: true },
		{ action: "refresh", label: "Refresh status", held: true },
	]);
	const preview = await read({
		...cooldown,
		retryable: true,
		retryPreview: true,
		previewRevision: "rev",
	});
	expect(preview.actions[0]).toEqual({
		action: "preview",
		label: "Retry preview",
		revision: "rev",
	});
	const unknown = await read({ ...cooldown, state: "unknown", canLookup: true });
	expect(unknown.actions.map(({ action }) => action)).toEqual(["refresh", "lookup"]);
	expect(unknown.actions[1].held).toBe(true);
	expect(unknown.review).toBe("/image");
	const saved = await read({ library: "saved", missingRetryable: true, retryable: true });
	expect(saved.actions).toEqual([{ action: "missing", label: "Retry missing positions" }]);
});

test("Jobs projects each attempt once and schedules the earliest local history refresh", async () => {
	const now = Date.now();
	using _clock = spyOn(Date, "now").mockReturnValue(now);
	const attempt = {
		...job("a", "running"),
		activityEnding: null,
		nextReadAt: now + 300,
		tracking: "automatic",
	};
	const overview = () => ({ items: [group("first"), dispatch([attempt])], total: 2 });
	const data = await open({ overview }, {});
	expect(data.historyDelay).toBe(350);
	expect(data.activityStates.get("batch")).toBe("stopped");
	expect(data.activityStates.get("a")).toBeNull();
	expect(Object.keys(data.views)).toEqual(["first", "a"]);
	expect(data.announcementIds).toEqual([]);
	expect(data).not.toHaveProperty("jobs");
	expect(data).not.toHaveProperty("batches");
	expect(data.rows[1].batch?.requests[0].attempts).toEqual(["a"]);
	expect(JSON.stringify(data)).not.toContain('"quote":');
	const detail = () => ({
		job: {
			...attempt,
			tracking: "resting",
			nextReadAt: now,
			checksResumeAt: now + 7000,
			submitAfter: now + 4500,
		},
	});
	expect((await open({ detail }, { jobId: "a" })).historyDelay).toBe(4550);
	for (const [expiresAt, delay] of [
		[now + 6000, 6050],
		[now - 1, 50],
	]) {
		const trial = () => ({
			job: { ...job("a"), extensionClosed: true, library: "paused", expiresAt },
		});
		expect((await open({ detail: trial }, { jobId: "a" })).historyDelay).toBe(delay);
		const collapsed = () => ({
			items: [{ ...group("a"), total: 2, counts: { paused: 2 }, pausedSaveExpiresAt: expiresAt }],
			total: 1,
		});
		expect((await open({ overview: collapsed }, {})).historyDelay).toBe(delay);
	}
});

test("Jobs omits the prompt disclosure for image translation", async () => {
	const detail = () => ({ job: { ...job("a"), operation: "image-translation" } });
	const data = await open({ detail }, { jobId: "a" });
	expect(data.rows[0].showPrompt).toBe(false);
});

async function resultPreview(
	fields: Record<string, unknown>,
	tile: Record<string, unknown> | null,
	states = ["available"],
	originals: ReturnType<typeof capture>[] = [],
) {
	const id = "original";
	const studio = historyStudio(
		{
			detail: () => ({ job: { ...job(id), taskId: "provider-task", library: "saved", ...fields } }),
			resultMetadata: async () =>
				new Map([
					[
						id,
						states.map((state, index) => ({
							position: index + 1,
							role: "primary",
							state,
							kind: "retention",
							deadline: Date.now() + 60_000,
						})),
					],
				]),
		},
		async () => originals,
	);
	const data = await load({
		locals: {
			studio: {
				...studio,
				gallery: {
					...studio.gallery,
					pendingRemovals: async () => [],
					get: async (jobId: string, view: string) => {
						expect([jobId, view]).toEqual([id, "tile"]);
						if (!tile) throw new Error("Unpublished results have no Gallery tile");
						return { jobId, mime: "image/png", savedAt: 75, available: true, ...tile };
					},
				},
			},
		},
		params: { jobId: id },
		request: jobsRequest(),
		depends() {},
	} as never);
	return {
		covers: data.rows[0].thumbnails,
		links: data.views.original.resultLinks,
		posters: data.posters,
	};
}

test("Job detail uses one Gallery cover without assigning it to the first result of a partial set", async () => {
	const members = [
		{ position: 1, state: "failed", reason: "provider" },
		{ position: 2, state: "saved" },
	];
	const { covers, links } = await resultPreview(
		{ set: { requested: 2, delivered: 1, saved: 1, members } },
		{ members, digest: "private" },
		["failed", "available"],
	);
	expect(covers).toEqual([
		{ jobId: "original", mime: "image/png", revision: 75, caption: "Gallery cover" },
	]);
	expect(links?.map((file) => [file.label, file.local])).toEqual([
		["Image 1", "Preview unavailable"],
		["Image 2", "Saved"],
	]);
});

test("incomplete layers show local status by exact position without a composition cover", async () => {
	const { covers, links } = await resultPreview(
		{ operation: "image-layer-decomposition", library: "unsupported" },
		null,
		["available", "failed", "available"],
		[capture(1, "verified", null), { ...capture(3), available: false }],
	);
	expect(covers).toBeUndefined();
	expect(links?.map((file) => [file.label, file.local])).toEqual([
		["Base image", "Original saved · Verified"],
		["Layer 1", "Preview unavailable"],
		["Layer 2", "File missing"],
	]);
	const full = await resultPreview({ operation: "image-layer-decomposition" }, { layerCount: 1 }, [
		"available",
		"available",
		"failed",
	]);
	expect(full.covers).toHaveLength(1);
	expect(full.links?.map((file) => file.local)).toEqual(["Saved", "Saved", "Preview unavailable"]);
});

test("verified video keeps its play tile with or without a private poster", async () => {
	for (const poster of [false, true]) {
		const { covers, posters } = await resultPreview({ video: true }, { mime: "video/mp4", poster });
		expect(covers).toEqual([
			{
				jobId: "original",
				mime: "video/mp4",
				revision: 75,
				caption: poster ? "Video preview" : "Preview unavailable",
			},
		]);
		expect(posters).toEqual(poster ? ["original"] : []);
	}
});

test("no local preview is published for a missing, removed or refused file", async () => {
	for (const [library, local] of [
		["removed", "Removed"],
		["unavailable", "File missing"],
		["unsupported", "Preview unavailable"],
	]) {
		const { covers, links } = await resultPreview({ library }, null);
		expect(covers).toBeUndefined();
		expect(links?.[0]).toMatchObject({ state: "available", local });
	}
});

test("the last frame and its alternate keep their own label when the primary is missing", async () => {
	const data = await open(
		{
			detail: () => ({
				job: {
					...job("clip"),
					provider: "toapis",
					model: "happywan",
					operation: "text-to-video",
					video: true,
					taskId: "one",
				},
			}),
			resultMetadata: async () =>
				new Map([
					[
						"clip",
						[
							{ position: 2, role: "alternate", state: "available" },
							{ position: 2, role: "primary", state: "missing" },
							{ position: 1, role: "primary", state: "available" },
						].map((slot) => ({ ...slot, kind: "retention", deadline: Date.now() + 60_000 })),
					],
				]),
		},
		{ jobId: "clip" },
	);
	const view = data.views.clip;
	expect(view.resultLinks).toMatchObject([
		{ label: "Video", role: "primary" },
		{ label: "Last frame", role: "primary", state: "missing" },
		{ label: "Last frame", role: "alternate", state: "available" },
	]);
	expect(view.notes.join(" ")).toContain(
		"Use an alternate link only if the primary link is missing or does not work.",
	);
});

test("Jobs keeps both pair outcomes but offers only the exact available original", async () => {
	const id = "clip";
	const jobs = {
		detail: () => ({
			job: {
				...job(id),
				provider: "toapis",
				model: "happywan",
				operation: "text-to-video",
				video: true,
				taskId: "one",
				library: "expired",
			},
		}),
		resultMetadata: async () => new Map(),
	};
	const studio = historyStudio(jobs);
	const request = jobsRequest();
	const revision = "a".repeat(32);
	let hasFrame = false;
	const pairDetail = async (selected: string, signal: AbortSignal) => {
		expect(selected).toBe(id);
		expect(signal).toBe(request.signal);
		return {
			jobs: [
				{
					position: 1,
					status: "damaged",
					replacement: "active",
					revision,
					size: 123,
					reason: "container",
				},
				hasFrame
					? { position: 2, status: "verified", revision, size: 45 }
					: { position: 2, status: "missing" },
			],
			gallery: hasFrame ? { comparison: "video-unavailable" } : null,
		};
	};
	const refresh = () =>
		load({
			locals: { studio: { ...studio, gallery: { ...studio.gallery, pairDetail } } },
			params: { jobId: id },
			request,
			url: new URL(request.url),
			depends() {},
		} as never);
	const page = await refresh();
	expect(page.historyDelay).toBe(2000);
	const view = page.views[id];
	expect(view.originals).toBeUndefined();
	expect(view.pairOriginals).toMatchObject([
		{ position: 1, kind: "video", size: 123, revision, available: true },
	]);
	expect(view.pairOriginals?.[0].status).toContain("Damaged");
	expect(view.pairOriginals?.[0].status).toContain("Replacement in progress");
	expect(view.notes).toContain("Last frame not returned.");
	expect(view.library).toBe("Provider link expired");
	expect(view.update.text).toBe(view.library);
	expect(view.saved).toBeNull();
	hasFrame = true;
	expect((await refresh()).views[id].saved).toBe("result");
});

test("Jobs drops an idle Retry at its own cutoff even without a result link", async () => {
	const id = "clip";
	const now = Date.now();
	using _clock = spyOn(Date, "now").mockReturnValue(now);
	const jobs = {
		detail: () => ({
			job: {
				...job(id),
				provider: "toapis",
				model: "happywan",
				operation: "text-to-video",
				video: true,
				taskId: "one",
				expiresAt: now + 60000,
			},
		}),
		resultMetadata: async () => new Map(),
		pairRetryOptions: async (selected: string, digest: string) => {
			expect([selected, digest]).toEqual([id, "owner"]);
			return [
				{ position: 2, reason: "not-returned", signature: "a".repeat(64), expiresAt: now + 10000 },
			];
		},
	};
	const studio = historyStudio(jobs);
	const pairDetail = async () => ({
		jobs: [
			{ position: 1, status: "missing" },
			{ position: 2, status: "missing" },
		],
		gallery: null,
	});
	const request = jobsRequest();
	const page = await load({
		locals: {
			studio: { ...studio, gallery: { ...studio.gallery, pairDetail } },
			session: { digest: "owner" },
		},
		params: { jobId: id },
		request,
		url: new URL(request.url),
		depends() {},
	} as never);
	expect(page.views[id].actions).toContainEqual(
		expect.objectContaining({ action: "retryPair", held: false, position: 2 }),
	);
	expect(page.views[id].notes).toContain(
		"Retry last frame download · Check the existing task for a new link.",
	);
	expect(page.historyDelay).toBe(10050);
});

test("Jobs chooses Download again after a Gallery reread and never adds a newer Retry to a removed row", async () => {
	const id = "removed-pair";
	let reads = 0;
	let offer = true;
	const studio = historyStudio({
		detail: () => ({
			job: {
				...job(id),
				provider: "toapis",
				model: "happywan",
				operation: "text-to-video",
				video: true,
				library: ++reads === 1 ? "saved" : "removed",
			},
		}),
		pairAgainOption: async () => {
			return offer
				? { positions: [2], signature: "a".repeat(64), expiresAt: Date.now() + 10000 }
				: undefined;
		},
		pairRetryOptions: async () => {
			throw Error("Retry belongs to a later, active pair");
		},
	});
	const request = jobsRequest();
	const refresh = () =>
		load({
			locals: {
				studio: {
					...studio,
					gallery: {
						...studio.gallery,
						get: async () => null,
						pairDetail: async () => null,
						pendingRemovals: async () => [],
					},
				},
				session: { digest: "owner" },
			},
			params: { jobId: id },
			request,
			url: new URL(request.url),
			depends() {},
		} as never);
	const first = await refresh();
	offer = false;
	const second = await refresh();
	expect(first.views[id].notes).toContain("Download again · Only the last frame is still in time.");
	expect(second.views[id].actions.some(({ action }) => action === "retryPair")).toBeFalse();
});
