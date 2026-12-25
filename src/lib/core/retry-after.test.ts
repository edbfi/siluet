import { expect, test } from "bun:test";
import { retryAfterMs } from "./retry-after";

const now = Date.UTC(2026, 0, 2, 3, 4, 5);

test.each([
	["30", 30_000],
	["Fri, 02 Jan 2026 03:04:35 GMT", 30_000],
	["Friday, 02-Jan-26 03:04:35 GMT", 30_000],
	["Fri Jan  2 03:04:35 2026", 30_000],
	["99999999999", 2 ** 31 - 1],
] as const)("%s is a wait", (value, ms) => {
	expect(retryAfterMs(value, now)).toBe(ms);
});

test.each([
	null,
	"",
	"0",
	"-5",
	"1.5",
	"soon",
	"Fri, 02 Jan 2026 03:04:05 GMT",
	"Tue, 31 Feb 2026 00:00:00 GMT",
	"9".repeat(65),
])("%p is no wait", (value) => {
	expect(retryAfterMs(value, now)).toBeNull();
});
