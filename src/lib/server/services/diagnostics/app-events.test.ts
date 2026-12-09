import { describe, expect, test } from "bun:test";
import { requestFailed } from "./app-events";
import { redactEvent } from "./redaction";
import { eventTypes, rateExempt } from "./types";

const context = { runtime: "runtime-1", now: Date.UTC(2026, 11, 9), dataDirectory: "/srv/data" };
const request = "1d2e3f40-5a6b-4c7d-8e9f-a0b1c2d3e4f5";
const stored = (...args: Parameters<typeof requestFailed>) => {
	const result = redactEvent(requestFailed(...args), context);
	if (!result.event) throw new Error("dropped");
	return { event: result.event, rejected: result.rejected };
};

describe("app.request.failed", () => {
	test("keeps the route, method, status, hook and the error's class and code, never its message", () => {
		const error = Object.assign(new TypeError("PROMPTMARKER at /home/me/ABSMARKER/x"), {
			code: "ERR_INVALID_ARG_TYPE",
		});
		const { event, rejected } = stored({
			hook: "handleError",
			route: "/gallery/[jobId]",
			method: "GET",
			request,
			error,
		});
		expect(rejected).toBe(0);
		expect(event).toMatchObject({
			level: "error",
			category: "app",
			type: "app.request.failed",
			summary: "A GET request failed with HTTP 500 (TypeError).",
			ids: { runtime: "runtime-1", request, job: null },
			detail: {
				hook: "handleError",
				route: "/gallery/[jobId]",
				method: "GET",
				status: 500,
				error: "TypeError",
				code: "ERR_INVALID_ARG_TYPE",
			},
		});
		const text = JSON.stringify(event);
		for (const marker of ["PROMPTMARKER", "ABSMARKER", "stack"]) expect(text).not.toContain(marker);
	});

	test("an unmatched route, an unknown method and a thrown value that is not an object", () => {
		const { event, rejected } = stored({
			hook: "handle",
			route: null,
			method: "PROPFIND",
			request,
			error: "PROMPTMARKER",
		});
		expect(rejected).toBe(0);
		expect(event.detail).toEqual({ hook: "handle", method: "OTHER", status: 500 });
		expect(event.summary).toBe("A request failed with HTTP 500.");
		expect(JSON.stringify(event)).not.toContain("PROMPTMARKER");
	});

	test("a route outside the tree, and a class or code that is not a plain code, are dropped and counted", () => {
		const named = (name: string) => {
			const error = new Error("x");
			Object.defineProperty(error, "constructor", { value: { name } });
			return error;
		};
		for (const [error, kept] of [
			[Object.assign(new Error("x"), { code: "sk-live-KEYMARKER0123456789abcdef" }), "Error"],
			[Object.assign(new Error("x"), { code: "4155550123" }), "Error"],
			[Object.assign(new Error("x"), { code: "a b@example.test" }), "Error"],
			[named("AKIAIOSFODNN7EXAMPLE1234ab"), undefined],
			[named("has space"), undefined],
		] as const) {
			const { event, rejected } = stored({
				hook: "handle",
				route: "/not-a-route",
				method: "POST",
				request: "not-a-uuid",
				error,
			});
			expect(event.detail.error ?? null).toBe(kept ?? null);
			expect(event.detail.code).toBeUndefined();
			expect(event.detail.route).toBeUndefined();
			expect(event.ids.request).toBeNull();
			expect(rejected).toBe(3);
		}
	});

	test("an error whose properties throw still records", () => {
		const hostile = new Proxy(
			{},
			{
				get() {
					throw new Error("trap");
				},
				getPrototypeOf() {
					throw new Error("trap");
				},
			},
		);
		expect(
			stored({ hook: "handleError", route: "/jobs", method: "POST", request, error: hostile }).event
				.detail,
		).toEqual({ hook: "handleError", route: "/jobs", method: "POST", status: 500 });
	});
});

describe("the console sites", () => {
	test("each records a fixed app event with no detail", () => {
		const job = "0b8e7d0c-3a5f-4e7b-9c1d-2f3a4b5c6d7e";
		expect(
			Object.fromEntries(
				[
					"app.setup.announced",
					"app.storage.check-failed",
					"app.runtime.close-failed",
					"app.scratch.unremoved",
					"app.batch.interrupted",
				].map((type) => {
					const { event } = redactEvent({ type, provider: "toapis", ids: { job } }, context) as {
						event: { level: string; category: string; summary: string };
					};
					return [type, [event.level, event.category, event.summary]];
				}),
			),
		).toEqual({
			"app.setup.announced": [
				"info",
				"app",
				"The studio is waiting for setup. The setup link and claim token are on the console.",
			],
			"app.storage.check-failed": [
				"error",
				"app",
				"The studio could not check its storage while waiting for setup.",
			],
			"app.runtime.close-failed": ["error", "app", "The studio could not close cleanly."],
			"app.scratch.unremoved": [
				"warn",
				"app",
				"A leftover video scratch file could not be removed. The next start retries it.",
			],
			"app.batch.interrupted": ["error", "app", "An image batch's dispatch was interrupted."],
		});
	});

	test("every app type is in the app category and rate limited", () => {
		const app = [...eventTypes].filter(([type]) => type.startsWith("app."));
		expect(app).toHaveLength(6);
		for (const [, type] of app) {
			expect(type.category).toBe("app");
			expect(rateExempt(type)).toBe(false);
		}
	});
});
