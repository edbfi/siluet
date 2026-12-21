import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import type { RequestEvent } from "@sveltejs/kit";
import { createOwnerDirectory } from "../tests/fixtures/owner-directory";
import type { StudioRuntime } from "./lib/server/services/owner/runtime";

// The hook reads SvelteKit's build flags; under Bun the studio runs as `vite dev` would.
mock.module("$app/env", () => ({ building: false, dev: true }));
const hooks = await import("./hooks.server");

const keys = ["SILUET_DATA_DIR", "SILUET_SERVER_HOST", "SILUET_SERVER_ORIGIN"] as const;
const saved = keys.map((key) => process.env[key]);
const origin = "http://127.0.0.1:5173";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
let directory: string;
let studio: StudioRuntime;

beforeAll(async () => {
	directory = await createOwnerDirectory();
	for (const key of keys) delete process.env[key];
	process.env.SILUET_DATA_DIR = directory;
	spyOn(console, "info").mockImplementation(() => {});
	// `init` narrows the umask for the process; keep it to this file.
	const mask = process.umask(0o077);
	try {
		await hooks.init?.();
	} finally {
		process.umask(mask);
	}
	// Admission hands each request the runtime `init` opened.
	const probe = requestEvent("/healthz", "/healthz");
	await hooks.handle({ event: probe, resolve: async () => new Response("ok") });
	studio = probe.locals.studio;
	// Startup never waits for diagnostics; these tests read the store.
	await studio.diagnostics.ready;
});
afterAll(async () => {
	await studio?.close();
	for (const [index, key] of keys.entries()) {
		if (saved[index] === undefined) delete process.env[key];
		else process.env[key] = saved[index];
	}
	mock.restore();
	await rm(directory, { recursive: true, force: true });
});

function requestEvent(route: string | null, path: string, method = "GET", body?: BodyInit) {
	const url = new URL(path, origin);
	return {
		url,
		request: new Request(url, { method, body, headers: { host: url.host } }),
		route: { id: route },
		locals: {},
		params: {},
		platform: undefined,
		isDataRequest: false,
		setHeaders() {},
	} as unknown as RequestEvent;
}

async function events(type: string) {
	await studio.diagnostics.flush();
	return (await studio.diagnostics.page()).filter((event) => event.type === type);
}

test("each request gets its own ID, and the outer catch records a failure with it", async () => {
	const error = spyOn(console, "error").mockImplementation(() => {});
	try {
		const ok = requestEvent("/healthz", "/healthz");
		await hooks.handle({ event: ok, resolve: async () => new Response("ok") });
		const failing = requestEvent("/healthz", "/healthz");
		const response = await hooks.handle({
			event: failing,
			resolve: () => {
				throw Object.assign(new TypeError("PROMPTMARKER at /home/me/ABSMARKER"), {
					code: "E_TEST",
				});
			},
		});
		expect(response.status).toBe(500);
		expect(ok.locals.requestId).toMatch(uuid);
		expect(failing.locals.requestId).toMatch(uuid);
		expect(failing.locals.requestId).not.toBe(ok.locals.requestId);
		// The console keeps its line.
		expect(error.mock.calls).toEqual([["Studio request failed on route", "/healthz"]]);
		const [failed] = await events("app.request.failed");
		expect(failed).toMatchObject({
			level: "error",
			category: "app",
			ids: { request: failing.locals.requestId },
			detail: {
				hook: "handle",
				route: "/healthz",
				method: "GET",
				status: 500,
				error: "TypeError",
				code: "E_TEST",
			},
		});
		expect(JSON.stringify(failed)).not.toMatch(/PROMPTMARKER|ABSMARKER/u);
	} finally {
		error.mockRestore();
	}
});

test("handleError records an unknown error only, with the request's ID", async () => {
	const error = spyOn(console, "error").mockImplementation(() => {});
	try {
		const before = (await events("app.request.failed")).length;
		const event = requestEvent(null, "/missing", "POST");
		event.locals.requestId = crypto.randomUUID();
		for (const kind of ["app", "framework"] as const)
			expect(
				await hooks.handleError({ event, kind, error: { status: 404, message: "Not Found" } }),
			).toBeUndefined();
		expect(await hooks.handleError({ event, kind: "unknown", error: new RangeError("x") })).toEqual(
			{ message: "The studio could not complete the request." },
		);
		expect(error.mock.calls).toEqual([["Studio request failed on route", "(unmatched)"]]);
		const recorded = await events("app.request.failed");
		expect(recorded).toHaveLength(before + 1);
		expect(recorded[0]).toMatchObject({
			ids: { request: event.locals.requestId },
			detail: { hook: "handleError", method: "POST", status: 500, error: "RangeError" },
		});
		expect(recorded[0].detail.route).toBeUndefined();
	} finally {
		error.mockRestore();
	}
});

test("handleError before handle ran gives the request a fresh ID", async () => {
	const error = spyOn(console, "error").mockImplementation(() => {});
	try {
		// SvelteKit calls handleError alone when, for example, a route module fails to load.
		const event = requestEvent("/jobs", "/jobs");
		await hooks.handleError({ event, kind: "unknown", error: new SyntaxError("x") });
		expect(event.locals.requestId).toMatch(uuid);
		const [recorded] = await events("app.request.failed");
		expect(recorded).toMatchObject({
			ids: { request: event.locals.requestId },
			detail: { hook: "handleError", route: "/jobs", error: "SyntaxError" },
		});
	} finally {
		error.mockRestore();
	}
});

test.each(["/jobs/result-link", "/jobs/result-link/watch"])(
	"the %s hook rejects foreign ports and unauthenticated requests without resolving",
	async (path) => {
		for (const [headers, status] of [
			[{ origin: "http://127.0.0.1:5174" }, 403],
			[{ origin, host: "127.0.0.1:5174" }, 403],
			[{ origin, "sec-fetch-site": "same-site" }, 403],
			[{}, 403],
			[{ origin }, 401],
			[{ origin, authorization: "Bearer expired" }, 401],
		] as const) {
			const event = requestEvent(path, path, "POST");
			for (const [key, value] of Object.entries(headers)) event.request.headers.set(key, value);
			const response = await hooks.handle({ event, resolve: async () => new Response("resolved") });
			expect(response.status).toBe(status);
			expect(response.headers.get("cache-control")).toBe("private, no-store");
			expect(response.headers.has("location")).toBeFalse();
			if (status === 401) expect(response.headers.get("www-authenticate")).toStartWith("Bearer");
		}
	},
);

test("dynamic poster uploads require admission before reading the frame", async () => {
	const event = requestEvent(
		"/gallery/[jobId]/poster/[position]/[revision]",
		"/gallery/job/poster/2/revision",
		"POST",
		new Uint8Array(512 * 1024 + 1),
	);
	event.request.headers.set("origin", origin);
	const response = await hooks.handle({ event, resolve: async () => new Response("resolved") });
	expect(response.status).toBe(401);
	expect(event.request.bodyUsed).toBe(false);
	expect(response.headers.get("cache-control")).toBe("private, no-store");
});
