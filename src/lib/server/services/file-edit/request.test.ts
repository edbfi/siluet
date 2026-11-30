import { describe, expect, test } from "bun:test";
import { filePlaceholder } from "../../../shared/image-studio/file-edit";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { parseFileRequest } from "./request";

const stage = (digest = "a", handle = crypto.randomUUID()) => ({
	draft: crypto.randomUUID(),
	handle,
	digest: digest.repeat(64),
	size: 10,
	mime: "image/png" as const,
	transform: "none" as const,
	deadline: 100,
});
const url = (value: string) => ({ kind: "url", url: value });
const file = (descriptor = stage()) => ({ kind: "file", stage: descriptor });
const body = (references: unknown[], extra: Record<string, unknown> = {}) => ({
	draft: { ...createSeedreamDraft("poyo", "edit"), prompt: "Blend these", references },
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
	...extra,
});

test("file, URL and file parse as three ordered slots with numbered placeholders", () => {
	const first = stage("a");
	const last = stage("b");
	const live = parseFileRequest(
		body([file(first), url(" https://images.example.com/b.png "), file(last)]),
	);
	if (!live || "error" in live || "derived" in live) throw new Error("Expected a request.");
	expect(live.version).toBe(3);
	expect(live.slots).toEqual([
		{ kind: "file", stage: first },
		{ kind: "url", url: "https://images.example.com/b.png" },
		{ kind: "file", stage: last },
	]);
	expect(live.files.map(({ position }) => position)).toEqual([1, 3]);
	expect(live.request.body.input?.image_urls).toEqual([
		`${filePlaceholder}#1`,
		"https://images.example.com/b.png",
		`${filePlaceholder}#3`,
	]);
});

test("ten references parse, eleven, a batch, retries and all-URL drafts are invalid", () => {
	const ten = Array.from({ length: 10 }, (_, i) => file(stage(i.toString(16))));
	expect(parseFileRequest(body(ten))).toMatchObject({ version: 3 });
	expect(parseFileRequest(body([...ten, url("https://images.example.com/k.png")]))).toBeNull();
	expect(parseFileRequest(body([file()], { count: 2 }))).toBeNull();
	expect(parseFileRequest(body([file()], { retryLimit: 1 }))).toBeNull();
	expect(parseFileRequest(body([url("https://images.example.com/a.png")]))).toBeNull();
	expect(parseFileRequest(body([]))).toBeNull();
	expect(parseFileRequest(body([{ ...file(), extra: 1 }]))).toBeNull();
});

test("duplicates answer with their positions before any URL is parsed", () => {
	const twice = stage("a");
	expect(parseFileRequest(body([file(twice), url("not a url"), file(twice)]))).toEqual({
		error: "duplicate",
		positions: [1, 3],
	});
	expect(parseFileRequest(body([file(stage("a")), file(stage("a"))]))).toEqual({
		error: "duplicate",
		positions: [1, 2],
	});
	expect(
		parseFileRequest(
			body([
				file(),
				url("https://images.example.com/a.png"),
				url(" https://images.example.com/a.png"),
			]),
		),
	).toEqual({ error: "duplicate", positions: [2, 3] });
});

test("a URL slot may not name the upload placeholder host", () => {
	expect(parseFileRequest(body([file(), url(filePlaceholder)]))).toBeNull();
	expect(parseFileRequest(body([file(), url(`${filePlaceholder}#1`)]))).toBeNull();
	expect(
		parseFileRequest(body([file(), url("https://UPLOAD-PLACEHOLDER.example.org./x")])),
	).toBeNull();
});

test("an R1b body parses as version 2 with its bare placeholder", () => {
	const descriptor = stage("c");
	const live = parseFileRequest({
		...body([{ kind: "upload", url: filePlaceholder }]),
		stage: descriptor,
		token: "file2.x",
	});
	if (!live || "error" in live || "derived" in live) throw new Error("Expected a request.");
	expect(live.version).toBe(2);
	expect(live.slots).toEqual([{ kind: "file", stage: descriptor }]);
	expect(live.draft.references).toEqual([{ kind: "upload", url: filePlaceholder }]);
	expect(live.request.body.input?.image_urls).toEqual([filePlaceholder]);
	// A numbered placeholder exists only in version 3.
	expect(
		parseFileRequest({
			...body([{ kind: "upload", url: `${filePlaceholder}#1` }]),
			stage: descriptor,
		}),
	).toBeNull();
	// A version 3 body never carries a top-level stage.
	expect(parseFileRequest({ ...body([file()]), stage: descriptor })).toBeNull();
});

describe("derived file requests", () => {
	const key = {
		provider: "poyo",
		model: "wan-2.7-image",
		route: "POST /api/generate/submit",
		operation: "reference-image-edit",
	} as const;
	const derived = (references: unknown[], extra: Record<string, unknown> = {}) => ({
		draft: {
			model: key.model,
			operation: key.operation,
			prompt: "Fold these into one scene",
			options: {},
			references,
		},
		operationKey: key,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
		...extra,
	});

	test("a derived body parses structurally into ordered slots, with its draft as signed", () => {
		const first = stage("a");
		const live = parseFileRequest(derived([file(first), url("https://images.example.com/b.png")]));
		if (!live || "error" in live || !("derived" in live))
			throw new Error("Expected a derived request.");
		expect(live.key).toEqual(key);
		expect(live.slots).toEqual([
			{ kind: "file", stage: first },
			{ kind: "url", url: "https://images.example.com/b.png" },
		]);
		expect(live.files).toEqual([{ position: 1, stage: first }]);
		// The draft signs each file slot by position, never its stage.
		expect(live.draft.references).toEqual([
			{ kind: "file" },
			{ kind: "url", url: "https://images.example.com/b.png" },
		]);
		// A submit parses the same way, with no row: a retired model still parses for replay.
		const retired = derived([file()], {
			operationKey: { ...key, model: "retired-model" },
			draft: { ...derived([file()]).draft, model: "retired-model" },
		});
		expect(parseFileRequest(retired)).toMatchObject({
			derived: true,
			key: { model: "retired-model" },
		});
	});

	test("up to 16 references parse by shape, 10 files and 6 URLs or more files than Poyo.ai uploads", () => {
		const files = (count: number) =>
			Array.from({ length: count }, (_, index) =>
				file({ ...stage(), digest: (index + 1).toString(16).padStart(64, "0") }),
			);
		const urls = (count: number) =>
			Array.from({ length: count }, (_, index) => url(`https://images.example.com/${index}.png`));
		const mixed = parseFileRequest(derived([...files(10), ...urls(6)]));
		if (!mixed || "error" in mixed || !("derived" in mixed))
			throw new Error("Expected a derived request.");
		expect(mixed.slots).toHaveLength(16);
		expect(mixed.files.map(({ position }) => position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		// Files at positions 11–16 keep their global positions.
		const late = parseFileRequest(derived([...urls(6), ...files(10)]));
		expect(late && !("error" in late) && late.files.map(({ position }) => position)).toEqual([
			7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
		]);
		// Eleven files parse, so Review and Queue can name the upload limit; 17 slots never do.
		const eleven = parseFileRequest(derived(files(11)));
		expect(eleven && !("error" in eleven) && eleven.files).toHaveLength(11);
		expect(parseFileRequest(derived([...files(10), ...urls(7)]))).toBeNull();
	});

	test("guides follow the references in one position space, and a repeat across roles answers its positions", () => {
		const ideogram = { ...key, model: "ideogram-v4.6-edit" };
		const guided = (references: unknown[], guides: unknown[]) => ({
			...derived(references, { operationKey: ideogram }),
			draft: { ...derived(references).draft, model: ideogram.model, guides },
		});
		const source = stage("a");
		const second = stage("b");
		const live = parseFileRequest(
			guided([file(source)], [url("https://images.example.com/g1.png"), file(second)]),
		);
		if (!live || "error" in live || !("derived" in live))
			throw new Error("Expected a derived request.");
		expect(live.slots.map(({ kind }) => kind)).toEqual(["file", "url", "file"]);
		expect(live.files).toEqual([
			{ position: 1, stage: source },
			{ position: 3, stage: second },
		]);
		expect(live.draft.references).toEqual([{ kind: "file" }]);
		expect(live.draft.guides).toEqual([
			{ kind: "url", url: "https://images.example.com/g1.png" },
			{ kind: "file" },
		]);
		// The same file as the source and a guide answers both positions.
		expect(
			parseFileRequest(guided([file(source)], [file({ ...source, handle: crypto.randomUUID() })])),
		).toEqual({
			error: "duplicate",
			positions: [1, 2],
		});
		// A draft without guides parses as before, with no guides key.
		const plain = parseFileRequest(derived([file(source)], { operationKey: ideogram }));
		expect(plain && !("error" in plain) && "derived" in plain && plain.draft).not.toHaveProperty(
			"guides",
		);
		// Guides that are no list never parse.
		expect(parseFileRequest(guided([file(source)], "x" as never))).toBeNull();
	});

	test("a Seedream body that carries its released key keeps the Seedream parser", () => {
		const live = parseFileRequest(
			body([file()], {
				operationKey: {
					provider: "poyo",
					model: "seedream-5.5",
					route: "POST /api/generate/submit",
					operation: "reference-image-edit",
				},
			}),
		);
		expect(live && !("error" in live) && !("derived" in live) && live.version).toBe(3);
	});

	test("repeats answer with their positions; no file, a placeholder or a malformed body is refused", () => {
		const same = stage("a");
		expect(
			parseFileRequest(derived([file(same), file({ ...same, handle: crypto.randomUUID() })])),
		).toEqual({
			error: "duplicate",
			positions: [1, 2],
		});
		for (const value of [
			derived([url("https://images.example.com/a.png")]),
			derived([file(), url(filePlaceholder)]),
			derived([file(), url(`${filePlaceholder}#1`)]),
			derived(Array.from({ length: 17 }, () => file())),
			derived([file()], { count: 2 }),
			derived([file()], { extra: 1 }),
			derived([file()], { operationKey: { ...key, operation: "text-to-image" } }),
			derived([file()], { operationKey: { ...key, model: "seedream-5.5" } }),
			derived([{ kind: "file" }]),
			// A URL slot is sent as signed, so it must already be in the form the draft checks.
			derived([file(), url(" https://images.example.com/b.png")]),
			derived([file(), url("https://images.example.com/b.png\n")]),
			derived([file(), url("https://10.0.0.1/b.png")]),
		])
			expect(parseFileRequest(value)).toBeNull();
	});
});
