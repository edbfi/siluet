import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import type { RequestEvent } from "@sveltejs/kit";
import { sql } from "drizzle-orm";
import type { ImageJob } from "#lib/server/db/image-job-store.ts";
import { openInstallation } from "#lib/server/db/installation.ts";
import { resultLinkStore } from "#lib/server/db/job-result-links.ts";
import { providerStore } from "#lib/server/db/provider-store.ts";
import { admit } from "#lib/server/http/admission.ts";
import { cacheControl } from "#lib/server/http/cache-control.ts";
import { originalLinkLifetimeMs } from "#lib/server/services/jobs/result-window.ts";
import { createOwnerAccess } from "#lib/server/services/owner/access.ts";
import { initializeOwner, type StudioRuntime } from "#lib/server/services/owner/runtime.ts";
import { jobsDataHeader, jobsDataVersion } from "#lib/shared/jobs/history.ts";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { loadJobs } from "../history.server";
import * as endpoint from "./+server";

const path = "/jobs/result-link";
const id = crypto.randomUUID();
const selection = { id, position: 3, role: "alternate" } as const;
const observedAt = Date.now();
const url = "https://media.example.com/file?sig=QUERY_MARKER%2f+ab#FRAGMENT_MARKER";
const markers = /media\.example\.com|QUERY_MARKER|FRAGMENT_MARKER/;
const password = "a local fixture password";
let directory: string;
let studio: StudioRuntime;
let bearer: string;

beforeAll(async () => {
	directory = await createOwnerDirectory();
	const install = await openInstallation(directory);
	try {
		const access = createOwnerAccess(install);
		await access.claim(access.rotate(), "owner", password, "browser");
		await providerStore(install).save("poyo", "fixture", observedAt, true, 0);
		await install.use((db) =>
			db.transaction(
				async (tx) => {
					const job = await tx.get<ImageJob>(sql`INSERT INTO image_job
						(id,binding,provider,revision,quote,state,model,created_at,submission_recorded_at,task_id,completion_seen,save_hold)
						VALUES (${id},'binding','poyo',1,'{"status":"unknown","reason":"missing-feed"}','completed',
						'doubao-seedream-5-5',${observedAt},${observedAt},'task',1,'removed') RETURNING *`);
					if (!job) throw Error("Missing result fixture");
					await resultLinkStore(install).record(tx, {
						job,
						origin: "https://api.poyo.ai",
						observedAt,
						firstCompletion: true,
						links: [
							{ position: 1, role: "primary", url: `${url}First` },
							{ position: 3, role: "primary", url: `${url}Other` },
							{ position: 3, role: "alternate", url },
						],
					});
				},
				{ behavior: "immediate" },
			),
		);
		await providerStore(install).remove("poyo");
	} finally {
		await install.close();
	}
	const previous = process.env.SILUET_DATA_DIR;
	process.env.SILUET_DATA_DIR = directory;
	try {
		studio = await initializeOwner(true);
	} finally {
		if (previous === undefined) delete process.env.SILUET_DATA_DIR;
		else process.env.SILUET_DATA_DIR = previous;
	}
	const session = await studio.access.resume("browser", undefined);
	if (!session) throw Error("Missing owner session");
	bearer = session.bearer;
});
afterAll(async () => {
	await studio?.close();
	await rm(directory, { recursive: true, force: true });
});

function post(
	body: unknown = selection,
	options: {
		token?: string;
		beforeRead?: () => Promise<unknown>;
		type?: string;
		query?: string;
	} = {},
) {
	const target = new URL(path + (options.query ?? ""), studio.origin);
	const event = {
		url: target,
		route: { id: path },
		locals: {},
		isDataRequest: false,
		request: new Request(target, {
			method: "POST",
			headers: {
				authorization: `Bearer ${options.token ?? bearer}`,
				"content-type": options.type ?? "application/json",
			},
			body: typeof body === "string" ? body : JSON.stringify(body),
		}),
	} as unknown as RequestEvent;
	return admit(
		event,
		async (accepted) => {
			await options.beforeRead?.();
			return endpoint.POST(accepted as never);
		},
		studio,
		{ "cache-control": cacheControl(path) },
	);
}

test("only POST reveals the selected link after restart and removal, outside Jobs data and diagnostics", async () => {
	expect(Object.keys(endpoint)).toEqual(["POST"]);
	const response = await post();
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toContain("application/json");
	const result = await response.json();
	expect(result).toEqual({
		revision: expect.stringMatching(/^[a-f0-9]{32}$/),
		url,
		deadline: observedAt + originalLinkLifetimeMs,
		kind: "expiry",
		position: 3,
		role: "alternate",
	});
	expect(await (await post({ id, position: 1, role: "primary" })).json()).toMatchObject({
		url: `${url}First`,
	});
	const target = new URL(`/jobs/${id}`, studio.origin);
	const page = await loadJobs({
		locals: { studio, session: null, owner: null },
		params: { jobId: id },
		request: new Request(target, { headers: { [jobsDataHeader]: jobsDataVersion } }),
		url: target,
		isDataRequest: true,
		depends() {},
	});
	expect(
		page.views[id].resultLinks?.map(({ position, role, state }) => [position, role, state]),
	).toEqual([
		[1, "primary", "available"],
		[3, "primary", "available"],
		[3, "alternate", "available"],
	]);
	expect(page.views[id].resultLinks?.[2].revision).toBe(result.revision);
	await studio.diagnostics.flush();
	expect(
		JSON.stringify([page, await studio.activity.read(), await studio.diagnostics.page()]),
	).not.toMatch(markers);
});

test("only local job, position and role JSON is accepted, with no error echo", async () => {
	for (const body of [
		null,
		"{",
		[],
		{ id },
		{ ...selection, url },
		{ ...selection, id: url },
		{ ...selection, role: "fallback" },
		...[0, 101, 1.5, "3"].map((position) => ({ ...selection, position })),
	]) {
		const response = await post(body);
		expect(response.status).toBe(400);
		expect(await response.text()).toBe("");
	}
	expect((await post(selection, { type: "text/plain" })).status).toBe(415);
	expect((await post(selection, { query: "?role=primary" })).status).toBe(400);
	for (const body of [
		{ ...selection, id: crypto.randomUUID() },
		{ ...selection, position: 2 },
		{ ...selection, position: 1 },
	]) {
		const response = await post(body);
		expect(response.status).toBe(404);
		expect(await response.text()).toBe("");
	}
});

test("renewing a bearer while a read waits retires only that bearer", async () => {
	const old = await studio.access.resume("browser", undefined);
	if (!old) throw Error("Missing session");
	const response = await post(selection, {
		token: old.bearer,
		beforeRead: () => studio.access.resume("browser", old.bearer),
	});
	expect(response.status).toBe(401);
	expect(await response.text()).toBe("");
	expect((await post()).status).toBe(200);
});

test("rotation and sign-out after admission block the held read without deleting the retained link", async () => {
	const first = await studio.access.signIn("owner", password, "original");
	if (first.kind !== "session") throw Error("Missing session");
	const rotated = await post(selection, {
		token: first.bearer,
		beforeRead: () => studio.access.signIn("owner", password, "replacement", "original"),
	});
	expect(rotated.status).toBe(401);
	expect(await rotated.text()).toBe("");
	const next = await studio.access.resume("replacement", undefined);
	if (!next) throw Error("Missing replacement");
	expect((await post(selection, { token: next.bearer })).status).toBe(200);
	const revoked = await post(selection, {
		token: next.bearer,
		beforeRead: () => studio.access.signOut("replacement", next.loginId),
	});
	expect(revoked.status).toBe(401);
	expect(await revoked.text()).toBe("");
	expect((await post()).status).toBe(200);
});

test("expiry during return and storage errors never expose a URL", async () => {
	const read = spyOn(studio, "discloseResultLink");
	try {
		read.mockResolvedValueOnce({
			url,
			position: 3,
			role: "alternate",
			kind: "expiry",
			deadline: Date.now(),
			revision: "expired",
		});
		const expired = await post();
		expect(expired.status).toBe(404);
		expect(await expired.text()).toBe("");
		read.mockRejectedValueOnce(new Error(url));
		const unavailable = await post();
		expect(unavailable.status).toBe(503);
		expect(await unavailable.text()).toBe("");
		await studio.diagnostics.flush();
		expect(JSON.stringify(await studio.diagnostics.page())).not.toMatch(markers);
	} finally {
		read.mockRestore();
	}
});
