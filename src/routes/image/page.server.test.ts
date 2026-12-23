import { expect, test } from "bun:test";
import { wanRows, wanSizes } from "#lib/server/providers/poyo/wan-image-sets.fixture.ts";
import { prepareImageComposer } from "#lib/server/services/image-studio/composer.ts";
import { derivedWording, reviewGuidance } from "#lib/shared/image-studio/catalog-review.ts";
import {
	checkImageFields,
	createDerivedDraft,
	optionalHelp,
	validateDerivedDraft,
} from "#lib/shared/image-studio/derived.ts";
import { draftWording } from "#lib/shared/image-studio/derived-review.ts";
import { imageReviewFiltering } from "#lib/shared/image-studio/review-filtering.ts";
import { seedreamChoices } from "#lib/shared/image-studio/seedream.ts";
import { seedreamEligibilityNote } from "#lib/shared/image-studio/seedream-options.ts";
import { zImageDisclosure } from "#lib/shared/image-studio/z-image.ts";
import { decodeProjection } from "#lib/shared/media-catalog/decode-projection.ts";
import { imageCountFor, imagesField } from "#lib/shared/media-catalog/image-counts.ts";
import * as imageQueue from "#lib/shared/media-catalog/image-queue.ts";
import {
	expandImageComposer,
	imageQueueRowFor,
} from "#lib/shared/media-catalog/image-queue-row.ts";
import { releasedImageOperations } from "#lib/shared/media-catalog/registry.ts";
import {
	estimateCatalogPrice,
	estimateDerivedPrice,
} from "#lib/shared/pricing/derived-estimate.ts";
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
	expect(data.seedreamChoices).toEqual(seedreamChoices);
	expect(data.refusals).toEqual([{ model: "flux-dev", refusedAt: 1_799_000_000_000 }]);
	expect(data.eligibleProviders).toEqual(["poyo"]);
	expect(data).not.toHaveProperty("poyoImageComposer");
	expect(data).not.toHaveProperty("toapisImageComposer");
	const decoded = await decodeProjection(data.imageComposer);
	const { poyoImageComposer, queueRows, toapisImageComposer } = imageQueue;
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
	// An older projection may have reference help but no signed disclosures.
	const older = structuredClone(decoded.guidance);
	for (const reference of older.tables.reference) delete reference.disclosure;
	for (const guidance of [
		older,
		{ ...decoded.guidance, rows: notes.slice(0, -1) },
		{ ...decoded.guidance, tables: { ...tables, filtering: [] } },
		{ ...decoded.guidance, tables: { ...tables, imageCount: [] } },
		{ ...decoded.guidance, tables: { ...tables, reference: [] } },
	])
		expect(() => expandImageComposer({ ...decoded, guidance })).toThrow(
			"Incomplete Image Review guidance",
		);
});

test("packed Wan Review shows only the selected dimensions for singles and sets", async () => {
	const { imageComposer } = prepareImageComposer(imageQueue);
	const { rows, guidanceFor } = expandImageComposer(await decodeProjection(imageComposer));
	for (const { key } of wanRows) {
		const row = imageQueueRowFor(rows, key);
		if (!row) throw new Error(key.model);
		const packed = guidanceFor(key);
		expect(JSON.stringify(packed)).not.toContain("when no size is sent");
		const references = row.references ? 1 : 0;
		for (const size of wanSizes) {
			const pixels = size.replace("x", " × ");
			for (const n of [1, 2, 3, 4]) {
				const options = { n, size };
				const offline = draftWording(packed, row, options, references);
				expect(offline).toStrictEqual(derivedWording(row, options, references));
				if (n === 1) expect(offline.gallery).toStartWith(`Selected size: ${pixels}. `);
				else expect(offline.images?.[1]).toBe(`Expected size of each image: ${pixels}.`);
			}
		}
	}
});

test("the packed composer checks the same draft fields and count limits as Queue", async () => {
	const { imageComposer } = prepareImageComposer(imageQueue);
	const { rows, guidanceFor } = expandImageComposer(await decodeProjection(imageComposer));
	for (const row of rows) {
		const admission = imageCountFor(row.key);
		const { imageCount } = guidanceFor(row.key);
		const current = imageQueueRowFor(rows, row.key);
		if (!current) throw new Error("Missing composer row.");
		const draft = createDerivedDraft(current, "A quiet harbor at dusk");
		if (row.references)
			draft.references = Array.from({ length: row.references.max }, (_, i) => ({
				kind: "url",
				url: `https://example.com/image-${i}.png`,
			}));
		expect(checkImageFields(current, draft, imageCount)).toStrictEqual(
			validateDerivedDraft(current, draft),
		);
		if (!admission) {
			expect(imageCount).toBeUndefined();
			continue;
		}
		const { key: _key, order: _order, ...rule } = admission;
		expect(imageCount).toStrictEqual(rule);
		for (const n of [undefined, rule.max, rule.max + 1]) {
			const options = { ...draft.options };
			if (n === undefined) delete options.n;
			else options.n = n;
			const input = { ...draft, options };
			expect(checkImageFields(current, input, imageCount)).toStrictEqual(
				validateDerivedDraft(current, input),
			);
			expect(estimateCatalogPrice({}, current, options, 0, imageCount)).toStrictEqual(
				estimateDerivedPrice({}, current, options, 0),
			);
		}
	}
});

test("packed Seedream search notes follow the operation, references and current choice", async () => {
	const { imageComposer } = prepareImageComposer(imageQueue);
	const { rows, guidanceFor } = expandImageComposer(await decodeProjection(imageComposer));
	for (const { key } of rows) {
		const packed = guidanceFor(key);
		if (key.provider !== "toapis" || key.model !== "doubao-seedream-5-0") {
			expect(packed.search).toBeUndefined();
			continue;
		}
		expect(packed.search?.price).toContain("whether it will include citations");
		const row = imageQueueRowFor(rows, key);
		if (!row) throw new Error(key.model);
		for (const references of [1, 0]) {
			const options = { "metadata.tools": "web_search" };
			const shown = draftWording(packed, row, options, references);
			expect(shown).toStrictEqual(derivedWording(row, options, references));
			expect(shown.priceNotes?.at(-1)).toContain("You requested web search.");
			if (key.operation === "text-to-image") expect(shown.samePath).toBe(packed.samePath);
			else {
				const mode = key.operation === "reference-image-edit" ? "edits" : "image sets";
				expect(shown.samePath).toContain(`Search for ${mode} is unverified.`);
				expect(shown.samePath.includes("including any uploaded files")).toBe(!!references);
			}
			const cleared = draftWording(packed, row, {}, references);
			expect(cleared.samePath).toBe(packed.samePath);
			expect(cleared.priceNotes?.join(" ") ?? "").not.toContain("You requested web search.");
		}
	}
});

test("packed reference guidance keeps file formats, optional ranges and guide roles distinct", async () => {
	const { imageComposer } = prepareImageComposer(imageQueue);
	const catalog = expandImageComposer(await decodeProjection(imageComposer));
	expect(catalog.seedreamRequirement).toBe(
		"Queue requires 1–10 public image URLs or local JPEG and PNG files. Other formats stay available for offline Review.",
	);
	for (const { key, references, guides } of catalog.rows) {
		const note = catalog.guidanceFor(key).reference;
		if (!references) {
			expect(note).toBeUndefined();
			continue;
		}
		if (key.operation === "localized-mask-image-edit") {
			expect(note?.disclosure[0]).toContain("Keep the source, mask and guides reachable");
			expect(note?.intro).toContain("one source image, one mask and up to three guides");
			expect(note?.sourceIntro).toContain("public link");
			expect(note?.guideHelp).toContain("public image links");
			expect(note?.limit).toContain("whole image");
			expect(JSON.stringify(note)).not.toMatch(/local file|upload|cleans/i);
		} else if (guides) {
			expect(note?.intro).toStartWith("Queue supports");
			expect(note?.sourceIntro).toBe(
				"Queue edits one source image: a public image URL or a local JPEG or PNG file",
			);
			expect(note?.guideHelp).toContain("10 files Poyo.ai uploads");
			if (guides.role) expect(note?.guideHelp).toStartWith(guides.role);
		} else {
			expect(note?.guideHelp).toBeUndefined();
			expect(note?.intro.includes("single-frame GIF")).toBe(key.model === "bria-rmbg-3.0");
			expect(!!note?.webp).toBe(key.model === "qwen-image-3.0");
			if (!references.max) {
				expect(note?.intro).toMatch(
					/^Elements are optional\..* Queue takes element views as public image URLs/,
				);
				expect(note?.elementRules).toStartWith("Siluet infers that elements work here");
				expect(note?.elementRules).not.toContain("images and elements combined");
			} else if (!references.min) {
				expect(note?.intro).toStartWith(
					`Queue supports up to ${references.max} references in order`,
				);
				expect(note?.requirement).toStartWith(`Queue takes up to ${references.max} references`);
			}
		}
	}
});

test("Image Review packs its offline disclosures and leaves missing terms unavailable", async () => {
	const data = await decodeProjection(prepareImageComposer(imageQueue).imageComposer);
	const { review } = expandImageComposer(data);
	expect(review.zImage.generate).toEqual(zImageDisclosure("generate"));
	expect(review.zImage.edit).toEqual(zImageDisclosure("edit"));
	expect(review.eligibility).toBe(seedreamEligibilityNote);
	expect(review.localCopy.kept).toContain("an embedded ICC color profile");
	expect(review.consent.batch).toContain("authorized retries");
	expect(review.attempts.edit).toContain("and full ordered reference URLs");
	expect(review.attempts.generate).not.toContain("reference URLs");
	const { poyo, toapis, offline } = review.seedream.files;
	expect(poyo.cleaned).toContain("Siluet cleans before upload.");
	expect(poyo.original).toContain("Siluet checks and sends unchanged before upload.");
	for (const mode of ["cleaned", "original"] as const) {
		expect(poyo[mode]).toContain("WebP up to 10 MB");
		expect(toapis[mode]).toContain("WebP or GIF up to 30 MB");
		expect(offline[mode]).toStartWith("Queue needs a connected provider.");
	}
	expect(offline.cleaned).toContain("cleans a local copy of each");
	expect(offline.original).toContain("checks each");
	const { fields } = data.review;
	for (const incomplete of [
		undefined,
		{ ...data.review, confirm: undefined },
		{ ...data.review, sourcePreview: undefined },
		{ ...data.review, fields: undefined },
		{ ...data.review, fields: { ...fields, operations: undefined } },
		{ ...data.review, fields: { ...fields, search: undefined } },
		{ ...data.review, fields: { ...fields, prompt: undefined } },
		{ ...data.review, fields: { ...fields, prompt: { generate: fields.prompt.generate } } },
		{ ...data.review, fields: { ...fields, prompt: { edit: fields.prompt.edit } } },
	])
		expect(() => expandImageComposer({ ...data, review: incomplete })).toThrow(
			"Incomplete Image Review guidance.",
		);
});
