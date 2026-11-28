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
			derived(Array.from({ length: 11 }, () => file())),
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
