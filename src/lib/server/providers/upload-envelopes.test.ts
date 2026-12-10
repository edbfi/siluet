import { describe, expect, test } from "bun:test";
import { interpretPoyoUpload } from "./poyo/upload";
import { interpretToapisUpload } from "./toapis/upload";

// Fresh fixtures for SPEC-upload-activity §5's retry table, rows 1 and 5–12. The transport's own
// rows (2–4, and 5 when the connection ends) are classified in services/file-edit/upload-policy.
const file = { mime: "image/png" as const, size: 12 };
const url = "https://files.example.org/u/abc";
const cloudflare502 = `<!DOCTYPE html><html><head><title>api.poyo.ai | 502: Bad gateway</title></head><body>Cloudflare Ray ID: 8f0c</body></html>`;
const cloudflare524 = `<!DOCTYPE html><html><head><title>api.poyo.ai | 524: A timeout occurred</title></head><body>Cloudflare</body></html>`;
// The transport hands the interpreter parsed JSON, or nothing when the body is not JSON.
const html = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
};

describe("Poyo.ai upload envelopes", () => {
	const data = { file_id: "f1", file_url: url, file_size: 12, mime_type: "image/png" };
	const poyo = (status: number, body: unknown) => interpretPoyoUpload(status, body, file);

	test("a valid receipt is ready", () => {
		expect(poyo(200, { success: true, code: 200, data })).toEqual({ kind: "ready", url });
	});

	test("rows 7 and 8 retry by HTTP status whatever the body", () => {
		for (const [status, reason] of [
			[408, "timeout"],
			[429, "throttled"],
			[500, "http-5xx"],
			[502, "http-5xx"],
			[503, "http-5xx"],
			[504, "http-5xx"],
		] as const) {
			expect(poyo(status, undefined)).toEqual({ kind: "unknown", row: 7, retry: true, reason });
			expect(poyo(status, { success: false, code: status, msg: "x" })).toMatchObject({ row: 7 });
		}
		// Poyo.ai's documented detail-only 429 and 500 bodies.
		expect(poyo(429, { detail: "Rate limit exceeded: 10 per 1 minute" })).toMatchObject({
			row: 7,
			retry: true,
			reason: "throttled",
		});
		expect(poyo(500, { detail: "Failed to write file to storage" })).toMatchObject({
			row: 7,
			retry: true,
		});
		expect(poyo(502, html(cloudflare502))).toMatchObject({ row: 7, retry: true });
		for (const status of [520, 521, 522, 523, 524])
			expect(poyo(status, html(cloudflare524))).toEqual({
				kind: "unknown",
				row: 8,
				retry: true,
				reason: "cloudflare",
			});
	});

	test("row 1: an error status holding data, a file ID or a URL stops", () => {
		for (const status of [429, 500, 502, 524]) {
			expect(poyo(status, { success: false, code: status, data })).toEqual({
				kind: "unknown",
				row: 1,
				retry: false,
				reason: "contradictory",
			});
			expect(poyo(status, { detail: "x", file_id: "f1" })).toMatchObject({ row: 1, retry: false });
			expect(poyo(status, { detail: "x", file_url: url })).toMatchObject({ row: 1 });
		}
	});

	test("row 1: a contradictory receipt stops", () => {
		for (const body of [
			{ success: true, code: 201, data },
			{ success: true, code: 200, data, error: { type: "x" } },
			{ success: true, code: 200, data, detail: "x" },
			{ success: true, code: 200, data: { ...data, file_id: "" } },
			{ success: true, code: 200 },
			{ success: false, code: 400, data },
			{ code: 200, data },
		])
			expect(poyo(200, body)).toMatchObject({ kind: "unknown", row: 1, retry: false });
	});

	test("row 5: a 2xx with no readable JSON object is a lost acknowledgement", () => {
		for (const body of [undefined, null, [], "ok", 1])
			expect(poyo(200, body)).toEqual({
				kind: "unknown",
				row: 5,
				retry: true,
				reason: "acknowledgement",
			});
	});

	test("row 7: a business 408, 429 or 5xx inside the envelope retries", () => {
		expect(poyo(200, { success: false, code: 429, msg: "slow down" })).toMatchObject({
			row: 7,
			reason: "throttled",
		});
		expect(poyo(200, { success: false, code: 502, msg: "upstream" })).toMatchObject({
			row: 7,
			reason: "http-5xx",
		});
		// A business 501 is no listed code.
		expect(poyo(200, { success: false, code: 501 })).toMatchObject({ row: 12, retry: false });
	});

	test("row 9: a 402 without the business-code envelope ends unknown", () => {
		for (const body of [undefined, { detail: "Payment required" }, { success: false, code: 400 }])
			expect(poyo(402, body)).toEqual({ kind: "unknown", row: 9, retry: false, reason: "status" });
	});

	test("row 10: documented rejections stop as today", () => {
		expect(poyo(402, { success: false, code: 402, msg: "Insufficient credits" })).toEqual({
			kind: "rejected",
			reason: "quota",
		});
		expect(poyo(400, { success: false, code: 400 })).toEqual({
			kind: "rejected",
			reason: "validation",
		});
		expect(poyo(200, { success: false, code: 413 })).toEqual({
			kind: "rejected",
			reason: "validation",
		});
		for (const status of [401, 403])
			expect(poyo(status, { success: false, code: status })).toEqual({
				kind: "rejected",
				reason: "authorization",
			});
		for (const status of [400, 413, 422])
			expect(poyo(status, { detail: [{ loc: ["body", "file"], msg: "bad" }] })).toEqual({
				kind: "rejected",
				reason: "validation",
			});
		expect(poyo(401, { detail: "Invalid API key" })).toEqual({
			kind: "rejected",
			reason: "authorization",
		});
		// A code that is not the HTTP status on an error status is no envelope: row 1.
		expect(poyo(400, { success: false, code: 401 })).toMatchObject({ row: 1, retry: false });
		expect(poyo(400, { detail: "  " })).toMatchObject({ row: 1 });
	});

	test("row 11: confirmed storage with unusable data", () => {
		expect(poyo(200, { success: true, code: 200, data: { ...data, file_size: 11 } })).toEqual({
			kind: "stored",
		});
	});

	test("row 12: an unknown 404 or any other status stops", () => {
		expect(poyo(404, { success: false, code: 404, msg: "Not found" })).toEqual({
			kind: "unknown",
			row: 12,
			retry: false,
			reason: "status",
		});
		expect(poyo(404, html("<h1>Not Found</h1>"))).toMatchObject({ row: 1, retry: false });
		expect(poyo(418, undefined)).toMatchObject({ row: 1, retry: false });
	});
});

describe("ToAPIs upload envelopes", () => {
	const data = { id: "f1", url, size: 12, mime_type: "image/png" };
	const toapis = (status: number, body: unknown) => interpretToapisUpload(status, body, file);

	test("a valid receipt is ready", () => {
		expect(toapis(200, { success: true, data })).toEqual({ kind: "ready", url });
	});

	test("the nested error without success carries the rate-limit codes (row 7)", () => {
		const limited = {
			error: {
				code: "rate_limit_exceeded",
				message: "Too many requests",
				type: "rate_limit_error",
			},
		};
		expect(toapis(429, limited)).toEqual({
			kind: "unknown",
			row: 7,
			retry: true,
			reason: "throttled",
		});
		// Inside the envelope the code retries whatever the status.
		expect(toapis(400, limited)).toMatchObject({ row: 7, retry: true });
		expect(toapis(400, { error: { code: "rate_limit_unavailable" } })).toMatchObject({ row: 7 });
		expect(toapis(503, { error: { code: "rate_limit_unavailable" } })).toMatchObject({ row: 7 });
	});

	test("row 6: read_request_body_failed on HTTP 400 retries before row 10", () => {
		for (const body of [
			{ success: false, error: { code: "read_request_body_failed" } },
			{ error: { type: "read_request_body_failed", message: "x" } },
			{ success: false, message: "read_request_body_failed" },
			{ success: false, code: "read_request_body_failed" },
			{ success: false, error: "read_request_body_failed" },
		])
			expect(toapis(400, body)).toEqual({
				kind: "unknown",
				row: 6,
				retry: true,
				reason: "body-read",
			});
	});

	test("row 1: error statuses holding data, an ID or a URL; contradictory receipts", () => {
		for (const status of [429, 500, 503])
			expect(toapis(status, { error: { code: "rate_limit_exceeded" }, data })).toMatchObject({
				row: 1,
				retry: false,
				reason: "contradictory",
			});
		expect(toapis(400, { success: false, id: "f1" })).toMatchObject({ row: 1 });
		expect(toapis(400, { success: false, url })).toMatchObject({ row: 1 });
		for (const body of [
			{ success: true, data, error: { code: "x" } },
			{ success: true, code: 201, data },
			{ success: true },
			{ success: true, data: { ...data, id: " " } },
			{ success: "yes", data },
		])
			expect(toapis(200, body)).toMatchObject({ kind: "unknown", row: 1, retry: false });
	});

	test("row 1: a code that is neither a string nor a number is no envelope", () => {
		for (const code of [["quota_not_enough"], ["invalid_image"], { toString: null, valueOf: null }])
			for (const body of [{ error: { code } }, { success: false, code }])
				for (const status of [400, 401, 402])
					expect(toapis(status, body)).toEqual({
						kind: "unknown",
						row: 1,
						retry: false,
						reason: "contradictory",
					});
	});

	test("row 1: a present null code is no envelope, unlike an absent one", () => {
		for (const body of [
			{ success: false, code: null },
			{ success: false, error: { code: null } },
			{ error: { code: null } },
		])
			for (const status of [400, 401, 413, 422])
				expect(toapis(status, body)).toEqual({
					kind: "unknown",
					row: 1,
					retry: false,
					reason: "contradictory",
				});
		expect(toapis(400, { success: false })).toEqual({ kind: "rejected", reason: "validation" });
		expect(toapis(401, { success: false })).toEqual({ kind: "rejected", reason: "authorization" });
	});

	test("rows 7, 8 and 12 by HTTP status", () => {
		expect(toapis(502, html("<html>Bad gateway</html>"))).toMatchObject({ row: 7, retry: true });
		expect(toapis(504, undefined)).toMatchObject({ row: 7, reason: "http-5xx" });
		// Row 8 is Poyo.ai's Cloudflare front only.
		expect(toapis(524, undefined)).toMatchObject({ row: 1, retry: false });
		expect(toapis(404, { success: false, message: "Not found" })).toEqual({
			kind: "unknown",
			row: 12,
			retry: false,
			reason: "status",
		});
	});

	test("row 5 and row 10", () => {
		expect(toapis(200, undefined)).toMatchObject({ row: 5, retry: true });
		expect(toapis(400, { success: false, message: "Invalid file" })).toEqual({
			kind: "rejected",
			reason: "validation",
		});
		expect(toapis(400, { error: { code: "invalid_image", message: "x" } })).toEqual({
			kind: "rejected",
			reason: "validation",
		});
		expect(toapis(402, { error: { code: "insufficient_user_quota" } })).toEqual({
			kind: "rejected",
			reason: "quota",
		});
		expect(toapis(401, { error: { code: "authentication_error" } })).toEqual({
			kind: "rejected",
			reason: "authorization",
		});
		expect(toapis(413, { success: false, message: "Too large" })).toEqual({
			kind: "rejected",
			reason: "validation",
		});
	});

	test("row 11", () => {
		expect(toapis(200, { success: true, data: { ...data, mime_type: "image/jpeg" } })).toEqual({
			kind: "stored",
		});
	});
});
