import { describe, expect, test } from "bun:test";
import { frameBounds } from "../../src/lib/shared/video-studio/frames";
import { deriveRows } from "./derive";
import { holds } from "./holds";
import { vendorFrameReviews } from "./vendor-frame-reviews";

const rows = deriveRows();

describe("vendor frame reviews that bound nothing", () => {
	test("each page is Kling's own Markdown, read once at a digest", () => {
		const urls = vendorFrameReviews.map(({ url }) => url);
		expect(new Set(urls).size).toBe(urls.length);
		for (const { url, sha256, accessedAt, finding } of vendorFrameReviews) {
			expect(url).toStartWith("https://kling.ai/document-api/");
			expect(url).toEndWith(".md");
			expect(sha256).toMatch(/^[0-9a-f]{64}$/);
			expect(accessedAt).toBe("2026-12-10");
			expect(finding.length).toBeGreaterThan(0);
		}
	});

	test("every key a review names is still frame-held, so binding one needs the review read again", () => {
		for (const { url, keys } of vendorFrameReviews)
			for (const { model, operations } of keys) {
				const row = rows.find((candidate) => candidate.model === model);
				if (!row) throw new Error(`${url}: no row ${model}`);
				for (const operation of operations) {
					expect(row.operations).toContain(operation);
					expect({ model, operation, frame: holds(row, operation).frame }).toEqual({
						model,
						operation,
						frame: expect.any(String),
					});
				}
			}
	});

	test("the reviews cover the 26 Poyo.ai Kling keys held on frames, each once", () => {
		const keys = vendorFrameReviews.flatMap(({ keys }) =>
			keys.flatMap(({ model, operations }) =>
				operations.map((operation) => `${model} ${operation}`),
			),
		);
		expect(keys).toHaveLength(26);
		expect(new Set(keys).size).toBe(26);
		const held = rows
			.filter(
				(row) =>
					row.media === "video" &&
					/^kling-(2\.1|2\.5-turbo-pro|2\.6|3\.0|3\.0-turbo|o3)(\/|$)/.test(row.model),
			)
			.flatMap((row) =>
				row.operations
					.filter((operation) => holds(row, operation).frame)
					.map((operation) => `${row.model} ${operation}`),
			);
		expect(keys.toSorted()).toEqual(held.toSorted());
	});

	test("a reviewed page bounds no frame", () => {
		const bound = new Set(frameBounds.flatMap(({ sources }) => sources.map(({ url }) => url)));
		for (const { url } of vendorFrameReviews) expect(bound.has(url)).toBe(false);
	});
});
