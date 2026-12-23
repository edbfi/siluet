import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ledger from "../../docs/media-catalog.v1.json";
import { validDerivedBody } from "../../src/lib/server/services/queue/derived";
import {
	createDerivedDraft,
	validateDerivedDraft,
} from "../../src/lib/shared/image-studio/derived";
import { slotPlaceholder } from "../../src/lib/shared/image-studio/file-edit";
import { createImageReview } from "../../src/lib/shared/image-studio/review";
import { buildToapisDerivedTemplate } from "../../src/lib/shared/image-studio/toapis-derived";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import {
	queueRows as composerRows,
	poyoQueueRows,
} from "../../src/lib/shared/media-catalog/image-queue";
import { largestOffered, tierField } from "../../src/lib/shared/media-catalog/largest-output";
import { poyoLayerRow } from "../../src/lib/shared/media-catalog/poyo-layer";
import { expandRows, type Tabulated } from "../../src/lib/shared/media-catalog/projection-tables";
import {
	expandQueueRows,
	type TabulatedQueue,
} from "../../src/lib/shared/media-catalog/queue-fields-projection";
import type { ToapisImageRow } from "../../src/lib/shared/media-catalog/queue-row";
import { validateBody } from "../../src/lib/shared/media-catalog/schema";
import type { AdmittedPage } from "../../src/lib/shared/media-catalog/toapis/descriptor";
import { toapisAdmittedPages } from "../../src/lib/shared/media-catalog/toapis/descriptors";
import { toapisRules } from "../../src/lib/shared/media-catalog/toapis/rules";
import {
	renderToapisContracts,
	renderToapisPicker,
	renderToapisQueue,
	renderToapisSchemas,
	toapisContractRow,
	toapisContractsPath,
	toapisPickerPath,
	toapisPickerRows,
	toapisQueuePath,
	toapisQueueRows,
	toapisRows,
	toapisSchemas,
	toapisSchemasPath,
} from "./toapis-derive";

test("the composer reads ToAPIs page rows between generated Poyo rows and Layerize", () => {
	expect(poyoQueueRows).toHaveLength(75);
	expect(composerRows).toEqual([...poyoQueueRows, ...displayRows(toapisQueueRows()), poyoLayerRow]);
});

test("the composer offers Muse Image 2 text and edits separately on both providers", () => {
	const muse = composerRows.filter(({ key }) => ["muse-image", "muse-image-2"].includes(key.model));
	expect(muse.map(({ key }) => [key.provider, key.model, key.operation])).toEqual([
		["poyo", "muse-image-2", "text-to-image"],
		["poyo", "muse-image-2", "reference-image-edit"],
		["toapis", "muse-image-2", "text-to-image"],
		["toapis", "muse-image-2", "reference-image-edit"],
	]);
});

test("only the exact documented global POST admits new text, edit and sequential rows", () => {
	const page = toapisAdmittedPages.find((page) => page.models.includes("doubao-seedream-5-0"));
	if (!page) throw new Error("Missing sequential guide");
	expect(toapisQueueRows([page]).map(({ key }) => key.operation)).toContain("sequential-image-set");
	for (const url of [
		"https://toapis.com/v1/images/generations",
		"https://api.toapis.com.example.org/v1/images/generations",
		"https://api.toapis.com/v1/images/generations/other",
	]) {
		const origin = { line: 5, quote: `**API:** POST ${url}` };
		expect(toapisQueueRows([{ ...page, origin }])).toEqual([]);
	}
});

test("both Qwen variants offer the optional 500-character negative prompt on text and edit", () => {
	const wire = "metadata.negative_prompt";
	const rows = toapisQueueRows();
	const offered = rows.filter((row) =>
		row.fields.some((field) => field.kind === "free-text" && field.wire === wire),
	);
	expect(offered.map(({ key }) => [key.model, key.operation])).toEqual([
		["qwen-image-3.0", "text-to-image"],
		["qwen-image-3.0-pro", "text-to-image"],
		["qwen-image-3.0", "reference-image-edit"],
		["qwen-image-3.0-pro", "reference-image-edit"],
	]);
	for (const row of offered) {
		const edit = row.key.operation === "reference-image-edit";
		const page = toapisAdmittedPages.find(({ models }) => models.includes(row.key.model));
		if (!page) throw new Error("Missing Qwen model guide");
		const schemas = toapisSchemas(row, page);
		const draft = createDerivedDraft(row, "A glass lamp at dawn");
		const reference = {
			kind: "url" as const,
			url: "https://media.example.com/lamp.png",
			hostname: "media.example.com",
		};
		if (edit) draft.references = [{ kind: "url", url: reference.url }];
		const requestFor = (value: string) => {
			const check = validateDerivedDraft(row, {
				...draft,
				options: { ...draft.options, [wire]: value },
			});
			if (!check.ok) throw new Error(JSON.stringify(check.errors));
			return buildToapisDerivedTemplate(row, check.draft);
		};
		expect(draft.options).not.toHaveProperty([wire]);
		for (const blank of ["", " \t\n "])
			expect(requestFor(blank).body.metadata).toEqual({ prompt_extend: true });
		const text = "𠮷".repeat(500);
		const request = requestFor(text);
		expect(
			validateDerivedDraft(row, {
				...draft,
				options: { ...draft.options, [wire]: text, "metadata.prompt_extend_mode": "agent" },
			}).ok,
		).toBe(!edit);
		expect(request.body.metadata).toEqual({ prompt_extend: true, negative_prompt: text });
		expect(request.body).not.toHaveProperty("negative_prompt");
		expect(validDerivedBody(row.key, schemas, request)).toBe(true);
		const privateUrl = "https://example.test/secret?token=private-qwen";
		const withUrl = requestFor(`  Avoid ${privateUrl}\nand blur.  `);
		const review = createImageReview(
			{
				provider: "toapis",
				operation: edit ? "edit" : "generate",
				references: edit ? [reference] : [],
			},
			withUrl,
		);
		expect(review.outgoing.body).toMatchObject({
			metadata: { negative_prompt: "  Avoid [URL hidden]\nand blur.  " },
		});
		expect(withUrl.body.metadata?.negative_prompt).toBe(`  Avoid ${privateUrl}\nand blur.  `);
		const tooLong = `${text}a`;
		expect(
			validateDerivedDraft(row, { ...draft, options: { ...draft.options, [wire]: tooLong } }),
		).toEqual({
			ok: false,
			errors: { [wire]: "Use up to 500 characters for negative prompt." },
		});
		expect(
			validateBody(
				schemas.metadata,
				{ prompt_extend: true, negative_prompt: tooLong },
				toapisRules,
				row.key,
			),
		).not.toEqual([]);
	}
});

test("Official image instructions accept one optional string independently of the prompt", () => {
	const wire = "metadata.systemInstruction";
	const rows = toapisQueueRows().filter((row) =>
		row.fields.some((field) => field.kind === "free-text" && field.wire === wire),
	);
	expect(rows.map(({ key }) => [key.model, key.operation])).toEqual([
		["gemini-nano-banana-2.1-official", "text-to-image"],
		["gemini-nano-banana-2.1-official", "reference-image-edit"],
	]);
	for (const row of rows) {
		const edit = row.key.operation === "reference-image-edit";
		const page = toapisAdmittedPages.find(({ models }) => models.includes(row.key.model));
		if (!page) throw new Error("Missing Official model guide");
		const schemas = toapisSchemas(row, page);
		const text = "𠮷".repeat(5000);
		const draft = createDerivedDraft(row, text);
		const reference = {
			kind: "url" as const,
			url: "https://media.example.com/lamp.png",
			hostname: "media.example.com",
		};
		if (edit) draft.references = [{ kind: "url", url: reference.url }];
		const validate = (value: string) =>
			validateDerivedDraft(row, {
				...draft,
				options: { ...draft.options, [wire]: value },
			});
		const requestFor = (value: string) => {
			const check = validate(value);
			if (!check.ok) throw new Error(JSON.stringify(check.errors));
			const request = buildToapisDerivedTemplate(row, check.draft);
			expect(validDerivedBody(row.key, schemas, request)).toBe(true);
			return request;
		};
		expect(draft.options).not.toHaveProperty([wire]);
		for (const blank of ["", " \t\n "])
			expect(requestFor(blank).body.metadata).not.toHaveProperty("systemInstruction");
		const request = requestFor(text);
		expect(request.body.prompt).toBe(text);
		expect(request.body.metadata?.systemInstruction).toBe(text);
		expect(request.body).not.toHaveProperty("previous_task_id");
		const tooLong = `${text}𠮷`;
		expect(validate(tooLong)).toEqual({
			ok: false,
			errors: { [wire]: "Use up to 5000 characters for system instruction." },
		});
		for (const value of [
			tooLong,
			{ parts: [{ text }] },
			{ parts: [{ inlineData: { data: "ab" } }] },
		])
			expect(
				validateBody(
					schemas.metadata,
					{ ...request.body.metadata, systemInstruction: value },
					toapisRules,
					row.key,
				),
			).not.toEqual([]);
		const instruction =
			"  Draw like https://example.test/secret?token=private-nano\nwith charcoal.  ";
		const withUrl = requestFor(instruction);
		const review = createImageReview(
			{
				provider: "toapis",
				operation: edit ? "edit" : "generate",
				references: edit ? [reference] : [],
			},
			withUrl,
		);
		expect(review.outgoing.body).toMatchObject({
			metadata: { systemInstruction: "  Draw like [URL hidden]\nwith charcoal.  " },
			...(edit && { image_urls: ["[remote URL hidden]"] }),
		});
		expect(withUrl.body.metadata?.systemInstruction).toBe(instruction);
	}
});

const displayRows = (rows: readonly ToapisImageRow[]) =>
	rows.map((row) => ({
		...row,
		page: { ...row.page, sha256: row.page.sha256.slice(0, 7) },
	}));

const committed = readFileSync(toapisPickerPath, "utf8");
const picker = toapisPickerRows();
const reason = (model: string) => picker.find((row) => row.model === model)?.reason;

test("the ToAPIs picker projection reproduces byte for byte and round-trips", () => {
	expect(renderToapisPicker()).toBe(committed);
	expect(`${canonicalJson(JSON.parse(committed))}\n`).toBe(committed);
	// The compact format of projection-tables.ts: media and provider are constant, so they are
	// shared; operations and reasons repeat, so they are tabled. No row queues before G10a-2.
	const file = JSON.parse(committed) as Tabulated;
	expect(file.shared).toEqual({ media: "image", provider: "toapis" });
	expect(Object.keys(file.tables ?? {}).sort()).toEqual(["operations", "queue", "reason"]);
	const expanded = expandRows(file);
	expect(expanded).toStrictEqual(picker);
	expect(JSON.stringify(expanded)).toBe(canonicalJson(picker));
	expect(
		picker
			.flatMap((row) => row.queue?.map((operation) => `${row.model} ${operation}`) ?? [])
			.sort(),
	).toEqual(
		toapisQueueRows()
			.map(({ key }) => `${key.model} ${key.operation}`)
			.sort(),
	);
});

test("the picker lists the 47 text-to-image IDs less released Seedream 5.5 and the two retired VIP IDs", () => {
	const textToImage = ledger.providers.toapis.rows
		.filter(
			(row) =>
				row.contract === "documented" &&
				(row.operations as readonly string[]).includes("text-to-image"),
		)
		.flatMap((row) => row.ids);
	expect(textToImage).toHaveLength(47);
	const left = [
		"doubao-seedream-5-5",
		"gemini-3-pro-image-preview-vip",
		"gemini-3.1-flash-image-preview-vip",
	];
	expect(picker.map((row) => row.model)).toEqual(textToImage.filter((id) => !left.includes(id)));
	expect(picker).toHaveLength(44);
	for (const row of picker) {
		const ledgerRow = ledger.providers.toapis.rows.find((entry) => entry.ids.includes(row.model));
		const queue = toapisQueueRows()
			.filter(({ key }) => key.model === row.model)
			.map(({ key }) => key.operation);
		expect(row).toEqual({
			provider: "toapis",
			model: row.model,
			media: "image",
			// A key the page shows is provider-unsupported is not listed.
			operations: (ledgerRow?.operations ?? []).filter(
				(operation) =>
					!(row.model === "doubao-seedream-5-0-pro" && operation === "sequential-image-set"),
			),
			...(queue.length && { queue }),
			reason: expect.any(String),
		});
		expect(row.reason.length).toBeLessThanOrEqual(80);
	}
});

test("each ToAPIs row's reason comes from its page's verdict, else its slice", () => {
	for (const model of ["gpt-4o-image", "gpt-image-2", "gpt-image-2-official", "gpt-image-2-vip"])
		expect(reason(model)).toBe("ToAPIs does not say where to check this image's status");
	for (const model of ["flux-kontext-max", "flux-kontext-pro"])
		expect(reason(model)).toBe("ToAPIs does not document that it returns one image");
	expect(reason("muse-image")).toContain("availability is unconfirmed");
	expect(reason("minimax-h3-image")).toBe("This operation is available only in Review");
	for (const model of ["gemini-nano-banana-3", "flux-2-pro", "gpt-image-2.5-flare"])
		expect(reason(model)).toBe("This operation is available only in Review");
});

describe("the typed ToAPIs rows (G10a T4)", () => {
	const rows = toapisQueueRows();
	const row = (model: string) =>
		rows.find((candidate) => candidate.key.model === model) as ToapisImageRow;
	const page = (model: string) =>
		toapisAdmittedPages.find((candidate) => candidate.models.includes(model)) as AdmittedPage;
	const prompt = "A lantern on a quiet canal";
	const draft = (model: string, options: Record<string, unknown> = {}) => {
		const start = createDerivedDraft(row(model), prompt);
		return { ...start, options: { ...start.options, ...options } };
	};
	const errors = (model: string, options: Record<string, unknown>) => {
		const checked = validateDerivedDraft(row(model), draft(model, options));
		return checked.ok ? [] : Object.keys(checked.errors).sort();
	};
	/** The body's two halves, validated against the row's two flat schemas and ToAPIs' rules. */
	const bodyErrors = (model: string, body: Record<string, unknown>) => {
		const schemas = toapisSchemas(row(model), page(model));
		const { metadata = {}, ...top } = body;
		const target = { model, operation: "text-to-image" };
		return [
			...validateBody(schemas.top, top, toapisRules, target),
			...validateBody(schemas.metadata, metadata as Record<string, unknown>, toapisRules, target),
		];
	};

	test.each(["text-to-image", "reference-image-edit"] as const)(
		"Muse Image 2 sends every preset and Auto at both tiers for %s",
		(operation) => {
			const model = "muse-image-2";
			const target = rows.find(({ key }) => key.model === model && key.operation === operation);
			if (!target) throw new Error(operation);
			const edit = operation === "reference-image-edit";
			const links = ["https://example.com/paper.png", "https://example.com/crane.png"];
			const start = createDerivedDraft(target, `  ${prompt}  `);
			expect(target).toMatchObject({
				prompt: { min: 1, max: 5000, documented: false },
				d4: { d4: "open-absent" },
				saveBound: { mode: "tier", statement: "gallery" },
			});
			expect(start.options).toEqual({ resolution: "2K", size: "1:1" });
			const schemas = toapisSchemas(target, page(model));
			for (const resolution of ["1K", "2K"])
				for (const size of [
					"auto",
					"1:1",
					"2:3",
					"3:2",
					"3:4",
					"4:3",
					"4:5",
					"5:4",
					"9:16",
					"16:9",
					"21:9",
				]) {
					const check = validateDerivedDraft(target, {
						...start,
						options: { resolution, size },
						...(edit && { references: links.map((url) => ({ kind: "url", url })) }),
					});
					if (!check.ok) throw new Error(JSON.stringify(check.errors));
					const request = buildToapisDerivedTemplate(target, check.draft);
					expect(JSON.stringify(request)).toBe(
						JSON.stringify({
							method: "POST",
							url: "https://api.toapis.com/v1/images/generations",
							body: {
								model,
								prompt,
								resolution,
								size,
								n: 1,
								disable_nsfw: false,
								...(edit && { image_urls: links }),
							},
						}),
					);
					expect(validDerivedBody(target.key, schemas, request)).toBe(true);
				}
		},
	);

	test.each(["text-to-image", "reference-image-edit"] as const)(
		"Muse Image 2 %s sends exact pixels without a resolution and refuses conflicting sizes",
		(operation) => {
			const model = "muse-image-2";
			const target = rows.find(({ key }) => key.model === model && key.operation === operation);
			if (!target) throw new Error(operation);
			const edit = operation === "reference-image-edit";
			const url = "https://example.com/paper.png";
			const start = {
				...createDerivedDraft(target, prompt),
				...(edit && { references: [{ kind: "url", url }] }),
			};
			const schemas = toapisSchemas(target, page(model));
			const request = (options: Record<string, unknown>) => ({
				method: "POST" as const,
				url: "https://api.toapis.com/v1/images/generations" as const,
				body: {
					model,
					prompt,
					...options,
					n: 1,
					disable_nsfw: false,
					...(edit && { image_urls: [url] }),
				},
			});
			const stale = {
				...schemas,
				top: { ...schemas.top, catalog: { ...schemas.top.catalog, sha256: "f".repeat(64) } },
			};
			expect(validDerivedBody(target.key, stale, request({ size: "759x645" }))).toBeFalse();
			for (const size of ["759x645", "1x16384", "16384x1", "5000x4000"]) {
				const check = validateDerivedDraft(target, { ...start, options: { size } });
				if (!check.ok) throw Error(JSON.stringify(check.errors));
				const actual = buildToapisDerivedTemplate(target, check.draft);
				expect(JSON.stringify(actual)).toBe(JSON.stringify(request({ size })));
				expect(validDerivedBody(target.key, schemas, actual)).toBeTrue();
			}
			for (const options of [
				{ size: "1:1" },
				{ size: "auto" },
				{ size: "759x645", resolution: "1K" },
				...["16385x1", "1x16385", "5001x4000", "0x3", "02x2", "1X1", "2x3 ", "2.5x3"].map(
					(size) => ({ size }),
				),
			]) {
				expect(validateDerivedDraft(target, { ...start, options }).ok).toBeFalse();
				expect(validDerivedBody(target.key, schemas, request(options))).toBeFalse();
			}
		},
	);

	test("Muse Image 2 applies the local prompt limit and refuses incomplete or extended bodies", () => {
		const model = "muse-image-2";
		const text = row(model);
		expect(validateDerivedDraft(text, { ...draft(model), references: [] }).ok).toBe(false);
		const limit = "𠮷".repeat(5000);
		expect(validateDerivedDraft(text, { ...draft(model), prompt: limit }).ok).toBe(true);
		for (const invalid of ["  ", `${limit}x`])
			expect(validateDerivedDraft(text, { ...draft(model), prompt: invalid }).ok).toBe(false);
		const body = { model, prompt, resolution: "2K", size: "1:1", n: 1, disable_nsfw: false };
		// The separate schemas cannot distinguish an empty metadata object from omission.
		expect(
			validDerivedBody(text.key, toapisSchemas(text, page(model)), {
				method: "POST",
				url: "https://api.toapis.com/v1/images/generations",
				body: { ...body, metadata: {} },
			}),
		).toBeFalse();
		const valid = (body: Record<string, unknown>) =>
			validDerivedBody(text.key, toapisSchemas(text, page(model)), {
				method: "POST",
				url: "https://api.toapis.com/v1/images/generations",
				body,
			} as Parameters<typeof validDerivedBody>[2]);
		for (const field of Object.keys(body))
			expect(
				valid(Object.fromEntries(Object.entries(body).filter(([wire]) => wire !== field))),
			).toBeFalse();
		for (const invalid of [
			{ size: "Auto" },
			{ resolution: "4K" },
			{ n: 2 },
			{ n: "1" },
			{ disable_nsfw: true },
			{ image_urls: [] },
			{ image_size: "2K" },
			{ aspect_ratio: "1:1" },
			{ reference_images: [] },
			{ quality: "high" },
			{ webhook: "hook" },
			{ callback_url: "callback" },
			{ client_business_id: "id" },
			{ metadata: { resolution: "2K" } },
		])
			expect(valid({ ...body, ...invalid })).toBeFalse();
	});

	test("Muse Image 2 binds reference order separately from the count", () => {
		const model = "muse-image-2";
		const edit = toapisRows().find(
			(row) => row.model === model && row.operations.includes("reference-image-edit"),
		);
		expect(edit?.references).toMatchObject({
			min: 1,
			max: 20,
			documentedMax: 20,
			order: { promised: true, quote: expect.stringContaining("@Image1") },
		});
		const target = rows.find(
			({ key }) => key.model === model && key.operation === "reference-image-edit",
		);
		if (!target) throw new Error("Missing Muse Image 2 edit row");
		const schemas = toapisSchemas(target, page(model));
		const accepts = (image_urls: string[]) =>
			validDerivedBody(target.key, schemas, {
				method: "POST",
				url: "https://api.toapis.com/v1/images/generations",
				body: {
					model,
					prompt,
					resolution: "2K",
					size: "1:1",
					n: 1,
					disable_nsfw: false,
					image_urls,
				},
			});
		const links = Array.from({ length: 21 }, (_, i) => `https://example.com/ref-${i}.png`);
		expect(accepts([slotPlaceholder(1)])).toBeTrue();
		for (const n of [1, 10, 11, 16, 17, 18, 19, 20]) expect(accepts(links.slice(0, n))).toBeTrue();
		for (const invalid of [
			[],
			links,
			[links[0], links[0]],
			[slotPlaceholder(2)],
			["file:///local.png"],
		])
			expect(accepts(invalid)).toBeFalse();
	});

	test("catalog:derive reproduces the queue, schema and contract files byte for byte", () => {
		expect(renderToapisQueue()).toBe(readFileSync(toapisQueuePath, "utf8"));
		expect(renderToapisSchemas()).toBe(readFileSync(toapisSchemasPath, "utf8"));
		expect(renderToapisContracts()).toBe(readFileSync(toapisContractsPath, "utf8"));
	});

	test("the queue projection round-trips, shares ToAPIs' route and carries only page digest prefixes", () => {
		const file = JSON.parse(readFileSync(toapisQueuePath, "utf8")) as TabulatedQueue;
		expect(file.fieldTable?.columns).toEqual(expect.arrayContaining(["wire", "kind"]));
		expect(file.shared).toEqual({
			key: { provider: "toapis", route: "POST /v1/images/generations" },
			page: {},
		});
		expect(Object.keys(file.tables ?? {}).sort()).toEqual(
			[
				"combinations",
				"count",
				"d4",
				"key.model",
				"key.operation",
				"page.accessed",
				"page.sha256",
				"prompt",
				"references",
				"saveBound",
			].sort(),
		);
		expect(file.columns).toContain("key.model");
		const expanded = expandQueueRows(file);
		expect(expanded).toStrictEqual(displayRows(rows));
		expect(JSON.stringify(expanded)).toBe(canonicalJson(displayRows(rows)));
		expect(rows).toHaveLength(67);
		expect(readFileSync(toapisQueuePath, "utf8")).not.toContain('"contract"');
		const contracts = JSON.parse(readFileSync(toapisContractsPath, "utf8"));
		expect(contracts.revision).toMatch(/^[0-9a-f]{64}$/);
		expect(Object.keys(contracts.rows).sort()).toEqual(
			rows.map(({ key }) => `${key.model} ${key.operation}`).sort(),
		);
		for (const digest of Object.values(contracts.rows)) expect(digest).toMatch(/^[0-9a-f]{64}$/);
		// The picker still round-trips, now beside the full descriptors.
		const picked = expandRows(JSON.parse(readFileSync(toapisPickerPath, "utf8")) as Tabulated);
		expect(picked).toStrictEqual(toapisPickerRows());
	});

	test("each tier field starts on its largest offered tier, and Kling's held 8K is never offered", () => {
		const starts = Object.fromEntries(
			rows.map((candidate) => {
				const tier = tierField(candidate.fields);
				return [candidate.key.model, tier && [tier.wire, tier.preselect]];
			}),
		);
		expect(starts).toEqual({
			"minimax-h3-image": ["resolution", "4K"],
			"gemini-nano-banana-2.1": ["metadata.resolution", "4K"],
			"gemini-nano-banana-2.1-official": ["metadata.resolution", "4K"],
			"gemini-nano-banana-3": ["metadata.resolution", "4K"],
			"gemini-3-pro-image-official": ["metadata.resolution", "4K"],
			"qwen-image-3.0": ["resolution", "2K"],
			"qwen-image-3.0-pro": ["resolution", "2K"],
			"gpt-image-2.5-flare": ["resolution", "4K"],
			"gpt-image-2.5-sunburst": ["resolution", "4K"],
			"gpt-image-2.5-flare-official": ["resolution", "4K"],
			"gpt-image-2.5-sunburst-official": ["resolution", "4K"],
			"gpt-image-2.6-flare": ["resolution", "4K"],
			"gpt-image-2.6-sunburst": ["resolution", "4K"],
			"gpt-image-2.6-flare-official": ["resolution", "4k"],
			"gpt-image-2.6-sunburst-official": ["resolution", "4k"],
			"kling-image-4.0": ["resolution", "4K"],
			"doubao-seedream-5-0-pro": ["metadata.resolution", "2K"],
			"doubao-seedream-5-0-pro-global": ["metadata.resolution", "2K"],
			"doubao-seedream-5-0": ["metadata.resolution", "3K"],
			"gemini-2.5-flash-image-official": undefined,
			"gemini-2.5-flash-image-preview": ["metadata.resolution", "1K"],
			"gemini-3-pro-image-preview": ["metadata.resolution", "4K"],
			"gemini-3.1-flash-image-official": ["metadata.resolution", "4K"],
			"gemini-3.1-flash-image-preview": ["metadata.resolution", "4K"],
			"grok-image": ["resolution", "1k"],
			"grok-image-2.0": ["resolution", "1k"],
			"vidu-image": ["resolution", "4K"],
			"viduq2-fast": ["resolution", "1K"],
			"viduq2-pro": ["resolution", "4K"],
			"viduq3-fast": ["resolution", "4K"],
			"flux-2-flex": ["metadata.resolution", "2K"],
			"flux-2-pro": ["metadata.resolution", "2K"],
			"muse-image-2": ["resolution", "2K"],
		});
		for (const candidate of rows) {
			const tier = tierField(candidate.fields);
			if (tier)
				expect(
					largestOffered(candidate, createDerivedDraft(candidate).options)[0]?.[
						tier.wire
					] as unknown,
				).toBe(tier.preselect);
		}
		expect(
			row("kling-image-4.0").fields.find((field) => field.wire === "resolution")?.values,
		).toEqual(["2K", "4K"]);
	});

	test("the named starts: a ratio size beside the largest tier", () => {
		for (const [model, tier] of [
			["doubao-seedream-5-0", "3K"],
			["doubao-seedream-5-0-pro", "2K"],
		])
			expect(draft(model).options).toMatchObject({ size: "1:1", "metadata.resolution": tier });
		for (const model of ["gpt-image-2.5-flare-official", "gpt-image-2.5-sunburst-official"])
			expect(draft(model).options).toMatchObject({ size: "1:1", resolution: "4K" });
		for (const model of ["qwen-image-3.0", "qwen-image-3.0-pro"]) {
			expect(draft(model).options).toMatchObject({ size: "1:1", resolution: "2K" });
			expect(row(model).fields.find((field) => field.wire === "size")?.optional).toBeUndefined();
		}
		// Seedream 5.0 Pro sends a tier size only with the same metadata.resolution.
		expect(errors("doubao-seedream-5-0-pro", { size: "2K", "metadata.resolution": "2K" })).toEqual(
			[],
		);
		expect(
			errors("doubao-seedream-5-0-pro", { size: "1K", "metadata.resolution": "2K" }),
		).not.toEqual([]);
	});

	test("H3 refuses a pixel size with a tier, prompt enhancement off with auto, and a tier body without resolution", () => {
		const { resolution: _tier, ...noTier } = draft("minimax-h3-image").options;
		expect(errors("minimax-h3-image", { size: "1536x1024" })).toEqual([
			"aspect_ratio",
			"resolution",
		]);
		expect(errors("minimax-h3-image", { disable_prompt_enhanced: true })).toEqual([
			"disable_prompt_enhanced",
		]);
		expect(
			validateDerivedDraft(row("minimax-h3-image"), {
				...draft("minimax-h3-image"),
				options: noTier,
			}).ok,
		).toBe(false);
		// The typed custom ratio: whole components 1–300 within 1:3–3:1.
		expect(
			errors("minimax-h3-image", { aspect_ratio: "7:5", disable_prompt_enhanced: true }),
		).toEqual([]);
		for (const ratio of ["0:5", "301:300", "4:1"])
			expect(errors("minimax-h3-image", { aspect_ratio: ratio })).toEqual(["aspect_ratio"]);
	});

	test("the Official GPT rows refuse what their pages rule out", () => {
		for (const model of ["gpt-image-2.6-flare-official", "gpt-image-2.5-flare-official"]) {
			expect(errors(model, { output_format: "png", output_compression: 80 })).toEqual([
				"output_compression",
			]);
			expect(
				errors(model, {
					background: "transparent",
					output_format: "jpeg",
					output_compression: 80,
				}),
			).toEqual(["output_format"]);
			const { resolution: _tier, ...pixels } = draft(model).options;
			const at = (size: string) =>
				validateDerivedDraft(row(model), { ...draft(model), options: { ...pixels, size } });
			for (const size of ["1000x1000", "3856x1296", "3840x1264", "3840x3840", "1008x640"])
				expect([size, at(size).ok]).toEqual([size, false]);
			for (const size of ["3840x2160", "2880x2880"])
				expect([size, at(size).ok]).toEqual([size, true]);
		}
	});

	test("Qwen's and Seedream's custom sizes and holds", () => {
		const { resolution: _qwenTier, ...qwen } = draft("qwen-image-3.0").options;
		const qwenAt = (size: string) =>
			validateDerivedDraft(row("qwen-image-3.0"), {
				...draft("qwen-image-3.0"),
				options: { ...qwen, size },
			}).ok;
		expect(qwenAt("4096x512")).toBe(true);
		for (const size of ["2049x2049", "500x500", "2900x300"])
			expect([size, qwenAt(size)]).toEqual([size, false]);
		for (const size of ["3K", "auto", "1600x1200"])
			expect(errors("doubao-seedream-5-0-pro", { size })).toContain("size");
		for (const size of ["1K", "4K", "auto"])
			expect(errors("doubao-seedream-5-0", { size })).toContain("size");
	});

	test("two-schema validation refuses another key, a nested value, the D4 field set true, another model and two images", () => {
		const body = {
			model: "minimax-h3-image",
			prompt,
			n: 1,
			resolution: "4K",
			aspect_ratio: "auto",
			output_format: "jpeg",
			disable_prompt_enhanced: false,
			aigc_watermark: false,
			disable_nsfw: false,
		};
		expect(bodyErrors("minimax-h3-image", body)).toEqual([]);
		expect(bodyErrors("minimax-h3-image", { ...body, aspect_ratio: "7:5" })).toEqual([]);
		expect(bodyErrors("minimax-h3-image", { ...body, size: "1536x1024" })).toEqual([]);
		expect(bodyErrors("minimax-h3-image", { ...body, size: "16:9" })).not.toEqual([]);
		expect(bodyErrors("minimax-h3-image", { ...body, metadata: { resolution: "4K" } })).not.toEqual(
			[],
		);
		expect(
			bodyErrors("minimax-h3-image", { ...body, output_format: { nested: true } }),
		).not.toEqual([]);
		expect(bodyErrors("minimax-h3-image", { ...body, disable_nsfw: true })).not.toEqual([]);
		expect(bodyErrors("minimax-h3-image", { ...body, model: "gpt-image-2.5-flare" })).not.toEqual(
			[],
		);
		// Images offers H3's documented 1–10 (multi-output image sets spec, T2); a row without an
		// Images admission keeps `n: 1`.
		expect(bodyErrors("minimax-h3-image", { ...body, n: 10 })).toEqual([]);
		for (const n of [0, 11, 1.5, "2"])
			expect(bodyErrors("minimax-h3-image", { ...body, n })).not.toEqual([]);
		const flux = {
			model: "flux-2-pro",
			prompt,
			size: "1:1",
			disable_nsfw: false,
			metadata: { resolution: "2K" },
		};
		expect(bodyErrors("flux-2-pro", flux)).toEqual([]);
		expect(
			bodyErrors("flux-2-pro", { ...flux, metadata: { resolution: "2K", seed: 1 } }),
		).not.toEqual([]);
		expect(
			bodyErrors("flux-2-pro", { ...flux, metadata: { resolution: { tier: "2K" } } }),
		).not.toEqual([]);
		const kling = {
			model: "kling-image-4.0",
			prompt,
			n: 1,
			resolution: "4K",
			aspect_ratio: "auto",
			disable_nsfw: false,
		};
		expect(bodyErrors("kling-image-4.0", kling)).toEqual([]);
		// Images offers 1–9 (`kling-image-4.0/generation.md:65`); 10 and 0 are refused.
		for (const n of [2, 9]) expect(bodyErrors("kling-image-4.0", { ...kling, n })).toEqual([]);
		for (const n of [0, 10]) expect(bodyErrors("kling-image-4.0", { ...kling, n })).not.toEqual([]);
		for (const resolution of ["8K", "8k"])
			expect(bodyErrors("kling-image-4.0", { ...kling, resolution })).not.toEqual([]);
	});

	test("each hash-bound rule passes a listed value and refuses an unlisted one", () => {
		expect(toapisRules.length).toBeGreaterThan(0);
		// T3's `max_images` rule has no listed values; its own test covers it.
		for (const rule of toapisRules.filter(({ values }) => values)) {
			expect(rule.check(rule.values?.[0], {})).toBeNull();
			expect(rule.check("not-a-value", {})).not.toBeNull();
			expect(rule.schemaSha256).toBe(page(rule.model).markdownSha256);
		}
	});

	test("Vidu's prompt is capped at 2,000 characters", () => {
		for (const model of ["vidu-image", "viduq2-fast", "viduq2-pro", "viduq3-fast"])
			expect(row(model).prompt).toEqual({ min: 1, max: 2000, documented: true });
		expect(row("flux-2-pro").prompt).toEqual({ min: 1, max: 4000, documented: false });
		expect(row("kling-image-4.0").prompt.max).toBe(21000);
	});
});

describe("ToAPIs Seedream sequential image sets (multi-output image sets spec, T3)", () => {
	const seedreams = [
		"doubao-seedream-4-0",
		"doubao-seedream-4-5",
		"doubao-seedream-5-0",
		"doubao-seedream-5-0-lite",
	];
	const page = (model: string) =>
		toapisAdmittedPages.find((candidate) => candidate.models.includes(model)) as AdmittedPage;
	// Exercise historical contracts without admitting them for new work.
	const rowOf = (
		model: string,
		operation: "text-to-image" | "reference-image-edit" | "sequential-image-set",
	) => toapisContractRow(page(model), model, operation);
	const prompt = "Four seasons of one orchard, one image each";
	const bodyErrors = (model: string, body: Record<string, unknown>) => {
		const schemas = toapisSchemas(rowOf(model, "sequential-image-set"), page(model));
		const { metadata = {}, ...top } = body;
		const target = { model, operation: "sequential-image-set" };
		return [
			...validateBody(schemas.top, top, toapisRules, target),
			...validateBody(schemas.metadata, metadata as Record<string, unknown>, toapisRules, target),
		];
	};

	test("only Seedream 5.0 queues a sequential set and 5.0 Pro stays provider unsupported", () => {
		const rows = toapisQueueRows();
		expect(
			rows
				.filter((candidate) => candidate.key.operation === "sequential-image-set")
				.map((candidate) => candidate.key.model),
		).toEqual(["doubao-seedream-5-0"]);
		expect(page("doubao-seedream-5-0-pro").sequential).toBeUndefined();
	});

	test.each([
		["doubao-seedream-4-0", "4K"],
		["doubao-seedream-4-5", "4K"],
		["doubao-seedream-5-0-lite", "3K"],
	])("%s keeps its prior tier but offers no Queue operation", (model, tier) => {
		expect(toapisQueueRows([page(model)])).toEqual([]);
		expect(reason(model)).toContain("availability is unconfirmed");
		const row = rowOf(model, "text-to-image");
		const draft = createDerivedDraft(row, prompt);
		expect(draft.options).toMatchObject({ size: "1:1", "metadata.resolution": tier });
		if (model === "doubao-seedream-4-0") {
			const check = validateDerivedDraft(row, {
				...draft,
				options: { ...draft.options, size: "4K" },
			});
			expect(check.ok ? [] : Object.keys(check.errors)).toEqual(["metadata.resolution"]);
		}
	});

	test.each(seedreams)(
		"%s contract specifies Images 2–15 and 0–13 references, sending `auto` fixed",
		(model) => {
			const row = rowOf(model, "sequential-image-set");
			expect(row.fields.find((field) => field.wire === "n")).toEqual({
				wire: "n",
				kind: "integer",
				min: 2,
				max: 15,
				preselect: 2,
			});
			expect(row.references).toMatchObject({
				wire: "image_urls",
				min: 0,
				max: 13,
				documentedMax: 13,
				localMax: 13,
				order: { caveat: true },
			});
			// The builder sends the mode by operation, so the browser row carries no fixed value.
			expect(row.fixed).toBeUndefined();
			const text = rowOf(model, "text-to-image");
			expect(row.fields.filter((field) => field.wire !== "n")).toEqual([...text.fields]);
			expect(text.count).toBe(1);
			expect(text.fields.some((field) => field.wire === "n")).toBe(false);
			expect(rowOf(model, "reference-image-edit").fields.some((field) => field.wire === "n")).toBe(
				false,
			);
			// Every count control starts at its documented minimum (owner decision, 2026-12-09).
			expect(createDerivedDraft(row, prompt).options.n).toBe(2);
		},
	);

	test.each(seedreams)(
		"%s's body checks refuse a count past the total and a mismatched max_images",
		(model) => {
			const row = rowOf(model, "sequential-image-set");
			const start = createDerivedDraft(row, prompt);
			const request = (n: number, references: number) =>
				buildToapisDerivedTemplate(row, {
					...start,
					options: { ...start.options, n },
					references: Array.from({ length: references }, (_, index) => ({
						kind: "url" as const,
						url: `https://example.com/ref-${index}.png`,
					})),
				});
			const schemas = toapisSchemas(row, page(model));
			const valid = (built: { readonly url: string; readonly body: unknown }) =>
				validDerivedBody(row.key, schemas, built as Parameters<typeof validDerivedBody>[2]);
			expect(valid(request(2, 13))).toBe(true);
			expect(valid(request(15, 0))).toBe(true);
			// Thirteen references and three images exceed "Total reference images + generated images
			// must be ≤ 15", in the body's own rules as well as in the composer.
			const over = request(3, 13);
			expect(valid(over)).toBe(false);
			const { metadata: _metadata, ...top } = over.body;
			expect(validateBody(schemas.top, top, toapisRules, row.key)).not.toEqual([]);
			// `max_images` must equal `n`.
			const mismatched = request(3, 0);
			const metadata = {
				...mismatched.body.metadata,
				sequential_image_generation_options: { max_images: 2 },
			};
			expect(valid({ ...mismatched, body: { ...mismatched.body, metadata } })).toBe(false);
		},
	);

	test.each(seedreams)("%s's schemas take the fixed mapping of N and refuse any other", (model) => {
		const start = createDerivedDraft(rowOf(model, "sequential-image-set"), prompt);
		const { n: _n, ...options } = start.options;
		const metadata = Object.fromEntries(
			Object.entries(options)
				.filter(([wire]) => wire.startsWith("metadata."))
				.map(([wire, value]) => [wire.slice(9), value]),
		) as Record<string, unknown>;
		const top = Object.fromEntries(
			Object.entries(options).filter(([wire]) => !wire.startsWith("metadata.")),
		);
		const body = (n: number, extra: Record<string, unknown> = {}) => ({
			model,
			prompt,
			...top,
			n,
			disable_nsfw: false,
			metadata: {
				...metadata,
				sequential_image_generation: "auto",
				sequential_image_generation_options: { max_images: n },
				...extra,
			},
		});
		for (const n of [2, 15]) expect(bodyErrors(model, body(n))).toEqual([]);
		expect(
			bodyErrors(model, { ...body(3), image_urls: Array(12).fill("https://example.com/a.png") }),
		).toEqual([]);
		for (const n of [1, 16]) expect(bodyErrors(model, body(n))).not.toEqual([]);
		for (const extra of [
			{ sequential_image_generation: "disabled" },
			{ sequential_image_generation_options: { max_images: 1 } },
			{ sequential_image_generation_options: { max_images: 16 } },
			{ sequential_image_generation_options: { max_images: "3" } },
			{ sequential_image_generation_options: { max_images: 3, extra: true } },
			{ sequential_image_generation_options: [3] },
		])
			expect([extra, bodyErrors(model, body(3, extra))]).not.toEqual([extra, []]);
		const { sequential_image_generation: _mode, ...modeless } = body(3).metadata;
		expect(bodyErrors(model, { ...body(3), metadata: modeless })).not.toEqual([]);
		const { sequential_image_generation_options: _max, ...unbounded } = body(3).metadata;
		expect(bodyErrors(model, { ...body(3), metadata: unbounded })).not.toEqual([]);
	});
});
