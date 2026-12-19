import { expect, test } from "bun:test";
import { interpretPoyoUpload } from "./poyo/upload";
import { interpretToapisUpload } from "./toapis/upload";

const file = { mime: "image/png" as const, size: 12 };
const url = "https://images.storage.net/A%2fb?sig=private";
for (const provider of ["poyo", "toapis"] as const) {
	const poyo = provider === "poyo";
	const interpret = poyo ? interpretPoyoUpload : interpretToapisUpload;
	const data = poyo
		? { file_id: "abc", file_url: url, file_size: 12, mime_type: file.mime }
		: { id: "abc", url, size: 12, mime_type: file.mime };
	const good = { success: true, ...(poyo ? { code: 200 } : {}), data };
	const invalidExpiry = { kind: "ready", url, invalidExpiry: true } as const;
	test(`${provider} distinguishes a missing expiry from an unusable one for batch reuse`, () => {
		expect(interpret(200, good, file)).toEqual({ kind: "ready", url });
		for (const expires_at of [null, 0, "", "2099-02-29T12:00:00Z", "not a date"]) {
			expect(interpret(200, { ...good, data: { ...data, expires_at } }, file)).toEqual(
				invalidExpiry,
			);
		}
	});
	test(`${provider} only accepts consistent storage with a usable exact URL`, () => {
		for (const [field, value] of [
			[poyo ? "file_size" : "size", 11],
			["mime_type", "image/jpeg"],
			[poyo ? "file_url" : "url", "http://host.net/a"],
			[poyo ? "file_url" : "url", url + "x".repeat(8192)],
			[poyo ? "file_url" : "url", url + "\ud800"],
		]) {
			expect(interpret(200, { ...good, data: { ...data, [String(field)]: value } }, file)).toEqual({
				kind: "stored",
			});
		}
		expect(
			interpret(200, { ...good, data: { ...data, expires_at: "2000-01-01T00:00:00Z" } }, file),
		).toEqual({ kind: "stored", reason: "expired-link" });
		expect(
			interpret(200, { ...good, data: { ...data, expires_at: "2000-01-01T00:00:00" } }, file),
		).toEqual(poyo ? { kind: "stored", reason: "expired-link" } : invalidExpiry);
		const expires = "2099-03-04T12:00:00+02:00";
		expect(interpret(200, { ...good, data: { ...data, expires_at: expires } }, file)).toEqual({
			kind: "ready",
			url,
			expiresAt: Date.parse(expires),
		});
		const suffixlessReceipt = (expires_at: string) =>
			interpret(200, { ...good, data: { ...data, expires_at } }, file);
		const instant = Date.UTC(2099, 2, 4, 12, 0, 0, 123);
		const fractional = "2099-03-04T12:00:00.123456";
		const zonedFractional = "2099-03-04T12:00:00.123456Z";
		const originalNow = Date.now;
		try {
			Date.now = () => instant;
			expect(suffixlessReceipt(fractional)).toEqual(
				poyo ? { kind: "ready", url, expiresAt: instant + 1 } : invalidExpiry,
			);
			expect(suffixlessReceipt("2099-03-04T12:00:00.123000")).toEqual(
				poyo ? { kind: "stored", reason: "expired-link" } : invalidExpiry,
			);
			Date.now = () => instant + 1;
			expect(suffixlessReceipt(fractional)).toEqual(
				poyo ? { kind: "stored", reason: "expired-link" } : invalidExpiry,
			);
			Date.now = () => instant;
			expect(suffixlessReceipt(zonedFractional)).toEqual({
				kind: "ready",
				url,
				expiresAt: instant + 1,
			});
			Date.now = () => instant + 1;
			expect(suffixlessReceipt(zonedFractional)).toEqual({
				kind: "stored",
				reason: "expired-link",
			});
		} finally {
			Date.now = originalNow;
		}
		// An error status holding a receipt is row 1 and never retried.
		for (const status of [400, 404, 408, 429, 500])
			expect(interpret(status, good, file)).toMatchObject({
				kind: "unknown",
				row: 1,
				retry: false,
			});
		expect(interpret(400, { ...good, success: false }, file)).toMatchObject({ row: 1 });
		expect(interpret(400, { success: false, ...(poyo ? { code: 400 } : {}) }, file)).toEqual({
			kind: "rejected",
			reason: "validation",
		});
	});
}
test("upload-specific errors preserve uncertain outcomes", () => {
	expect(interpretPoyoUpload(402, { detail: "private" }, file)).toMatchObject({
		kind: "unknown",
		row: 9,
		retry: false,
	});
	expect(interpretPoyoUpload(402, { success: false, code: 402 }, file)).toEqual({
		kind: "rejected",
		reason: "quota",
	});
	expect(
		interpretPoyoUpload(
			422,
			{ detail: [{ loc: ["body", "file"], msg: "fixture", type: "value_error" }] },
			file,
		),
	).toEqual({
		kind: "rejected",
		reason: "validation",
	});
	expect(
		interpretToapisUpload(
			400,
			{ success: false, error: { code: "read_request_body_failed" } },
			file,
		),
	).toMatchObject({ kind: "unknown", row: 6, retry: true });
});

test("ToAPIs video receipts require the exact MP4, a storage ID and a public, port-free HTTPS URL", () => {
	const clip = { mime: "video/mp4", size: 50_000_000 } as const;
	const atLimit = `${url}${"x".repeat(2048 - url.length - 4)}🎥`;
	const data = { id: "stored-clip", url: atLimit, mime_type: clip.mime, size: clip.size };
	const receipt = (changes: Record<string, unknown>, status = 200) =>
		interpretToapisUpload(status, { success: true, data: { ...data, ...changes } }, clip);
	expect(receipt({})).toEqual({ kind: "ready", url: atLimit });
	expect(receipt({ id: undefined })).toMatchObject({ kind: "unknown", retry: false });
	expect(receipt({}, 503)).toMatchObject({ kind: "unknown", row: 1, retry: false });
	expect(receipt({ expires_at: "2001-01-01T00:00:00Z" })).toEqual({
		kind: "stored",
		reason: "expired-link",
	});
	for (const change of [
		{ mime_type: "audio/wav" },
		{ mime_type: "image/png" },
		{ size: clip.size - 1 },
		{ url: "http://example.org/clip" },
		{ url: "https://user@example.org/clip" },
		{ url: "https://127.0.0.1/clip" },
		{ url: "https://example.org:8443/clip" },
		{ url: "https://example.org:443/clip" },
		{ url: `${atLimit}x` },
	])
		expect(receipt(change)).toEqual({ kind: "stored" });
	expect(interpretToapisUpload(400, { success: false, message: "Invalid video" }, clip)).toEqual({
		kind: "rejected",
		reason: "validation",
	});
});
