import { expect, test } from "bun:test";
import { shortJobId } from "../../../shared/jobs/short-id";
import { isSharedOriginal, sharedReviewId } from "./review-signature";

test("shared IDs use the server millisecond and fresh random suffixes", () => {
	const now = 0x01a3185c5000;
	const first = sharedReviewId(now);
	const second = sharedReviewId(now);
	for (const id of [first, second]) {
		expect(id).toMatch(/^01a3185c-5000-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(isSharedOriginal(id)).toBe(true);
		expect(shortJobId(id)).toBe(id.slice(-8));
	}
	expect(first).not.toBe(second);
});

test("shared IDs never truncate or wrap the 48-bit timestamp", () => {
	expect(sharedReviewId(0)).toStartWith("00000000-0000-7");
	expect(sharedReviewId(0xffffffffffff)).toStartWith("ffffffff-ffff-7");
	for (const time of [-1, 0.5, 0x1000000000000, NaN])
		expect(() => sharedReviewId(time)).toThrow(RangeError);
});
