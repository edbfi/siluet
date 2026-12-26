import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";
import type { RequestEvent } from "@sveltejs/kit";
import { createOwnerDirectory } from "../tests/fixtures/owner-directory";
import { network } from "./lib/server/net/network";
import type { Studio } from "./lib/server/studio";

// Under Bun the hooks run as they do in `vite dev`.
mock.module("$app/env", () => ({ building: false, dev: true }));
// The studio asks for a newer model list by itself, which must not leave this computer.
Object.assign(network, { resolve: () => Promise.reject(new Error("Offline")) });
const hooks = await import("./hooks.server");
const origin = "http://127.0.0.1:5173";
let directory: string;
let studio: Studio;

function request(path: string, method = "GET", headers: Record<string, string> = {}) {
	const url = new URL(path, origin);
	return {
		url,
		request: new Request(url, { method, headers: { host: url.host, ...headers } }),
		route: { id: path },
		locals: {},
		isDataRequest: false,
	} as unknown as RequestEvent;
}
beforeAll(async () => {
	directory = await createOwnerDirectory();
	process.env.SILUET_DATA_DIR = directory;
	const info = spyOn(console, "info").mockImplementation(() => {});
	const mask = process.umask();
	await hooks.init?.();
	// A second run, as after a source change, replaces the first without a conflict.
	await hooks.init?.();
	process.umask(mask);
	expect(info.mock.calls.map(([label]) => label)).toEqual([
		"Setup URL:",
		"Claim token:",
		"Setup URL:",
		"Claim token:",
	]);
	info.mockRestore();
	const probe = request("/healthz");
	await hooks.handle({ event: probe, resolve: async () => new Response("ok") });
	studio = probe.locals.studio;
});
afterAll(async () => {
	await studio.close();
	delete process.env.SILUET_DATA_DIR;
	mock.restore();
	await rm(directory, { recursive: true, force: true });
});

test("every reply is uncached and carries the security headers", async () => {
	const ok = await hooks.handle({
		event: request("/healthz"),
		resolve: async () => new Response("ok"),
	});
	const foreign = await hooks.handle({
		event: request("/owner/claim", "POST", { origin: "http://127.0.0.1:5174" }),
		resolve: async () => new Response("resolved"),
	});
	expect([ok.status, foreign.status]).toEqual([200, 403]);
	for (const response of [ok, foreign]) {
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(response.headers.get("x-frame-options")).toBe("DENY");
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
	}
	const own = await hooks.handle({
		event: request("/healthz"),
		resolve: async () =>
			new Response("", {
				headers: { "content-security-policy": "default-src 'self'", "cache-control": "private" },
			}),
	});
	expect(own.headers.get("content-security-policy")).toBe("default-src 'self'");
	expect(own.headers.get("cache-control")).toBe("private");
});

test("a failure is recorded by route and kind, without the error's own text", async () => {
	using error = spyOn(console, "error").mockImplementation(() => {});
	const response = await hooks.handle({
		event: request("/healthz"),
		resolve: async () => {
			throw new TypeError("a private prompt at /home/ada");
		},
	});
	expect(response.status).toBe(500);
	const event = request("/activity");
	for (const kind of ["app", "framework"] as const)
		expect(hooks.handleError({ event, kind, error: { status: 404, message: "" } })).toBeUndefined();
	expect(hooks.handleError({ event, kind: "unknown", error: new RangeError("private") })).toEqual({
		message: "The studio could not complete the request.",
	});
	const { events } = await studio.diagnostics.list({ level: "error" });
	expect(events.map(({ message }) => message)).toEqual([
		"GET /activity failed with RangeError.",
		"GET /healthz failed with TypeError.",
	]);
	expect(JSON.stringify([events, error.mock.calls])).not.toContain("private");
});
