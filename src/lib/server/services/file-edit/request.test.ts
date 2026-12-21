import { describe, expect, test } from "bun:test";
import { filePlaceholder } from "../../../shared/image-studio/file-edit";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { parseDerivedVideoRequest } from "../queue/derived-video";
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
	if (!live || "error" in live || "derived" in live || "derivedVideoFile" in live)
		throw new Error("Expected a request.");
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
	if (!live || "error" in live || "derived" in live || "derivedVideoFile" in live)
		throw new Error("Expected a request.");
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

	test("translation admits JPEG and PNG stages only", () => {
		const operationKey = {
			...key,
			model: "poyo-ai/image-translator",
			operation: "image-translation",
		};
		const parse = (mime: string) =>
			parseFileRequest(
				derived([], {
					operationKey,
					draft: {
						model: operationKey.model,
						operation: operationKey.operation,
						prompt: "",
						options: { source_language: "auto", target_language: "ja" },
						references: [{ kind: "file", stage: { ...stage(), mime } }],
					},
				}),
			);
		for (const mime of ["image/png", "image/jpeg"])
			expect(parse(mime)).toMatchObject({ key: operationKey });
		for (const mime of ["image/webp", "image/gif", "image/bmp"]) expect(parse(mime)).toBeNull();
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
		expect(live && "version" in live && live.version).toBe(3);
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

describe("derived video frame requests with local files (G8c)", () => {
	const frameKey = (operation = "first-and-last-frame-to-video") => ({
		provider: "poyo",
		model: "h3-max",
		route: "POST /api/generate/submit",
		operation,
	});
	const frameBody = (frames: unknown[], operation = "first-and-last-frame-to-video") => ({
		draft: {
			model: "h3-max",
			operation,
			prompt: "The lantern drifts from the first frame to the last",
			options: { duration: 5, resolution: "768p" },
			frames,
		},
		operationKey: frameKey(operation),
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	const link = "https://images.example.com/end.png";
	const parsed = (value: unknown) => {
		const live = parseFileRequest(value);
		if (!live || !("derivedVideoFile" in live) || live.referenceFiles)
			throw new Error(`Not a frame request: ${JSON.stringify(live)}`);
		return live;
	};

	test("only a local-frame Queue accepts an affirmative Gallery Save acceptance", () => {
		const request = frameBody([file(), link]);
		const legacy = parseFileRequest(request, "submit");
		expect(legacy).toMatchObject({ derivedVideoFile: true });
		expect(legacy).not.toHaveProperty("acceptTerms");
		expect(parseFileRequest({ ...request, acceptTerms: true }, "submit")).toMatchObject({
			acceptTerms: true,
		});
		for (const acceptTerms of [false, null, "true", 1])
			expect(parseFileRequest({ ...request, acceptTerms }, "submit")).toBeNull();
		expect(parseFileRequest({ ...request, acceptTerms: true }, "review")).toBeNull();
		expect(
			parseDerivedVideoRequest(
				{ ...frameBody([link], "first-frame-to-video"), acceptTerms: true },
				"submit",
			),
		).toBeNull();
		expect(parseFileRequest(body([file()], { acceptTerms: true }), "submit")).toBeNull();
	});

	test("a frame body with a file slot parses to a video file request with its draft as signed", () => {
		const start = stage("a");
		const live = parsed(frameBody([file(start), link]));
		expect(live.slots).toEqual([
			{ kind: "file", stage: start },
			{ kind: "url", url: link },
		]);
		expect(live.draft.frames).toEqual([{ kind: "file" }, link]);
		expect(live.files).toEqual([{ position: 1, stage: start }]);
		expect(live.handles).toEqual([{ stage: start, positions: [1] }]);
		expect(live.uploads).toEqual([{ position: 1, positions: [1], handle: 0 }]);
		expect(live.input).toEqual({ provider: "poyo", model: "h3-max" });
	});

	test("one handle in both slots is one handle and one upload for positions 1 and 2", () => {
		const shared = stage("a");
		const live = parsed(frameBody([file(shared), file(shared)]));
		expect(live.handles).toEqual([{ stage: shared, positions: [1, 2] }]);
		expect(live.uploads).toEqual([{ position: 1, positions: [1, 2], handle: 0 }]);
	});

	test("two handles with one digest share an upload only for matching size and MIME", () => {
		const first = stage("a");
		const second = stage("a");
		const live = parsed(frameBody([file(first), file(second)]));
		expect(live.handles).toEqual([
			{ stage: first, positions: [1] },
			{ stage: second, positions: [2] },
		]);
		expect(live.uploads).toEqual([{ position: 1, positions: [1, 2], handle: 0 }]);
		for (const other of [
			{ ...second, mime: "image/jpeg" },
			{ ...second, size: second.size + 1 },
		]) {
			const different = parsed(frameBody([file(first), { kind: "file", stage: other }]));
			expect(different.uploads.map((upload) => upload.positions)).toEqual([[1], [2]]);
		}
	});

	test("distinct files upload in role order, and one handle naming two copies is invalid", () => {
		const live = parsed(frameBody([file(stage("a")), file(stage("b"))]));
		expect(live.uploads).toEqual([
			{ position: 1, positions: [1], handle: 0 },
			{ position: 2, positions: [2], handle: 1 },
		]);
		const handle = crypto.randomUUID();
		expect(
			parseFileRequest(frameBody([file(stage("a", handle)), file(stage("b", handle))])),
		).toBeNull();
	});

	test("a URL may repeat on a frame body, and the same repeats on an image edit still answer duplicate", () => {
		const shared = stage("a");
		expect(parsed(frameBody([file(shared), link])).slots).toHaveLength(2);
		// Links alone are G8's derived video request, where a repeated link parses too.
		expect(parseFileRequest(frameBody([link, link]))).toBeNull();
		expect(parseDerivedVideoRequest(frameBody([link, link]))).not.toBeNull();
		expect(parseFileRequest(body([file(shared), file(shared)]))).toEqual({
			error: "duplicate",
			positions: [1, 2],
		});
		expect(parseFileRequest(body([file(stage("a")), file(stage("a"))]))).toEqual({
			error: "duplicate",
			positions: [1, 2],
		});
	});

	test("a file slot on text-to-video, a third frame or a placeholder-host URL is invalid", () => {
		const textBody = {
			...frameBody([file()]),
			draft: { ...frameBody([]).draft, operation: "text-to-video", frames: [file()] },
			operationKey: frameKey("text-to-video"),
		};
		expect(parseFileRequest(textBody)).toBeNull();
		expect(parseFileRequest(frameBody([file(), link, link]))).toBeNull();
		expect(parseFileRequest(frameBody([file(), `${filePlaceholder}#2`]))).toBeNull();
		expect(
			parseFileRequest(frameBody([file(), "https://UPLOAD-PLACEHOLDER.example.org./x"])),
		).toBeNull();
		expect(parseFileRequest(frameBody([{ ...file(), extra: 1 }]))).toBeNull();
	});
});

test("only the exact Bria background-removal key accepts a staged WebP", () => {
	const webp = { kind: "file", stage: { ...stage(), mime: "image/webp" } };
	const key = {
		provider: "poyo",
		model: "bria-rmbg-3.0",
		route: "POST /api/generate/submit",
		operation: "image-background-removal",
	};
	const make = (operationKey = key) => ({
		operationKey,
		draft: {
			model: operationKey.model,
			operation: operationKey.operation,
			prompt: "",
			options: {},
			references: [webp],
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	expect(parseFileRequest(make())).toMatchObject({
		derived: true,
		files: [{ stage: { mime: "image/webp" } }],
	});
	expect(parseFileRequest(make({ ...key, operation: "reference-image-edit" }))).toBeNull();
	expect(
		parseFileRequest(make({ ...key, provider: "toapis", route: "POST /v1/images/generations" })),
	).toBeNull();
	expect(parseFileRequest(body([webp]))).toBeNull();
});

test("localized Ideogram edits refuse staged files in every role before Review or Queue", () => {
	const operationKey = {
		provider: "poyo",
		model: "ideogram-v4.6-edit",
		route: "POST /api/generate/submit",
		operation: "localized-mask-image-edit",
	};
	const links = ["source", "mask", "guide"].map((role) => url(`https://media.example.org/${role}`));
	for (const position of [0, 1, 2]) {
		const slots = links.map((link, index) => (index === position ? file() : link));
		const draft = {
			model: operationKey.model,
			operation: operationKey.operation,
			prompt: "Paint the gate",
			options: { quality: "medium", size: "auto", n: 1 },
			references: slots.slice(0, 2),
			guides: slots.slice(2),
		};
		for (const action of ["review", "submit"] as const)
			expect(
				parseFileRequest(
					{ operationKey, draft, count: 1, retryLimit: 0, acceptUnknown: false },
					action,
				),
			).toBeNull();
	}
});
