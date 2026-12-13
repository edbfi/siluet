import { expect, test } from "bun:test";
import { validDerivedBody } from "../../src/lib/server/services/queue/derived";
import { derivedWording } from "../../src/lib/shared/image-studio/catalog-review";
import {
	createDerivedDraft,
	validateDerivedDraft,
} from "../../src/lib/shared/image-studio/derived";
import { createImageReview } from "../../src/lib/shared/image-studio/review";
import { buildToapisDerivedTemplate } from "../../src/lib/shared/image-studio/toapis-derived";
import { queueRowFor } from "../../src/lib/shared/media-catalog/image-queue";
import { validateBody } from "../../src/lib/shared/media-catalog/schema";
import { toapisAdmittedPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import { toapisRules } from "../../src/lib/shared/media-catalog/toapis/rules";
import { toapisQueueRows, toapisSchemas } from "./toapis-derive";

const wire = "metadata.optimize_prompt_options";
const rows = toapisQueueRows().filter((row) => row.fields.some((field) => field.wire === wire));

test("only thirteen Seedream operations offer prompt optimization", () => {
	const ordinary = ["text-to-image", "reference-image-edit"];
	expect(rows.map(({ key }) => [key.model, key.operation]).sort()).toEqual(
		[
			...["doubao-seedream-4-5", "doubao-seedream-5-0", "doubao-seedream-5-0-lite"].flatMap(
				(model) => [...ordinary, "sequential-image-set"].map((op) => [model, op]),
			),
			...["doubao-seedream-5-0-pro", "doubao-seedream-5-0-pro-global"].flatMap((model) =>
				ordinary.map((op) => [model, op]),
			),
		].sort(),
	);
});

for (const row of rows)
	test(`${row.key.model} ${row.key.operation} binds only a closed Standard object`, () => {
		const { key } = row;
		const page = toapisAdmittedPages.find((page) => page.models.includes(key.model));
		if (!page) throw new Error("Missing Seedream descriptor.");
		const schemas = toapisSchemas(row, page);
		const draft = createDerivedDraft(row, "A lantern in a meadow");
		const ref = {
			kind: "url" as const,
			url: "https://media.example.com/private.png",
			hostname: "media.example.com",
		};
		if (row.references) draft.references = [{ kind: "url", url: ref.url }];
		const check = (options: Record<string, unknown>) =>
			validateDerivedDraft(row, { ...draft, options: { ...draft.options, ...options } });
		expect(draft.options).not.toHaveProperty([wire]);
		const build = (options: Record<string, unknown>) => {
			const verified = check(options);
			if (!verified.ok) throw new Error(JSON.stringify(verified.errors));
			const request = buildToapisDerivedTemplate(row, verified.draft);
			expect(validDerivedBody(key, schemas, request)).toBe(true);
			return request;
		};
		const omitted = build({});
		expect(omitted.body.metadata).not.toHaveProperty("optimize_prompt_options");
		const supplied = build({ [wire]: "standard" });
		const setting = { mode: "standard" };
		const offer = queueRowFor(key);
		if (!offer) throw new Error("Missing Seedream offer.");
		const wording = derivedWording(offer).samePath;
		expect(wording).toContain(page.markdownSha256.slice(0, 7));
		expect(wording).toContain("recording-provider fixtures");
		if (key.model !== "doubao-seedream-4-5" || key.operation !== "text-to-image") {
			expect(wording).toContain("doubao-seedream-4-5 text-to-image");
			expect(wording).toContain(
				key.operation === "sequential-image-set" ? "doubao-seedream-4-0" : "minimax-h3-image",
			);
			expect(wording).toContain("This operation was not tested individually.");
		}
		expect<unknown>(supplied.body).toEqual({
			...omitted.body,
			metadata: { ...omitted.body.metadata, optimize_prompt_options: setting },
		});
		if (key.operation === "sequential-image-set")
			expect(supplied.body).toMatchObject({
				n: 2,
				metadata: {
					sequential_image_generation: "auto",
					sequential_image_generation_options: { max_images: 2 },
				},
			});
		const review = createImageReview(
			{
				provider: "toapis",
				operation: row.references ? "edit" : "generate",
				references: row.references ? [ref] : [],
			},
			supplied,
		);
		expect(review.outgoing.body).toMatchObject({ metadata: { optimize_prompt_options: setting } });
		expect(JSON.stringify(review.outgoing)).not.toContain("private.png");
		for (const value of ["fast", "Standard", {}, setting, null, 1, true, ["standard"]])
			expect(check({ [wire]: value }).ok).toBe(false);
		for (const alias of ["optimize_prompt_options", `${wire}.mode`, "metadata.mode"])
			expect(check({ [alias]: "standard" }).ok).toBe(false);
		const metadata = supplied.body.metadata ?? {};
		for (const value of [
			"standard",
			null,
			[],
			{},
			{ mode: "fast" },
			{ mode: 1 },
			{ mode: ["standard"] },
			{ mode: "standard", extra: true },
		])
			expect(
				validateBody(
					schemas.metadata,
					{ ...metadata, optimize_prompt_options: value },
					toapisRules,
					key,
				),
			).not.toEqual([]);
		const stale = {
			...schemas.metadata,
			catalog: { ...schemas.metadata.catalog, sha256: "f".repeat(64) },
		};
		expect(validateBody(stale, metadata, toapisRules, key)).not.toEqual([]);
		for (const target of [
			{ ...key, model: "doubao-seedream-4-0" },
			{ ...key, operation: "image-layer-decomposition" },
		])
			expect(validateBody(schemas.metadata, metadata, toapisRules, target)).not.toEqual([]);
	});
