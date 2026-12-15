import { expect, test } from "bun:test";
import { derivedWording, reviewGuidance } from "#lib/shared/image-studio/catalog-review.ts";
import { createDerivedDraft, optionalHelp } from "#lib/shared/image-studio/derived.ts";
import { draftWording } from "#lib/shared/image-studio/derived-review.ts";
import { imageReviewFiltering } from "#lib/shared/image-studio/review-filtering.ts";
import { decodeProjection } from "#lib/shared/media-catalog/decode-projection.ts";
import { imagesField } from "#lib/shared/media-catalog/image-counts.ts";
import {
	poyoImageComposer,
	queueRows,
	toapisImageComposer,
} from "#lib/shared/media-catalog/image-queue.ts";
import {
	expandImageComposer,
	imageQueueRowFor,
} from "#lib/shared/media-catalog/image-queue-row.ts";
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
		const packed = guidanceFor(row.key);
		expect(packed).toStrictEqual(guidance);
		for (const field of row.fields)
			if (field.optional || field.kind === "free-text")
				expect(packed.help[field.wire]).toBe(optionalHelp(field));
		const count = imagesField(row);
		if (count?.max) {
			const current = imageQueueRowFor(rows, row.key);
			if (!current) throw new Error("Missing Images row.");
			const draft = createDerivedDraft(current);
			for (const n of [2, count.max, count.max + 1, 1]) {
				const options = { ...draft.options, n };
				const offline = draftWording(packed, current, options);
				expect(offline).toStrictEqual(derivedWording(current, options));
				expect(offline.images?.length).toBe(n >= 2 && n <= count.max ? 4 : undefined);
			}
		}
		expect(filteringFor(row.key)).toStrictEqual(
			imageReviewFiltering(row.d4, row.key.provider, guidance.d4),
		);
	}
	const candidate = rows.find((row) => (imagesField(row)?.max ?? 0) >= 2);
	const set = candidate && imageQueueRowFor(rows, candidate.key);
	if (!set) throw new Error("Missing image set row.");
	expect(() => draftWording({ ...guidanceFor(set.key), setOrder: [] }, set, { n: 2 })).toThrow(
		"Missing image set terms",
	);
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
