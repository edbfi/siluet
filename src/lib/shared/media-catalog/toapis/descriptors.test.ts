import { expect, test } from "bun:test";
import ledger from "../../../../../docs/media-catalog.v1.json";
import type { ToapisPage } from "./descriptor";
import {
	toapisAdmittedPages,
	toapisDescriptorPages,
	toapisPages,
	toapisStubPages,
} from "./descriptors";
import { routeEvidenced } from "./status-route";

const base = "https://docs.toapis.com/docs/en/api-reference/images/";
const linkLine =
	"The `id` in the submit response is the task ID. Use the [Image Task Status endpoint](/docs/en/api-reference/tasks/image-status) to get the status and the final image.";
const retired = (id: string, page: string, official: string, standard: string) =>
	`**Deprecation Notice:** \`${id}\` has been retired from the active model catalog. Please migrate to [Official](/docs/en/api-reference/images/${page}-official/generation) (\`${official}\`, token billing with native controls and Search grounding) or [Standard](/docs/en/api-reference/images/${page}/generation) (\`${standard}\`).`;
// Nano Banana 3 Official's line 475 names the status route and links its page.
const official = {
	line: 475,
	quote:
		"Use the `id` returned on submission with the [Image Task Status endpoint](/docs/en/api-reference/tasks/image-status) (`GET /v1/images/generations/{task_id}`, also compatible with `GET /v1/tasks/{task_id}`) or [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks).",
};
const q2 = {
	state: "unknown" as const,
	question: 2,
	reason: "the page neither names nor links the image status route",
};
const unsupported = (quote: string) =>
	Object.fromEntries(
		["text-to-image", "reference-image-edit"].map((operation) => [
			operation,
			{
				state: "unsupported" as const,
				reason: "provider-unsupported: ToAPIs retired the ID",
				line: 13,
				quote,
				observedOn: "2026-12-04",
			},
		]),
	);

// Each stub's URL, digest, status-route lines and verdicts, checked one page at a time against
// the 2026-12-04 copies.
const expected: Record<string, Omit<ToapisPage, "accessed">> = {
	"gpt-image-2": {
		url: `${base}gpt-image-2/generation`,
		markdownSha256: "c8a907c4d4e47d5f630951b35d2845ed5d870e5ad1ab1a020d8c9cbcdf2b1bf9",
		models: ["gpt-image-2"],
		status: { names: [], links: [] },
		verdicts: { "text-to-image": q2 },
	},
	"gpt-image-2-official": {
		url: `${base}gpt-image-2/official`,
		markdownSha256: "72d5b62552fb5305f4b8c0aab73c4b9c35adb15c0548c200b30019c948f73d93",
		models: ["gpt-image-2-official"],
		status: { names: [], links: [] },
		verdicts: { "text-to-image": q2 },
	},
	"gpt-image-2-vip": {
		url: `${base}gpt-image-2-vip/generation`,
		markdownSha256: "f43c7c6647b4cd169eeafd05846ac27fe1cbf9d44b9c5db51fcc6b13250f568b",
		models: ["gpt-image-2-vip"],
		status: { names: [], links: [] },
		verdicts: { "text-to-image": q2 },
	},
	"gpt-4o-image": {
		url: `${base}gpt-4o/generation`,
		markdownSha256: "ec3fef138809bba4070d3c0ece054eb5e56a8a4edc361d6ff7ade80bf3b7a919",
		models: ["gpt-4o-image"],
		status: { names: [], links: [] },
		verdicts: { "text-to-image": q2 },
	},
	"flux-kontext-max": {
		url: `${base}flux-kontext/generation`,
		markdownSha256: "b5f10c8e006d933a22d3529fd6b8777d8f8518da1e0d8415dda6268e4b4e83e4",
		models: ["flux-kontext-max", "flux-kontext-pro"],
		status: {
			names: [],
			links: [
				{
					line: 209,
					quote:
						"Image generation is an async task. After submission, a task ID is returned. Use the [Get Image Task Status](/docs/en/api-reference/tasks/image-status) endpoint to query generation progress and results.",
				},
			],
		},
		verdicts: {
			"text-to-image": {
				state: "unknown" as const,
				question: "documented one output" as const,
				reason: "one output not stated: “Maximum 1 image” (line 78) limits the input images",
			},
		},
	},
	"kling-image-4.0-long": {
		url: `${base}kling-image-4.0-long/generation`,
		markdownSha256: "871e686da38f5d5f8292254a9623f107c27239f32ba3099bb1f911bc58bfb0fc",
		models: ["kling-image-4.0-long"],
		status: {
			names: [
				{ line: 100, quote: 'curl "https://api.toapis.com/v1/images/generations/TASK_ID" \\' },
			],
			links: [
				{
					line: 97,
					quote:
						"Use the returned `id` and the same API key to [query the image task](/docs/en/api-reference/tasks/image-status). Keep polling while the status is `queued` or `in_progress`. On `completed`, read the image URL from `result.data[0].url`. On `failed`, check `error`.",
				},
			],
		},
		verdicts: {
			"text-to-webpage-image": {
				state: "unknown" as const,
				question: "documented output bound" as const,
				reason: "output size not documented; `n` is fixed at `1` (line 59)",
			},
		},
	},
	"gemini-3-pro-image-preview-vip": {
		url: `${base}gemini-3-pro-image-vip/generation`,
		markdownSha256: "2b33d623a5244aa603cc77fc0e10e889864efd6cb8bb14b0ec6e38166fc84c4e",
		models: ["gemini-3-pro-image-preview-vip"],
		status: { names: [], links: [{ line: 119, quote: linkLine }] },
		verdicts: unsupported(
			retired(
				"gemini-3-pro-image-preview-vip",
				"gemini-3-pro-image",
				"gemini-3-pro-image-official",
				"gemini-3-pro-image-preview",
			),
		),
	},
	"gemini-3.1-flash-image-preview-vip": {
		url: `${base}gemini-3.1-flash-vip/generation`,
		markdownSha256: "43bfd32353fd78d46b0b2254e942821c35c3d2cf0da6c8b996ac0165607003f5",
		models: ["gemini-3.1-flash-image-preview-vip"],
		status: { names: [], links: [{ line: 121, quote: linkLine }] },
		verdicts: unsupported(
			retired(
				"gemini-3.1-flash-image-preview-vip",
				"gemini-3.1-flash",
				"gemini-3.1-flash-image-official",
				"gemini-3.1-flash-image-preview",
			),
		),
	},
	// Listed in the public catalog since 2026-12-09 and read that day, and re-read on 2026-12-10
	// after both pages added a mode or field: each stays pending until a descriptor types it.
	"gemini-nano-banana-3": {
		url: `${base}gemini-nano-banana-3/generation`,
		markdownSha256: "237c82b31673c630744a3c28b5113d773e9fec76d6bf5e8b5e4bf390cb8f3a5b",
		models: ["gemini-nano-banana-3"],
		status: {
			names: [],
			links: [
				{
					line: 313,
					quote:
						'The `id` in the submission response is the task ID. Poll the [Image Task Status API](/docs/en/api-reference/tasks/image-status) to retrieve the task status and final image URLs. Read the output image URLs once `status` is `completed`; note that a status query can return HTTP `200` even when the task itself has `status: "failed"`, so always rely on the JSON `status` field. See [Task Webhooks](/docs/en/api-reference/webhooks/task-webhooks) for asynchronous callbacks.',
				},
			],
		},
		verdicts: {
			"text-to-image": {
				state: "pending" as const,
				reason:
					"request: no descriptor types the page's fields, and the owner has not admitted the ID",
			},
		},
	},
	"gemini-nano-banana-3-official": {
		url: `${base}gemini-nano-banana-3-official/generation`,
		markdownSha256: "44c44d574b9ece676455fb5e620d6e2406aa433f3e86a0fc57a27c72c4efd5bb",
		models: ["gemini-nano-banana-3-official"],
		status: { names: [official], links: [official] },
		verdicts: {
			"text-to-image": {
				state: "pending" as const,
				reason:
					"request: no descriptor types the page's fields, and the owner has not admitted the ID; the page's `POST https://toapis.com/v1/images/generations` (line 5) predates the docs index's `api.toapis.com`, which Siluet records as a ledger gap",
			},
		},
	},
};

for (const [model, page] of Object.entries(expected))
	test(`the ${model} stub records its page, digest, status route and verdicts`, () => {
		const stub = toapisStubPages.find((candidate) => candidate.models.includes(model));
		expect(stub?.url).toBe(page.url);
		// Every stub page changed only its API host on 2026-12-09 and was re-pinned that day. Both
		// Nano Banana 3 pages changed again on 2026-12-10 and were re-read that day.
		expect(stub?.accessed).toBe(
			model.startsWith("gemini-nano-banana-3") ? "2026-12-10" : "2026-12-09",
		);
		expect(stub?.markdownSha256).toBe(page.markdownSha256);
		expect(stub?.models).toEqual(page.models);
		expect(stub?.status).toEqual(page.status);
		expect(stub?.verdicts).toEqual(page.verdicts);
	});

test("question 2 holds exactly the stubs that neither name nor link the status route", () => {
	// Ten since both Nano Banana 3 pages joined on 2026-12-09.
	expect(toapisStubPages).toHaveLength(10);
	for (const page of toapisPages)
		expect(
			Object.values(page.verdicts ?? {}).some(
				(verdict) => verdict.state === "unknown" && verdict.question === 2,
			),
		).toBe(!routeEvidenced(page.status));
});

test("each descriptor's page is the ledger's source for its IDs and their operations", () => {
	const sources = ledger.providers.toapis.sources as Record<string, string>;
	const rowOf = (model: string) =>
		ledger.providers.toapis.rows.find((candidate) => candidate.ids.includes(model));
	for (const page of toapisDescriptorPages)
		for (const model of page.models) {
			expect(rowOf(model)?.contract).toBe("documented");
			expect(rowOf(model)?.sources.map((source) => sources[source])).toContain(page.url);
		}
	for (const page of toapisStubPages)
		for (const operation of Object.keys(page.verdicts ?? {}))
			for (const model of page.models) expect(rowOf(model)?.operations).toContain(operation);
});

test("drift watches each stub's page beside Seedream 5.5's", () => {
	expect(toapisDescriptorPages.map((page) => page.url)).toEqual([
		`${base}seedream-5.5/generation`,
		...toapisPages.map((page) => page.url),
	]);
});

test("the 22 admitted pages type 32 IDs, each naming or linking the route and stating one output", () => {
	expect(toapisAdmittedPages).toHaveLength(22);
	expect(toapisAdmittedPages.flatMap((page) => page.models)).toHaveLength(32);
	for (const page of toapisAdmittedPages) {
		expect([page.url, routeEvidenced(page.status)]).toEqual([page.url, true]);
		// Only Seedream 5.0 Pro carries a verdict: its sequential set is provider-unsupported (T1).
		expect(Object.keys(page.verdicts ?? {})).toEqual(
			page.models.includes("doubao-seedream-5-0-pro") ? ["sequential-image-set"] : [],
		);
		// Every page was re-read and re-pinned on 2026-12-09, after ToAPIs' host change.
		expect(page.accessed).toBe("2026-12-09");
		expect(page.markdownSha256).toMatch(/^[0-9a-f]{64}$/);
		// api.toapis.com since 2026-12-09.
		expect(page.origin.quote).toContain("POST https://api.toapis.com/v1/images/generations");
		// Every quote names its line, and each field is quoted.
		const quotes = [
			page.origin,
			page.oneOutput,
			...(page.d4.state === "declared" ? [page.d4.quote] : []),
			...(page.saveBound.mode === "pixels" ? [page.saveBound.quote] : []),
			...page.fields.map((field) => field.quote),
			...page.combinations.map((combination) => combination.quote),
			...page.recorded.map((field) => field.quote),
			...(page.sequential
				? [
						page.sequential.countAlone,
						page.sequential.auto,
						page.sequential.maxImages,
						page.sequential.totalQuote,
					]
				: []),
		];
		for (const { line, quote } of quotes) {
			expect(line).toBeGreaterThan(0);
			expect(quote.trim()).toBe(quote);
			expect(quote.length).toBeGreaterThan(0);
		}
	}
});

test("T3: Seedream 4.0, 4.5 and 5.0 type their sequential set; 5.0 Pro's is provider unsupported", () => {
	const sequential = toapisAdmittedPages.filter((page) => page.sequential);
	expect(sequential.flatMap((page) => page.models)).toEqual([
		"doubao-seedream-4-0",
		"doubao-seedream-4-5",
		"doubao-seedream-5-0",
	]);
	for (const page of sequential) {
		const set = page.sequential as NonNullable<typeof page.sequential>;
		expect([set.max, set.references, set.total]).toEqual([15, 13, 15]);
		expect(set.countAlone.quote).toContain("Passing `n > 1` alone does not automatically enable");
		expect(set.auto.quote).toBe("- `auto`: Enable sequential mode, can generate multiple images");
		expect(set.maxImages.quote).toContain("maximum number of images to generate, Range: 1-15");
		expect(set.totalQuote.quote).toBe("- Total reference images + generated images must be ≤ 15");
		// The page's `n` runs 1–15, and its edit takes 14, the total less one image.
		expect(page.fields.find((field) => field.wire === "n")).toMatchObject({ min: 1, max: 15 });
		expect(page.edit?.max).toBe(set.total - 1);
	}
});
