import { expect, test } from "bun:test";
import { reviewGuidance } from "#lib/shared/image-studio/catalog-review.ts";
import { imageReviewFiltering } from "#lib/shared/image-studio/review-filtering.ts";
import { decodeProjection } from "#lib/shared/media-catalog/decode-projection.ts";
import {
	poyoImageComposer,
	queueRows,
	toapisImageComposer,
} from "#lib/shared/media-catalog/image-queue.ts";
import { expandImageComposer } from "#lib/shared/media-catalog/image-queue-row.ts";
import { releasedImageOperations } from "#lib/shared/media-catalog/registry.ts";
import { load } from "./+page.server";

test("Image Studio loads key refusals and expands its packed composer projections", async () => {
	const asked: string[] = [];
	const locals = {
		studio: {
			providers: { imageAvailability: async () => ({ eligibleProviders: ["poyo"] }) },
			cleaning: { read: async () => "remove" },
			refusals: {
				current: async (provider: string) => {
					asked.push(provider);
					return [{ model: "flux-dev", refusedAt: 1_799_000_000_000 }];
				},
			},
		},
	};
	const data = await load({ locals, url: new URL("http://localhost/image") } as never);
	if (!data) throw new Error("Missing Image Studio page data.");
	expect(asked).toEqual(["poyo"]);
	expect(data.refusals).toEqual([{ model: "flux-dev", refusedAt: 1_799_000_000_000 }]);
	expect(data.eligibleProviders).toEqual(["poyo"]);
	expect(data).not.toHaveProperty("poyoImageComposer");
	expect(data).not.toHaveProperty("toapisImageComposer");
	const decoded = await decodeProjection(data.imageComposer);
	expect(JSON.stringify(decoded.poyoImageComposer)).toBe(JSON.stringify(poyoImageComposer));
	expect(JSON.stringify(decoded.toapisImageComposer)).toBe(JSON.stringify(toapisImageComposer));
	const { rows, guidanceFor, filteringFor } = expandImageComposer(decoded);
	// Released operations reuse the registry order. Only their D4 table indices are sent.
	expect(decoded).not.toHaveProperty("filtering");
	expect(decoded).not.toHaveProperty("releasedFiltering");
	const { columns, tables, rows: notes } = decoded.guidance;
	expect(columns[0]).toBe("filtering");
	expect(notes.slice(rows.length)).toEqual(
		releasedImageOperations.map(({ key }) => [tables.filtering.indexOf(filteringFor(key))]),
	);
	expect(new Set(tables.filtering.map((value: unknown) => JSON.stringify(value))).size).toBe(
		tables.filtering.length,
	);
	expect(JSON.stringify(rows)).toBe(JSON.stringify(queueRows));

	// A change of projection order must never show another operation's signed disclosure.
	for (const row of queueRows) {
		const guidance = reviewGuidance(row);
		expect(guidanceFor(row.key)).toStrictEqual(guidance);
		expect(filteringFor(row.key)).toStrictEqual(
			imageReviewFiltering(row.d4, row.key.provider, guidance.d4),
		);
	}
	for (const { key, evidence } of releasedImageOperations)
		expect(filteringFor(key)).toStrictEqual(imageReviewFiltering(evidence, key.provider));
	expect(() => filteringFor({ ...queueRows[0].key, model: "unknown" })).toThrow(
		"Missing Image Review filtering",
	);
	for (const guidance of [
		{ ...decoded.guidance, rows: notes.slice(0, -1) },
		{ ...decoded.guidance, tables: { ...tables, filtering: [] } },
	])
		expect(() => expandImageComposer({ ...decoded, guidance })).toThrow(
			"Incomplete Image Review guidance",
		);
});
