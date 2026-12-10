import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ledger from "../../docs/media-catalog.v1.json";
import {
	createDerivedDraft,
	validateDerivedDraft,
} from "../../src/lib/shared/image-studio/derived";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import {
	queueRows as composerRows,
	poyoQueueRows,
} from "../../src/lib/shared/media-catalog/image-queue";
import { largestOffered, tierField } from "../../src/lib/shared/media-catalog/largest-output";
import { expandRows, type Tabulated } from "../../src/lib/shared/media-catalog/projection-tables";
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
	toapisContractsPath,
	toapisPickerPath,
	toapisPickerRows,
	toapisQueuePath,
	toapisQueueRows,
	toapisSchemas,
	toapisSchemasPath,
} from "./toapis-derive";

test("the composer reads the 64 ToAPIs page rows after the 65 Poyo rows", () => {
	expect(poyoQueueRows).toHaveLength(65);
	expect(composerRows).toEqual([...poyoQueueRows, ...toapisQueueRows()]);
});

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

test("the picker lists the 43 text-to-image IDs less released Seedream 5.5 and the two retired VIP IDs", () => {
	const textToImage = ledger.providers.toapis.rows
		.filter(
			(row) =>
				row.contract === "documented" &&
				(row.operations as readonly string[]).includes("text-to-image"),
		)
		.flatMap((row) => row.ids);
	// 41 until the ToAPIs ledger added both Nano Banana 3 pages on 2026-12-09.
	expect(textToImage).toHaveLength(43);
	const left = [
		"doubao-seedream-5-5",
		"gemini-3-pro-image-preview-vip",
		"gemini-3.1-flash-image-preview-vip",
	];
	expect(picker.map((row) => row.model)).toEqual(textToImage.filter((id) => !left.includes(id)));
	expect(picker).toHaveLength(40);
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
	expect(reason("minimax-h3-image")).toBe("This operation is available only in Review");
	// A pending verdict names its first missing fact: no descriptor types either Nano Banana 3 page.
	for (const model of ["gemini-nano-banana-3", "gemini-nano-banana-3-official"])
		expect(reason(model)).toBe("ToAPIs' request contract for this model is not typed yet");
	for (const model of ["flux-2-pro", "gpt-image-2.5-flare"])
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

	test("catalog:derive reproduces the queue, schema and contract files byte for byte", () => {
		expect(renderToapisQueue()).toBe(readFileSync(toapisQueuePath, "utf8"));
		expect(renderToapisSchemas()).toBe(readFileSync(toapisSchemasPath, "utf8"));
		expect(renderToapisContracts()).toBe(readFileSync(toapisContractsPath, "utf8"));
	});

	test("the queue projection round-trips, shares ToAPIs' route and carries no contract", () => {
		const file = JSON.parse(readFileSync(toapisQueuePath, "utf8")) as Tabulated;
		expect(file.shared).toEqual({
			key: { provider: "toapis", route: "POST /v1/images/generations" },
		});
		expect(Object.keys(file.tables ?? {}).sort()).toEqual(
			[
				"combinations",
				"count",
				"d4",
				"fields",
				"key.operation",
				"page",
				"prompt",
				"references",
				"saveBound",
			].sort(),
		);
		expect(file.columns).toContain("key.model");
		const expanded = expandRows(file);
		expect(expanded).toStrictEqual(rows);
		expect(JSON.stringify(expanded)).toBe(canonicalJson(rows));
		expect(rows).toHaveLength(64);
		expect(readFileSync(toapisQueuePath, "utf8")).not.toContain('"contract"');
		const contracts = JSON.parse(readFileSync(toapisContractsPath, "utf8"));
		expect(Object.keys(contracts).sort()).toEqual(
			rows.map(({ key }) => `${key.model} ${key.operation}`).sort(),
		);
		for (const digest of Object.values(contracts)) expect(digest).toMatch(/^[0-9a-f]{64}$/);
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
			"doubao-seedream-4-0": ["metadata.resolution", "4K"],
			"doubao-seedream-4-5": ["metadata.resolution", "4K"],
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
			["doubao-seedream-4-0", "4K"],
			["doubao-seedream-4-5", "4K"],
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
		expect(errors("doubao-seedream-4-0", { size: "4K" })).toEqual(["metadata.resolution"]);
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
		expect(bodyErrors("kling-image-4.0", { ...kling, n: 2 })).not.toEqual([]);
		for (const resolution of ["8K", "8k"])
			expect(bodyErrors("kling-image-4.0", { ...kling, resolution })).not.toEqual([]);
	});

	test("each hash-bound rule passes a listed value and refuses an unlisted one", () => {
		expect(toapisRules.length).toBeGreaterThan(0);
		for (const rule of toapisRules) {
			expect(rule.check(rule.values?.[0], {})).toBeNull();
			expect(rule.check("not-a-value", {})).not.toBeNull();
			expect(rule.schemaSha256).toBe(page(rule.model).markdownSha256);
		}
	});

	test("free text beside the prompt is not offered, and Vidu's prompt is capped at 2,000", () => {
		for (const candidate of rows)
			expect(
				candidate.fields.some((field) => /negative_prompt|systemInstruction/.test(field.wire)),
			).toBe(false);
		for (const model of ["vidu-image", "viduq2-fast", "viduq2-pro", "viduq3-fast"])
			expect(row(model).prompt).toEqual({ min: 1, max: 2000, documented: true });
		expect(row("flux-2-pro").prompt).toEqual({ min: 1, max: 4000, documented: false });
		expect(row("kling-image-4.0").prompt.max).toBe(21000);
	});
});
