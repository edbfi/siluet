import { expect, test } from "bun:test";
import { videoQueueRowFor as serverRowFor } from "../../server/providers/poyo/video-queue";
import { toapisVideoQueueRowFor } from "../../server/providers/toapis/video-rows";
import type { QueueKey } from "../media-catalog/queue-row";
import {
	type VideoComposerRow,
	videoComposerRows,
	videoQueueRowFor,
	videoQueueRows,
} from "../media-catalog/video-queue";
import { offersCell } from "./cells";
import {
	buildDerivedVideoBody,
	buildToapisDerivedVideoBody,
	checkVideoFields,
	chooseVideoOption,
	createDerivedVideoDraft,
	frameValueLabel,
	refusalReason,
	rowPromptLimit,
	selectableValue,
	validateDerivedVideoDraft,
	videoChangeAnnouncement,
} from "./derived-video";
import { offerLastFrame } from "./happywan-pair";

test("only ToAPIs HappyWan text gains an optional last-frame checkbox without changing the catalog", () => {
	const changed = videoComposerRows.filter((row) => offerLastFrame(row) !== row);
	expect(changed.map((row) => row.key)).toEqual([
		{
			provider: "toapis",
			model: "happywan",
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
		},
	]);
	const [row] = changed;
	if (!row) throw new Error("Missing HappyWan text row.");
	const fields = [...row.fields];
	expect(offerLastFrame(row).fields).toEqual([
		...fields,
		{ wire: "return_last_frame", kind: "boolean", optional: true },
	]);
	expect(row.fields).toEqual(fields);
});

const keyOf = (model: string): QueueKey<"text-to-video"> => ({
	provider: "poyo",
	model,
	route: "POST /api/generate/submit",
	operation: "text-to-video",
});
function rowOf(model: string) {
	const row = videoQueueRowFor(keyOf(model));
	if (!row) throw new Error(`${model} is not a video queue row.`);
	return row;
}
/** The server's whole row, which builds the body: text-to-video, or another operation's key. */
function serverRowOf(model: string, key: QueueKey = keyOf(model)) {
	const row = serverRowFor(key);
	if (!row) throw new Error(`${model} is not a server video queue row.`);
	return row;
}

test("each row starts on an offered cell or a documented omission and sends its frame choices", () => {
	for (const row of videoQueueRows) {
		// A frame row's draft carries one public link per slot (G8), and a reference row its
		// fewest references (G8b).
		const draft = createDerivedVideoDraft(
			row,
			row.key.model === "pixverse-v7" && row.references
				? "@image1 over dunes"
				: "A kite over dunes",
			row.frames?.map((_, index) => `https://frames.example.com/${index}.png`),
			row.references &&
				Array.from(
					{ length: row.references.min },
					(_, index) => `https://references.example.com/${index}.png`,
				),
		);
		const museStart =
			row.key.model === "muse-video-2" && row.key.operation === "first-frame-to-video";
		if (!museStart)
			expect([row.key.model, offersCell(row.cells, draft.options)]).toEqual([row.key.model, true]);
		const validated = validateDerivedVideoDraft(row, draft);
		if (!validated.ok) throw new Error(`${row.key.model}: ${JSON.stringify(validated.errors)}`);
		// The server's whole row accepts the composer's draft unchanged.
		const server = serverRowOf(row.key.model, row.key);
		expect(validateDerivedVideoDraft(server, draft)).toEqual(validated);
		const body = buildDerivedVideoBody(server, validated.draft);
		for (const wire of row.cells?.fields ?? []) {
			if (museStart && wire === "aspect_ratio") expect(body.input).not.toHaveProperty(wire);
			else expect(body.input).toHaveProperty(wire);
		}
	}
});

test("Seedance 2.6 text accepts up to 30 whole seconds at 720p without media or safety fields", () => {
	const row = serverRowOf("seedance-2.6");
	const draft = createDerivedVideoDraft(row, "🌲".repeat(1000));
	const options = { ...draft.options, duration: 30, generate_audio: false };
	expect(validateDerivedVideoDraft(row, { ...draft, options }).ok).toBeTrue();
	for (const change of [
		{ prompt: `${draft.prompt}x` },
		{ frames: [] },
		{ references: [] },
		...[
			{ resolution: "1080p" },
			{ resolution: "4k" },
			{ enable_safety_checker: false },
			{ reference_video_urls: [] },
			...[-1, 3, 4.5, 31].map((duration) => ({ duration })),
		].map((fields) => ({ options: { ...options, ...fields } })),
	])
		expect(validateDerivedVideoDraft(row, { ...draft, ...change }).ok).toBeFalse();
});

test("Runway guidance flags malformed Unicode in both the prompt and the image link", () => {
	const row = videoQueueRowFor({ ...keyOf("runway-gen-4.5"), operation: "reference-to-video" });
	if (!row) throw new Error("Missing Runway reference row.");
	const draft = createDerivedVideoDraft(row, "A kite \uD800", undefined, [
		"https://references.example.com/\uD800.png",
	]);
	expect(checkVideoFields(row, draft).errors).toEqual({
		prompt: "Enter valid Unicode text.",
		"reference-1": "Enter valid Unicode text.",
	});
});

test("the composer and server both reject options from another video row", () => {
	const row = rowOf("veo3.1-lite");
	const draft = createDerivedVideoDraft(row, "A kite over dunes");
	draft.options.unrelated = true;
	const errors = { options: "Use only this model's options." };
	expect(validateDerivedVideoDraft(serverRowOf(row.key.model), draft)).toEqual({
		ok: false,
		errors,
	});
	expect(checkVideoFields(row, draft).errors).toEqual(errors);
});

test("only offered cells are selectable: a held ratio is disabled beside its tier, and a held tier never", () => {
	const veo = rowOf("veo3.1-lite");
	const options = createDerivedVideoDraft(veo).options;
	// Both 4k cells are held, so 4k is never selectable.
	expect(selectableValue(veo, options, "resolution", "4k")).toBe(false);
	expect(selectableValue(veo, options, "resolution", "1080p")).toBe(true);
	const turbo = rowOf("h3-max-turbo");
	const at1080 = { ...createDerivedVideoDraft(turbo).options, resolution: "1080p" };
	expect(selectableValue(turbo, at1080, "aspect_ratio", "21:9")).toBe(false);
	expect(selectableValue(turbo, at1080, "aspect_ratio", "1:1")).toBe(true);
	// Choosing 1080p on 21:9 moves the ratio to the first one offered at 1080p, and says so.
	const on21 = {
		...createDerivedVideoDraft(turbo).options,
		aspect_ratio: "21:9",
		resolution: "768p",
	};
	const chosen = chooseVideoOption(turbo, on21, "resolution", "1080p");
	expect(offersCell(turbo.cells, chosen.options)).toBe(true);
	expect(chosen.options.resolution).toBe("1080p");
	expect(chosen.changes).toEqual([
		{ wire: "aspect_ratio", from: "21:9", to: chosen.options.aspect_ratio },
	]);
	expect(
		validateDerivedVideoDraft(turbo, {
			...createDerivedVideoDraft(turbo, "x"),
			options: { ...on21, resolution: "1080p" },
		}),
	).toMatchObject({
		ok: false,
		errors: { aspect_ratio: expect.stringContaining("21:9") },
	});
});

test.each(["flux-3.1/text-to-video", "flux-3.1-fast/text-to-video"])(
	"%s resets Auto to 4:3 and announces the change at 1080p",
	(model) => {
		const row = rowOf(model);
		const auto = {
			...createDerivedVideoDraft(row).options,
			resolution: "720p",
			aspect_ratio: "auto",
		};
		const { options, changes } = chooseVideoOption(row, auto, "resolution", "1080p");
		expect(options).toEqual({ ...auto, resolution: "1080p", aspect_ratio: "4:3" });
		expect(videoChangeAnnouncement(changes, "resolution", "1080p")).toMatch(
			/Aspect ratio changed from auto to 4:3.*1080p/i,
		);
	},
);

test("explicit pixel dimensions render as frames in the composer", () => {
	expect(frameValueLabel("size", "1920*1080")).toBe("1920×1080 frame");
	expect(frameValueLabel("aspect_ratio", "832*480")).toBe("832×480 frame");
	expect(frameValueLabel("aspect_ratio", "16:9")).toBe("16:9");
	expect(frameValueLabel("resolution", "1080p")).toBe("1080p");
});

test("the prompt follows the row's limit, and fields render from the projection", () => {
	const row: VideoComposerRow = rowOf("veo3.1-lite");
	const draft = createDerivedVideoDraft(row);
	expect(Object.keys(draft.options).sort()).toEqual(row.fields.map(({ wire }) => wire).sort());
	// A silent row keeps Siluet's 4,000-byte envelope.
	expect(validateDerivedVideoDraft(row, { ...draft, prompt: "é".repeat(2001) })).toMatchObject({
		ok: false,
		errors: { prompt: "Shorten the prompt to 4,000 UTF-8 bytes." },
	});
	expect(validateDerivedVideoDraft(row, { ...draft, prompt: "" })).toMatchObject({ ok: false });
	expect(validateDerivedVideoDraft(row, { ...draft, prompt: "é".repeat(2000) })).toMatchObject({
		ok: true,
	});
});

test("happy-horse allows 2,500 code points with any Han character and 5,000 without", () => {
	const row = rowOf("happy-horse");
	const draft = createDerivedVideoDraft(row);
	const han = "猫".repeat(2500);
	expect(rowPromptLimit(row, han)).toEqual({ maxCodePoints: 2500, maxBytes: 10000 });
	expect(rowPromptLimit(row, "a".repeat(5000))).toEqual({ maxCodePoints: 5000, maxBytes: 20000 });
	expect(validateDerivedVideoDraft(row, { ...draft, prompt: han })).toMatchObject({ ok: true });
	expect(validateDerivedVideoDraft(row, { ...draft, prompt: `${han}猫` })).toMatchObject({
		ok: false,
		errors: { prompt: "Shorten the prompt to 2,500 characters." },
	});
	// One Han character among Latin text brings the limit to 2,500.
	expect(
		validateDerivedVideoDraft(row, { ...draft, prompt: `${"a".repeat(2500)}猫` }),
	).toMatchObject({ ok: false, errors: { prompt: "Shorten the prompt to 2,500 characters." } });
	expect(validateDerivedVideoDraft(row, { ...draft, prompt: "a".repeat(5000) })).toMatchObject({
		ok: true,
	});
	// Every other row's limit ignores the script.
	expect(rowPromptLimit(rowOf("happy-horse-1.1"), han)).toEqual(
		rowPromptLimit(rowOf("happy-horse-1.1"), ""),
	);
});

test("a combination the row refuses is disabled, and a choice that refuses another value moves it", () => {
	const ltx = rowOf("ltx-2.5-fast");
	const at4k = { ...createDerivedVideoDraft(ltx).options, resolution: "4k", aspect_ratio: "16:9" };
	expect(selectableValue(ltx, at4k, "duration", 12)).toBe(false);
	expect(selectableValue(ltx, at4k, "duration", 10)).toBe(true);
	const long = { ...createDerivedVideoDraft(ltx).options, duration: 12, aspect_ratio: "16:9" };
	const chosen = chooseVideoOption(ltx, long, "fps", 50);
	expect(chosen.options).toMatchObject({ fps: 50, duration: 6 });
	expect(chosen.changes).toEqual([{ wire: "duration", from: 12, to: 6 }]);
});

test("G8: PixVerse's first frame limits the composer's prompt to 2,048 characters, its text to 5,000", () => {
	const frame = videoQueueRowFor({
		...keyOf("pixverse-v6-max"),
		operation: "first-frame-to-video",
	});
	if (!frame) throw new Error("PixVerse's first frame does not queue.");
	expect(rowPromptLimit(frame, "x")).toEqual({ maxCodePoints: 2048, maxBytes: 8192 });
	expect(rowPromptLimit(rowOf("pixverse-v6-max"), "x")).toEqual({
		maxCodePoints: 5000,
		maxBytes: 20000,
	});
});

test("G8: Kling 4.0 Flash's first frame takes a blank prompt, and a fixed 720p never reaches the browser", () => {
	const key = { ...keyOf("kling-4.0-flash"), operation: "first-frame-to-video" } as const;
	const composer = videoQueueRowFor(key);
	const server = serverRowFor(key);
	if (!composer || !server) throw new Error("Kling's first frame does not queue.");
	expect(composer.cells).toBeUndefined();
	expect(server.fixed).toEqual({ resolution: "720p" });
	const draft = createDerivedVideoDraft(composer, "  ", ["https://frames.example.com/a.png"]);
	for (const row of [composer, server]) {
		const validated = validateDerivedVideoDraft(row, draft);
		expect(validated).toMatchObject({ ok: true, draft: { prompt: "" } });
	}
	const validated = validateDerivedVideoDraft(server, draft);
	if (!validated.ok) throw new Error("Kling's draft does not validate.");
	expect(buildDerivedVideoBody(server, validated.draft).input).toEqual({
		duration: 3,
		image_urls: ["https://frames.example.com/a.png"],
		resolution: "720p",
	});
});

test("G16: Seedance 2 text keeps 1080p when selecting the qualified 21:9 ratio", () => {
	const seedance = rowOf("seedance-2");
	const start = createDerivedVideoDraft(seedance).options;
	expect(start).toMatchObject({ resolution: "1080p", aspect_ratio: "1:1" });
	const wide = chooseVideoOption(seedance, start, "aspect_ratio", "21:9");
	expect(wide.options).toMatchObject({ resolution: "1080p", aspect_ratio: "21:9" });
	expect(wide.changes).toEqual([]);
});

test("Mini text scalars require exact types and preserve omitted request bytes", () => {
	const row = toapisVideoQueueRowFor({
		provider: "toapis",
		model: "seedance-2-mini",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	});
	if (!row) throw new Error("Missing Mini row");
	const base = {
		...row,
		fields: row.fields.filter(({ wire }) => wire !== "seed" && wire !== "watermark"),
	};
	const selected = {
		...base,
		fields: [
			...base.fields,
			{ wire: "seed", kind: "integer", min: -1, max: 4_294_967_295, optional: true },
			{ wire: "watermark", kind: "boolean", optional: true },
		],
	} as const;
	const draft = createDerivedVideoDraft(selected, "A blue clock rotates.");
	const omitted = validateDerivedVideoDraft(selected, draft);
	if (!omitted.ok) throw new Error("An omitted seed and watermark must validate");
	expect(JSON.stringify(buildToapisDerivedVideoBody(selected, omitted.draft))).toBe(
		JSON.stringify(buildToapisDerivedVideoBody(base, createDerivedVideoDraft(base, draft.prompt))),
	);
	for (const seed of [-1, 0, 4_294_967_295]) {
		for (const watermark of [false, true]) {
			const checked = validateDerivedVideoDraft(selected, {
				...draft,
				options: { ...draft.options, seed, watermark },
			});
			if (!checked.ok) throw new Error("Documented scalars must validate");
			expect(buildToapisDerivedVideoBody(selected, checked.draft)).toMatchObject({
				seed,
				watermark,
			});
		}
	}
	for (const [wire, invalid] of [
		["seed", ["", "0", null, -2, 4_294_967_296, 1.5, Number.MAX_SAFE_INTEGER + 1]],
		["watermark", ["", "false", null, 0]],
		["duration", [-1, 0, null]],
	] as const) {
		for (const value of invalid) {
			const checked = validateDerivedVideoDraft(selected, {
				...draft,
				options: { ...draft.options, [wire]: value },
			});
			expect(checked).toMatchObject({ ok: false, errors: { [wire]: expect.any(String) } });
		}
	}
});

test("ToAPIs happyhorse-1.1 refuses a prompt containing `<|` or `|>`, and allows 5,000 characters", () => {
	const row = toapisVideoQueueRowFor({
		provider: "toapis",
		model: "happyhorse-1.1",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	});
	if (!row) throw new Error("Missing happyhorse-1.1.");
	const draft = createDerivedVideoDraft(row, "A horse gallops at dawn");
	expect(validateDerivedVideoDraft(row, draft)).toMatchObject({ ok: true });
	for (const prompt of ["A <|horse", "A horse|> gallops", "<|>"])
		expect(validateDerivedVideoDraft(row, { ...draft, prompt })).toEqual({
			ok: false,
			errors: {
				prompt: "Remove “<|” and “|>” from the prompt: ToAPIs refuses them for this model.",
			},
		});
	// A lone `<` or `|` is fine.
	expect(validateDerivedVideoDraft(row, { ...draft, prompt: "a < b | c > d" })).toMatchObject({
		ok: true,
	});
	expect(validateDerivedVideoDraft(row, { ...draft, prompt: "a".repeat(5000) })).toMatchObject({
		ok: true,
	});
	expect(validateDerivedVideoDraft(row, { ...draft, prompt: "a".repeat(5001) })).toMatchObject({
		ok: false,
		errors: { prompt: "Shorten the prompt to 5,000 characters." },
	});
	// No other row refuses them.
	const mini = toapisVideoQueueRowFor({
		provider: "toapis",
		model: "seedance-2-mini",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	});
	if (!mini) throw new Error("Missing Mini.");
	expect(
		validateDerivedVideoDraft(mini, { ...createDerivedVideoDraft(mini), prompt: "A <|horse|>" }),
	).toMatchObject({ ok: true });
});

test("H3 Max refuses a watermark at 1080P: moving to 1080P turns it off, and at 1080P it is not offered", () => {
	const row = toapisVideoQueueRowFor({
		provider: "toapis",
		model: "MiniMax-H3-Max",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	});
	if (!row) throw new Error("Missing MiniMax-H3-Max.");
	const at768 = { ...createDerivedVideoDraft(row).options, resolution: "768P", watermark: true };
	// 768P takes a watermark.
	expect(selectableValue(row, at768, "watermark", true)).toBe(true);
	expect(refusalReason(row, at768, "watermark", true)).toBeNull();
	// Moving to 1080P resets it to off and says so.
	expect(chooseVideoOption(row, at768, "resolution", "1080P")).toEqual({
		options: { ...at768, resolution: "1080P", watermark: false },
		changes: [{ wire: "watermark", from: true, to: false }],
	});
	// The announcement says on and off, as the rest of the composer does.
	const moved = chooseVideoOption(row, at768, "resolution", "1080P");
	expect(videoChangeAnnouncement(moved.changes, "resolution", "1080P")).toBe(
		"Watermark changed from on to off, which this model offers with 1080P.",
	);
	expect(frameValueLabel("watermark", true)).toBe("on");
	expect(frameValueLabel("watermark", false)).toBe("off");
	// At 1080P a watermark is not offered, with the composer's reason.
	const at1080 = { ...at768, resolution: "1080P", watermark: false };
	expect(selectableValue(row, at1080, "watermark", true)).toBe(false);
	expect(selectableValue(row, at1080, "watermark", false)).toBe(true);
	expect(refusalReason(row, at1080, "watermark", true)).toBe(
		"This model does not offer watermark with a 1080P resolution.",
	);
	// The validator gives the same reason for a forged draft.
	expect(
		validateDerivedVideoDraft(row, {
			...createDerivedVideoDraft(row, "A boat"),
			options: { ...at1080, watermark: true },
		}),
	).toEqual({
		ok: false,
		errors: { watermark: "This model does not offer watermark with a 1080P resolution." },
	});
});
