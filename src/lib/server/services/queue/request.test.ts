import { describe, expect, test } from "bun:test";
import { poyoLayerKey } from "../../../shared/gallery/positioned-layers";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import { type ImageQueueRow, sameQueueKey } from "../../../shared/media-catalog/queue-row";
import { type DerivedRows, derivedRows, parseDerivedRequest, validDerivedBody } from "./derived";
import { parseQueueRequest } from "./request";

const draft = { ...createSeedreamDraft("poyo"), prompt: "a folding screen" };
const request = { draft, count: 1, retryLimit: 0, acceptUnknown: false };

test("live submission strictly validates one text generation before building its provider body", () => {
	expect(parseQueueRequest(request)?.input.prompt).toBe(draft.prompt);
	for (const change of [
		{ count: 6 },
		{ count: 2.2 },
		{ retryLimit: -1 },
		{ retryLimit: 4 },
		{ acceptUnknown: "true" },
		{ quote: { status: "known" } },
		{ draft: { ...draft, operation: "edit" } },
		{ draft: { ...draft, references: [{ url: "https://example.org/a" }] } },
		{ draft: { ...draft, options: { ...draft.options, background: "not-supported" } } },
		{ draft: { ...draft, provider: "other" } },
		{ draft: { ...draft, prompt: " " } },
	])
		expect(parseQueueRequest({ ...request, ...change })).toBeNull();
});

test.each([null, 512.5])(
	"only validate edited numeric fields in exact dimension mode (%s)",
	(width) => {
		const toapis = { ...createSeedreamDraft("toapis"), prompt: draft.prompt };
		const parse = (sizeMode: "tier" | "pixels") =>
			parseQueueRequest({
				...request,
				draft: { ...toapis, options: { ...toapis.options, sizeMode, width, height: 2048 } },
			});
		expect(parse("tier")?.request.body).toEqual(
			parseQueueRequest({ ...request, draft: toapis })?.request.body,
		);
		expect(parse("pixels")).toBeNull();
	},
);

const editUrl = "https://images.example.org/fan%2fdetail%20one?sig=A%2bZ&v=1&v=2#panel";
const editDraft = {
	...createSeedreamDraft("poyo", "edit"),
	prompt: "add fine lines to the folding screen",
	references: [{ kind: "url", url: `  ${editUrl}  `, hostname: "forged.example.org" }],
};

test.each(["poyo", "toapis"] as const)(
	"a %s edit uses one public URL with its exact trimmed spelling",
	(provider) => {
		const parsed = parseQueueRequest({ ...request, draft: { ...editDraft, provider } });
		expect(parsed?.input.references).toEqual([
			{ kind: "url", url: editUrl, hostname: "images.example.org" },
		]);
		if (provider === "poyo") {
			expect(parsed?.request.body).toEqual({
				model: "seedream-5.5",
				input: {
					prompt: editDraft.prompt,
					size: "auto",
					resolution: "2K",
					background: "auto",
					output_format: "png",
					enable_safety_checker: false,
					image_urls: [editUrl],
				},
			});
		} else {
			expect(parsed?.request.body).toEqual({
				model: "doubao-seedream-5-5",
				prompt: editDraft.prompt,
				size: "2K",
				disable_nsfw: false,
				metadata: { background: "auto", output_format: "png", watermark: false },
				image_urls: [editUrl],
			});
		}
	},
);

test.each(["poyo", "toapis"] as const)(
	"a %s edit keeps every public URL and derived hostname in slot order",
	(provider) => {
		const urls = [
			editUrl.replace("A%2bZ", "another"),
			editUrl.replace("images.example.org", "photos.example.org"),
			editUrl,
			...Array.from({ length: 7 }, (_, index) => `${editUrl}-${index}`),
		];
		for (const count of [2, 10]) {
			const ordered = urls.slice(0, count);
			const references = ordered.map((url) => ({ ...editDraft.references[0], url: `  ${url}  ` }));
			const parsed = parseQueueRequest({
				...request,
				draft: { ...editDraft, provider, references },
			});
			expect(parsed?.input.references).toEqual(
				ordered.map((url) => ({ kind: "url", url, hostname: new URL(url).hostname })),
			);
			expect(parsed?.request.body).toMatchObject(
				provider === "poyo" ? { input: { image_urls: ordered } } : { image_urls: ordered },
			);
		}
	},
);

test("live edit rejects unsupported attempts, output controls, and reference shapes", () => {
	const remote = editDraft.references[0];
	const file = { kind: "file", file: { name: "local.png", size: 90, type: "image/png" } };
	for (const overrides of [
		{ count: 0 },
		{ count: 6 },
		{ count: 2.2 },
		{ count: "1" },
		{ retryLimit: -1 },
		{ retryLimit: 4 },
		{ retryLimit: "0" },
		{ editDisclosure: ["forged terms"] },
		{ draft: { ...editDraft, layer_decomposition: true } },
		{ draft: { ...editDraft, options: { ...editDraft.options, layer_decomposition: true } } },
	]) {
		expect(parseQueueRequest({ ...request, draft: editDraft, ...overrides })).toBeNull();
	}
	for (const references of [
		[],
		[remote, { ...remote, url: editUrl }],
		Array.from({ length: 11 }, (_, index) => ({ ...remote, url: `${editUrl}-${index}` })),
		[file],
		[remote, file],
		[remote, { ...remote, url: "not a URL" }],
		[remote, { ...remote, name: "private annotation" }],
		[null],
		[{ url: editUrl }],
		[{ ...remote, url: 3 }],
		[{ ...remote, hostname: true }],
		[{ ...remote, file }],
		{ 0: remote, length: 1 },
	]) {
		expect(parseQueueRequest({ ...request, draft: { ...editDraft, references } })).toBeNull();
	}
});

test.each([
	"/image.png",
	"ftp://images.example.org/image.png",
	"https://user:password@images.example.org/image.png",
	"https://printer.local/image.png",
	"http://127.1/image.png",
	"http://169.254.169.254/image.png",
	"http://[::1]/image.png",
])("live edit rejects %s even with a supplied public hostname", (url) => {
	const references = [{ kind: "url", url, hostname: "images.example.org" }];
	expect(parseQueueRequest({ ...request, draft: { ...editDraft, references } })).toBeNull();
});

test.each(["poyo", "toapis"] as const)(
	"resolve %s catalog keys exactly before accepting ordinary options",
	(provider) => {
		const route = provider === "poyo" ? "POST /api/generate/submit" : "POST /v1/images/generations";
		const model = provider === "poyo" ? "seedream-5.5" : "doubao-seedream-5-5";
		for (const current of [draft, editDraft]) {
			const operationKey = {
				provider,
				model,
				route,
				operation: current.operation === "generate" ? "text-to-image" : "reference-image-edit",
			} as const;
			const input = { ...request, draft: { ...current, provider }, operationKey };
			const parsed = parseQueueRequest(input);
			expect(parsed?.entry.key).toEqual(operationKey);
			expect(parsed?.request).toEqual(
				parseQueueRequest({ ...request, draft: input.draft })?.request,
			);
			for (const key of [
				null,
				{},
				{ ...operationKey, provider: "other" },
				{ ...operationKey, model: model.toUpperCase() },
				{ ...operationKey, route: `${route}/` },
				{ ...operationKey, model: "seedream-5.5-layerize" },
				{ ...operationKey, operation: "image-layer-decomposition" },
				{
					...operationKey,
					operation: current.operation === "edit" ? "text-to-image" : "reference-image-edit",
				},
			]) {
				expect(parseQueueRequest({ ...input, operationKey: key })).toBeNull();
			}
			for (const field of ["layer_decomposition", "output_count", "image_urls"]) {
				expect(
					parseQueueRequest({
						...input,
						draft: { ...input.draft, options: { ...current.options, [field]: true } },
					}),
				).toBeNull();
			}
		}
	},
);
test("live Review accepts the maximum batch and preserves its explicit extra-attempt budget", () => {
	expect(parseQueueRequest({ ...request, count: 5, retryLimit: 3 })).toMatchObject({
		count: 5,
		retryLimit: 3,
	});
});

test.each(["poyo", "toapis"] as const)(
	"a %s Review or Queue takes only an offered output format and sends it verbatim",
	(provider) => {
		const base = { ...createSeedreamDraft(provider), prompt: draft.prompt };
		const parse = (outputFormat: unknown) =>
			parseQueueRequest({
				...request,
				draft: { ...base, options: { ...base.options, outputFormat } },
			});
		for (const format of ["gif", "webp", "jpg", "JPEG", 1, null]) expect(parse(format)).toBeNull();
		const body = parse("jpeg")?.request.body;
		expect(body && ("input" in body ? body.input : body.metadata)).toMatchObject({
			output_format: "jpeg",
		});
	},
);

describe("derived text-to-image requests", () => {
	const key = {
		provider: "poyo",
		model: "flux-dev",
		route: "POST /api/generate/submit",
		operation: "text-to-image",
	} as const;
	const derivedDraft = {
		model: "flux-dev",
		operation: "text-to-image",
		prompt: "A paper crane on a windowsill",
		options: { size: "1:1", output_format: "png" },
	};
	const body = (change: Record<string, unknown> = {}) => ({
		draft: derivedDraft,
		operationKey: key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		...change,
	});

	test("Review resolves the row in the current projection and builds the exact request", () => {
		const parsed = parseDerivedRequest(body(), "review");
		expect(parsed?.row?.key).toEqual(key);
		expect(parsed?.request?.body).toEqual({
			model: "flux-dev",
			input: {
				prompt: derivedDraft.prompt,
				size: "1:1",
				output_format: "png",
				n: 1,
				enable_safety_checker: false,
			},
		});
		expect(parseQueueRequest(body())).toBeNull();
	});

	test("submit parses structurally and never looks the row up", () => {
		const retired = {
			...body(),
			operationKey: { ...key, model: "retired-model" },
			draft: { ...derivedDraft, model: "retired-model", options: { size: "1:1" } },
			token: "id.terms.signature",
		};
		expect(parseDerivedRequest(retired, "review")).toBeNull();
		const parsed = parseDerivedRequest(retired, "submit");
		expect(parsed).toMatchObject({ key: retired.operationKey, draft: retired.draft, count: 1 });
		expect(parsed?.row).toBeUndefined();
		// A draft the current row would refuse still parses for replay.
		const narrowed = body({
			draft: { ...derivedDraft, options: { ...derivedDraft.options, output_format: "gif" } },
		});
		expect(parseDerivedRequest(narrowed, "review")).toBeNull();
		expect(parseDerivedRequest(narrowed, "submit")).not.toBeNull();
	});

	test("a released operation key, another count or a malformed request is refused", () => {
		const seedream = { ...key, model: "seedream-5.5" };
		for (const action of ["review", "submit"] as const) {
			for (const value of [
				body({ operationKey: seedream, draft: { ...derivedDraft, model: "seedream-5.5" } }),
				body({ count: 2 }),
				body({ retryLimit: 1 }),
				body({ acceptUnknown: "yes" }),
				body({ extra: true }),
				body({ operationKey: { ...key, route: "POST /v1/images/generations" } }),
				// An edit key needs a draft with its references.
				body({ operationKey: { ...key, operation: "reference-image-edit" } }),
				body({ operationKey: { ...key, extra: 1 } }),
				body({ operationKey: { ...key, model: "../flux-dev" } }),
				body({ draft: { ...derivedDraft, model: "flux-schnell" } }),
				body({ draft: { ...derivedDraft, extra: 1 } }),
				body({ draft: { ...derivedDraft, options: { output_format: { nested: true } } } }),
				body({ draft: { ...derivedDraft, prompt: 42 } }),
				body({ draft: [] }),
			])
				expect([action, parseDerivedRequest(value, action)]).toEqual([action, null]);
		}
	});
});

describe("derived URL edit requests", () => {
	const key = {
		provider: "poyo",
		model: "kling-o3-image-edit",
		route: "POST /api/generate/submit",
		operation: "reference-image-edit",
	} as const;
	const urls = ["https://media.example.com/a.png", "https://media.example.com/b.png?v=2#x"];
	const draft = (references: unknown, change: Record<string, unknown> = {}) => ({
		model: key.model,
		operation: key.operation,
		prompt: "Turn the fox into origami",
		options: { output_format: "png", resolution: "1K", size: "auto" },
		references,
		...change,
	});
	const body = (references: unknown, change: Record<string, unknown> = {}) => ({
		draft: draft(references),
		operationKey: key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		...change,
	});
	const linked = (list: readonly string[]) => list.map((url) => ({ kind: "url", url }));

	test("Review resolves the edit row and sends the public URLs in slot order", () => {
		const parsed = parseDerivedRequest(body(linked(urls)), "review");
		expect(parsed?.row?.key).toEqual(key);
		expect(parsed?.request?.body.input).toMatchObject({
			image_urls: urls,
			n: 1,
			enable_safety_checker: false,
		});
		// The released Seedream parser never takes a derived edit.
		expect(parseQueueRequest(body(linked(urls)))).toBeNull();
	});

	test("16 public URLs parse on a row that takes them, and the row's own range decides the rest", () => {
		const sixteen = Array.from({ length: 16 }, (_, i) => `https://media.example.com/${i}.png`);
		const minimax = { ...key, model: "minimax-h3-image" };
		const row = queueRowFor(minimax) as ImageQueueRow;
		const references = row.references as NonNullable<ImageQueueRow["references"]>;
		// A row injected as T4 derives it: minimax's documented 16.
		const rows: DerivedRows = {
			row: (asked) =>
				sameQueueKey(asked, minimax)
					? { ...row, references: { ...references, max: 16 } }
					: undefined,
			schemas: derivedRows.schemas,
		};
		const request = (list: readonly string[]) =>
			body(linked(list), {
				operationKey: minimax,
				draft: {
					...createDerivedDraft(row),
					prompt: "Combine the pictures",
					references: linked(list),
				},
			});
		const parsed = parseDerivedRequest(request(sixteen), "review", rows);
		expect(parsed?.request?.body.input?.image_urls).toEqual(sixteen);
		expect(parseDerivedRequest(request(sixteen), "submit")).not.toBeNull();
		// The shipped kling row still takes ten: 11 parse by shape on a submit, and Review refuses them.
		const eleven = linked(sixteen.slice(0, 11));
		expect(parseDerivedRequest(body(eleven), "review")).toBeNull();
		expect(parseDerivedRequest(body(eleven), "submit")).not.toBeNull();
	});

	test("a local file, more than 16 references, a repeat or a non-public URL is refused on the URL path", () => {
		const seventeen = Array.from({ length: 17 }, (_, i) => `https://media.example.com/${i}.png`);
		for (const action of ["review", "submit"] as const)
			for (const references of [
				[{ kind: "file" }],
				[...linked(urls), { kind: "file" }],
				linked(seventeen),
				linked([urls[0], urls[0]]),
				linked(["http://localhost/a.png"]),
				linked(["https://user:pw@media.example.com/a.png"]),
				[{ kind: "url", url: urls[0], extra: 1 }],
				"https://media.example.com/a.png",
			])
				expect([action, references, parseDerivedRequest(body(references), action)]).toEqual([
					action,
					references,
					null,
				]);
		// A text-to-image draft carries no references.
		const text = { ...key, model: "flux-dev", operation: "text-to-image" };
		expect(
			parseDerivedRequest(
				body(linked(urls), {
					operationKey: text,
					draft: draft(linked(urls), { model: "flux-dev", operation: "text-to-image" }),
				}),
				"submit",
			),
		).toBeNull();
	});

	test("the released Seedream 5.5 and Z-Image edits keep their own parsers", () => {
		for (const model of ["seedream-5.5", "z-image"]) {
			const released = { ...key, model };
			expect(
				parseDerivedRequest(
					body(linked(urls), { operationKey: released, draft: draft(linked(urls), { model }) }),
					"submit",
				),
			).toBeNull();
		}
	});
});

describe("derived edits with guides", () => {
	const key = {
		provider: "poyo",
		model: "ideogram-v4.6-edit",
		route: "POST /api/generate/submit",
		operation: "reference-image-edit",
	} as const;
	const row = queueRowFor(key) as ImageQueueRow;
	const source = { kind: "url", url: "https://media.example.com/source.png" };
	const guide = (index: number) => ({
		kind: "url",
		url: `https://media.example.com/guide-${index}.png`,
	});
	const body = (draft: Record<string, unknown>) => ({
		draft: {
			...createDerivedDraft(row),
			prompt: "Restyle the room",
			references: [source],
			...draft,
		},
		operationKey: key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});

	test.each(["ideogram-v4.5-edit", "ideogram-v4.6-edit"])(
		"%s keeps masks and automatic context out of the ordinary edit body",
		(model) => {
			const edit = { ...key, model };
			const schemas = derivedRows.schemas(edit);
			if (!schemas) throw new Error(model);
			const input = {
				prompt: "Restyle the room",
				size: "auto",
				edit_precision: "high",
				quality: "medium",
				n: 1,
				image_urls: [source.url],
			};
			const check = (fields: Record<string, string>) =>
				validDerivedBody(edit, schemas, {
					method: "POST",
					url: "https://api.poyo.ai/api/generate/submit",
					body: { model, input: { ...input, ...fields } },
				});
			const mask_url = "https://media.example.com/mask.png";
			const ordinary: Record<string, string> =
				model === "ideogram-v4.5-edit" ? {} : { context_window: "none" };
			expect(check(ordinary)).toBeTrue();
			expect(check({ ...ordinary, mask_url })).toBeFalse();
			if (model === "ideogram-v4.6-edit") {
				expect(check({})).toBeFalse();
				expect(check({ context_window: "auto" })).toBeFalse();
			}
		},
	);

	test("derivedShape takes an optional guides list by shape alone, and Review checks the row", () => {
		const four = [1, 2, 3, 4].map(guide);
		const reviewed = parseDerivedRequest(body({ guides: four }), "review");
		expect(reviewed?.request?.body.input).toMatchObject({
			image_urls: [source.url],
			reference_image_urls: four.map(({ url }) => url),
		});
		// No guides key keeps G6's draft; an empty list sends no reference_image_urls.
		const { guides: _guides, ...bare } = body({}).draft;
		expect(
			parseDerivedRequest({ ...body({}), draft: bare }, "review")?.request?.body.input,
		).not.toHaveProperty("reference_image_urls");
		expect(
			parseDerivedRequest(body({ guides: [] }), "review")?.request?.body.input,
		).not.toHaveProperty("reference_image_urls");
		// A submit parses by shape: five guides still parse, and Review refuses them on the row.
		const five = [1, 2, 3, 4, 5].map(guide);
		expect(parseDerivedRequest(body({ guides: five }), "submit")).not.toBeNull();
		expect(parseDerivedRequest(body({ guides: five }), "review")).toBeNull();
		// A file guide, a repeat across roles, a non-list or more than 16 slots never parse here.
		for (const guides of [
			[{ kind: "file" }],
			[source],
			[guide(1), guide(1)],
			"https://media.example.com/a.png",
			Array.from({ length: 16 }, (_, i) => guide(i)),
		])
			for (const action of ["review", "submit"] as const)
				expect([action, guides, parseDerivedRequest(body({ guides }), action)]).toEqual([
					action,
					guides,
					null,
				]);
		// A data:image guide is refused by the row's URL rule.
		expect(
			parseDerivedRequest(
				body({ guides: [{ kind: "url", url: "data:image/png;base64,AAAA" }] }),
				"review",
			),
		).toBeNull();
	});
});

test.each(["generate", "edit"] as const)(
	"Seedream 5.5 %s accepts only ToAPIs Standard as a scalar",
	(operation) => {
		const parse = (provider: "poyo" | "toapis", options: Record<string, unknown>) => {
			const base = createSeedreamDraft(provider, operation);
			return parseQueueRequest({
				...request,
				draft: {
					...base,
					prompt: draft.prompt,
					references: operation === "edit" ? editDraft.references : [],
					options: { ...base.options, ...options },
				},
			});
		};
		const original = parse("toapis", {})?.request.body;
		if (!original) throw new Error("Missing Seedream request");
		expect(original).not.toHaveProperty("optimize_prompt_options");
		expect<unknown>(parse("toapis", { promptOptimization: "standard" })?.request.body).toEqual({
			...original,
			optimize_prompt_options: { mode: "standard" },
		});
		for (const value of ["fast", "", true, null, { mode: "standard" }])
			expect(parse("toapis", { promptOptimization: value })).toBeNull();
		for (const path of ["metadata.optimize_prompt_options", "optimize_prompt_options"])
			expect(parse("toapis", { [path]: "standard" })).toBeNull();
		expect(parse("poyo", { promptOptimization: "standard" })).toBeNull();
	},
);

test("Layerize always sends the selected 2–15 image cap and never uses the provider default", () => {
	const row = queueRowFor(poyoLayerKey);
	if (!row) throw new Error("Missing Layerize queue row");
	const draft = { ...createDerivedDraft(row), references: [{ kind: "url", url: editUrl }] };
	const parse = (options: Record<string, unknown>) =>
		parseDerivedRequest({
			...request,
			operationKey: poyoLayerKey,
			draft: { ...draft, options },
		});
	expect(parse(draft.options)?.request?.body).toHaveProperty("input.max_images", 2);
	const { max_images, ...rest } = draft.options;
	expect(parse(rest)).toBeNull();
	expect(parse({ ...rest, max_images: 15 })?.request?.body).toHaveProperty("input.max_images", 15);
	for (const cap of [1, 16, 100]) expect(parse({ ...rest, max_images: cap })).toBeNull();
});
