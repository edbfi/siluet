import { describe, expect, test } from "bun:test";
import { retryAfterMs } from "../../providers/retry-after";
import { backoffMs, transportOutcome, uploadBounds, uploadHold } from "./upload-policy";

const now = Date.UTC(2026, 11, 10, 12, 0, 0);
const minute = 60_000;

describe("Retry-After", () => {
	test("delta-seconds and HTTP-dates are honoured", () => {
		expect(retryAfterMs("90", now)).toBe(90_000);
		expect(retryAfterMs("1", now)).toBe(1000);
		expect(retryAfterMs("Thu, 10 Dec 2026 12:02:00 GMT", now)).toBe(120_000);
		// The obsolete RFC 850 and asctime forms are HTTP-dates too.
		expect(retryAfterMs("Thursday, 10-Dec-26 12:00:30 GMT", now)).toBe(30_000);
		expect(retryAfterMs("Thu Dec 10 12:00:45 2026", now)).toBe(45_000);
	});

	test("invalid, past, zero and oversized values count as absent", () => {
		for (const value of [
			null,
			"",
			"0",
			"-5",
			"1.5",
			" 30",
			"30 ",
			"soon",
			"2026-12-10T12:05:00Z",
			"Thu, 10 Dec 2026 11:59:00 GMT",
			"Thu, 10 Dec 2026 12:00:00 GMT",
			"Thu, 32 Dec 2026 12:00:00 GMT",
			"Thu, 10 Dec 2026 12:02:00 PST",
			"9".repeat(65),
		])
			expect(retryAfterMs(value, now)).toBeNull();
	});
});

describe("bounds", () => {
	test("four bounds per attempt, with the tail and the ceiling", () => {
		const small = uploadBounds("poyo", 1_000_000);
		expect(small.connectMs).toBe(30_000);
		expect(small.stallMs).toBe(90_000);
		// tail = min(size, 8 MiB) ÷ 33 kB/s
		expect(small.receiptMs).toBe(120_000 + Math.ceil((1_000_000 / 33_000) * 1000));
		expect(small.ceilingMs).toBe(5 * minute + 30_000);
		expect(uploadBounds("toapis", 1_000_000)).toMatchObject({
			stallMs: 120_000,
			receiptMs: 300_000 + Math.ceil((1_000_000 / 33_000) * 1000),
		});
		expect(uploadBounds("toapis", 10_000_000).ceilingMs).toBe(10 * minute);
		expect(uploadBounds("toapis", 30_000_000).ceilingMs).toBe(20 * minute);
		expect(uploadBounds("toapis", 100_000_000).ceilingMs).toBe(55 * minute);
		expect(uploadBounds("toapis", 500_000_000).ceilingMs).toBe(60 * minute);
		// The tail stops growing at 8 MiB: about 254 s.
		const tail = uploadBounds("poyo", 30_000_000).receiptMs - 120_000;
		expect(tail).toBe(Math.ceil(((8 * 1024 * 1024) / 33_000) * 1000));
		expect(Math.round(tail / 1000)).toBe(254);
	});

	test("Bun's idle timer always outlasts Siluet's own bounds", () => {
		for (const size of [1, 1_000_000, 8 * 1024 * 1024, 30_000_000, 500_000_000])
			for (const provider of ["poyo", "toapis"] as const) {
				const bounds = uploadBounds(provider, size);
				expect(bounds.idleMs).toBe(bounds.ceilingMs + 60_000);
				for (const bound of [bounds.connectMs, bounds.stallMs, bounds.receiptMs])
					expect(bound).toBeLessThan(bounds.idleMs);
			}
	});
});

test("backoff doubles from 2 s with jitter in [0.5, 1] and caps at 60 s", () => {
	expect([1, 2, 3, 4, 5].map((n) => backoffMs(n, () => 0))).toEqual([
		1000, 2000, 4000, 8000, 16_000,
	]);
	expect([1, 2, 3, 4, 5].map((n) => backoffMs(n, () => 0.999_999))).toEqual([
		2000, 4000, 8000, 16_000, 32_000,
	]);
	expect(backoffMs(9, () => 1)).toBe(60_000);
});

describe("holds", () => {
	const headers = (values: Record<string, string>) => new Headers(values);
	test("a Poyo.ai 429 holds max(60 s, a valid Retry-After)", () => {
		const hold = (retryAfter?: string) =>
			uploadHold(
				"poyo",
				{
					status: 429,
					reason: "throttled",
					headers: headers(retryAfter ? { "retry-after": retryAfter } : {}),
				},
				now,
			);
		expect(hold()).toEqual({ until: now + minute, retryAfterMs: null, throttled: false });
		expect(hold("10")).toEqual({ until: now + minute, retryAfterMs: 10_000, throttled: false });
		expect(hold("90")).toEqual({ until: now + 90_000, retryAfterMs: 90_000, throttled: false });
		expect(hold("nonsense").until).toBe(now + minute);
		// A business 429 inside the envelope on HTTP 200 is a Poyo.ai 429 too.
		expect(
			uploadHold("poyo", { status: 200, reason: "throttled", headers: headers({}) }, now).until,
		).toBe(now + minute);
	});

	test("a Retry-After holds either provider, capped at 1 hour, and over 10 minutes stops the job", () => {
		const response = (value: string) => ({
			status: 503,
			reason: "http-5xx" as const,
			headers: headers({ "retry-after": value }),
		});
		expect(uploadHold("toapis", response("30"), now)).toEqual({
			until: now + 30_000,
			retryAfterMs: 30_000,
			throttled: false,
		});
		expect(uploadHold("toapis", response("600"), now).throttled).toBeFalse();
		expect(uploadHold("toapis", response("601"), now)).toEqual({
			until: now + 601_000,
			retryAfterMs: 601_000,
			throttled: true,
		});
		expect(uploadHold("poyo", response("86400"), now)).toEqual({
			until: now + 60 * minute,
			retryAfterMs: 86_400_000,
			throttled: true,
		});
		// A well-formed delay too large for a safe integer still holds, at the cap.
		expect(uploadHold("toapis", response("9".repeat(64)), now)).toEqual({
			until: now + 60 * minute,
			retryAfterMs: 2 ** 31 - 1,
			throttled: true,
		});
		expect(
			uploadHold("toapis", { status: 500, reason: "http-5xx", headers: headers({}) }, now),
		).toEqual({
			until: null,
			retryAfterMs: null,
			throttled: false,
		});
	});

	test("only a depleted ToAPIs bucket with a ten-digit reset holds, capped at 10 minutes", () => {
		const limited = (remaining: string, reset: string) =>
			uploadHold(
				"toapis",
				{
					status: 429,
					reason: "throttled",
					headers: headers({ "x-ratelimit-remaining": remaining, "x-ratelimit-reset": reset }),
				},
				now,
			).until;
		const seconds = (ms: number) => String(Math.floor(ms / 1000));
		expect(limited("0", seconds(now + 45_000))).toBe(Math.floor((now + 45_000) / 1000) * 1000);
		expect(limited("0", seconds(now + 3 * 60 * minute))).toBe(now + 10 * minute);
		expect(limited("1", seconds(now + 45_000))).toBeNull();
		expect(limited("0", "45")).toBeNull();
		// A Poyo.ai response's rate-limit headers are not interpreted.
		expect(
			uploadHold(
				"poyo",
				{
					status: 500,
					reason: "http-5xx",
					headers: headers({
						"x-ratelimit-remaining": "0",
						"x-ratelimit-reset": seconds(now + 45_000),
					}),
				},
				now,
			).until,
		).toBeNull();
	});
});

test("transport failures route to rows 1–5 and 12", () => {
	expect(transportOutcome("dns", true, false)).toEqual({
		kind: "unknown",
		row: 2,
		retry: true,
		reason: "dns",
		sent: false,
	});
	expect(transportOutcome("connect", true, false)).toMatchObject({
		row: 3,
		retry: true,
		sent: false,
	});
	expect(transportOutcome("connect", false, false)).toEqual({
		kind: "unknown",
		row: 3,
		retry: true,
		reason: "connect",
	});
	for (const failure of ["stall", "receipt", "ceiling"] as const)
		expect(transportOutcome(failure, false, failure === "receipt")).toEqual({
			kind: "unknown",
			row: 4,
			retry: true,
			reason: failure,
		});
	expect(transportOutcome("reset", false, false)).toMatchObject({ row: 4, reason: "reset" });
	expect(transportOutcome("reset", false, true)).toMatchObject({
		row: 5,
		retry: true,
		reason: "acknowledgement",
	});
	expect(transportOutcome("policy", false, true)).toMatchObject({ row: 1, retry: false });
	expect(transportOutcome("shutdown", false, true)).toMatchObject({ row: 12, retry: false });
	expect(transportOutcome("shutdown", true, false)).toMatchObject({ row: 12, sent: false });
});
