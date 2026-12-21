import { expect, test } from "bun:test";
import {
	buildSeedreamRequest,
	createSeedreamDraft,
	validateSeedreamDraft,
} from "../../../shared/image-studio/seedream";
import { createClaimAdmission } from "./claims";
import { imagePrefill } from "./image-prefill";
import { bodySnapshot, fieldSnapshot } from "./snapshot";

const key = { provider: "poyo", model: "flux", operation: "reference-image-edit" };

test("a derived row keeps its declared options by wire name, free text apart, and no media", () => {
	const snapshot = fieldSnapshot(
		"image",
		key,
		{ model: "flux", input: { prompt: "  a fan  ", image_urls: ["https://x.example/a.png"] } },
		{
			size: "1024x768",
			aspect_ratio: "3:2",
			n: 3,
			watermark: false,
			negative_prompt: "no blur",
			image_urls: "https://x.example/a.png",
		},
		[
			{ wire: "size", kind: "enum" },
			{ wire: "aspect_ratio", kind: "enum" },
			{ wire: "n", kind: "integer" },
			{ wire: "watermark", kind: "boolean" },
			{ wire: "negative_prompt", kind: "free-text" },
			{ wire: "seed", kind: "integer" },
		],
	);
	expect(snapshot).toEqual({
		studio: "image",
		prompt: "a fan",
		draft: {
			v: 1,
			provider: "poyo",
			model: "flux",
			operation: "reference-image-edit",
			options: { size: "1024x768", aspect_ratio: "3:2", n: 3, watermark: false },
			text: { negative_prompt: "no blur" },
		},
	});
});

test("localized media stay out of Run again even if a field is misdeclared as scalar", () => {
	const key = {
		provider: "poyo",
		model: "ideogram-v4.6-edit",
		operation: "localized-mask-image-edit",
	};
	const links = {
		image_urls: ["https://example.org/source"],
		mask_url: "https://example.org/mask",
		reference_image_urls: ["https://example.org/guide"],
	};
	const input = { prompt: "Edit the gate", ...links, quality: "high" };
	for (const kind of ["enum", "free-text"]) {
		const { draft } = fieldSnapshot("image", key, { input }, input, [
			{ wire: "quality", kind: "enum" },
			{ wire: "mask_url", kind },
		]);
		expect(draft.options).toEqual({ quality: "high" });
		expect(draft.text).toEqual({});
	}
});

test("an operation without a prompt stores NULL", () => {
	expect(
		fieldSnapshot("image", key, { model: "bria", input: { image_urls: [] } }, {}, []).prompt,
	).toBeNull();
});

test("a shipped body keeps its scalars by wire name, leaving out links, media, the filtering flag and the correlation ID", () => {
	const poyo = bodySnapshot("image", key, {
		model: "seedream-5.5",
		input: {
			prompt: "p",
			size: "16:9",
			resolution: "2K",
			enable_safety_checker: false,
			image_urls: ["https://x.example/a.png"],
		},
	});
	expect(poyo.draft.options).toEqual({ size: "16:9", resolution: "2K" });
	const toapis = bodySnapshot(
		"video",
		{ provider: "toapis", model: "seedance", operation: "text-to-video" },
		{
			model: "seedance",
			prompt: "q",
			duration: 5,
			disable_nsfw: false,
			client_business_id: "siluet-1",
			image_with_roles: [{ url: "https://x.example/f.png", role: "first_frame" }],
			poster: "https://x.example/p.png",
			metadata: { watermark: true, output_format: "png" },
		},
	);
	expect(toapis).toEqual({
		studio: "video",
		prompt: "q",
		draft: {
			v: 1,
			provider: "toapis",
			model: "seedance",
			operation: "text-to-video",
			options: { duration: 5, "metadata.watermark": true, "metadata.output_format": "png" },
			text: {},
		},
	});
});

test("a derived row keeps only the non-media option kinds it allowlists", () => {
	const snapshot = fieldSnapshot(
		"video",
		key,
		{ input: { prompt: "p" } },
		{ guidance: 2.5, first_frame: "https://x.example/f.png", mask: "m" },
		[
			{ wire: "guidance", kind: "number" },
			{ wire: "first_frame", kind: "frame" },
			{ wire: "mask", kind: "media" },
		],
	);
	expect(snapshot.draft.options).toEqual({ guidance: 2.5 });
	expect(snapshot.draft.text).toEqual({});
});

test("a shipped body's named free text keeps its text, a link included, and other links are media", () => {
	const snapshot = bodySnapshot(
		"image",
		key,
		{
			model: "m",
			prompt: "p",
			negative_prompt: "https://x.example/blur is not wanted",
			reference: "https://x.example/r.png",
			size: "2K",
		},
		["negative_prompt"],
	);
	expect(snapshot.draft.text).toEqual({ negative_prompt: "https://x.example/blur is not wanted" });
	expect(snapshot.draft.options).toEqual({ size: "2K" });
});

test("no shipped Seedream body sends free text beside its prompt, or a scalar link the snapshot drops", () => {
	const link = /^(?:https?|data|blob|file):/i;
	for (const provider of ["poyo", "toapis"] as const)
		for (const operation of ["generate", "edit"] as const) {
			const draft = createSeedreamDraft(provider, operation);
			draft.prompt = "a folding screen";
			if (operation === "edit")
				draft.references = [
					{ kind: "url", url: "https://media.example.com/a.png", hostname: "media.example.com" },
				];
			const result = validateSeedreamDraft(draft);
			if (!result.ok) throw new Error(`Expected a valid ${provider} ${operation}`);
			const { body } = buildSeedreamRequest(result.input, (reference) =>
				reference.kind === "url" ? reference.url : "[upload]",
			);
			const fields: Record<string, unknown> = "input" in body && body.input ? body.input : body;
			const scalars = Object.entries(fields).filter(
				([name, value]) => name !== "prompt" && name !== "model" && typeof value !== "object",
			);
			// Every scalar link would be dropped as media; a shipped body has none.
			expect(scalars.filter(([, value]) => typeof value === "string" && link.test(value))).toEqual(
				[],
			);
			const snapshot = bodySnapshot("image", key, body);
			expect(snapshot.draft.text).toEqual({});
			for (const [name] of scalars)
				if (!["enable_safety_checker", "disable_nsfw", "client_business_id"].includes(name))
					expect(snapshot.draft.options).toHaveProperty(name);
		}
});

test("closing claim admission refuses new claims and waits for admitted ones", async () => {
	const admission = createClaimAdmission();
	const ticket = admission.enter();
	expect(ticket).not.toBeNull();
	let closed = false;
	const closing = admission.close().then(() => {
		closed = true;
	});
	expect(admission.enter()).toBeNull();
	await Promise.resolve();
	expect(closed).toBe(false);
	ticket?.leave();
	await closing;
	expect(closed).toBe(true);
});

test.each(["generate", "edit"] as const)(
	"Seedream 5.5 %s restores Standard without retaining references",
	(operation) => {
		const source = createSeedreamDraft("toapis", operation);
		source.prompt = "a paper lantern";
		source.options.promptOptimization = "standard";
		if (operation === "edit")
			source.references = [
				{ kind: "url", url: "https://cdn.example.com/private.png", hostname: "cdn.example.com" },
			];
		const valid = validateSeedreamDraft(source);
		if (!valid.ok) throw new Error("Missing draft");
		const { body } = buildSeedreamRequest(valid.input, (ref) =>
			ref.kind === "url" ? ref.url : "",
		);
		const { draft } = bodySnapshot("image", valid.entry.key, body);
		expect(draft.options.optimize_prompt_options).toBe("standard");
		expect(JSON.stringify(draft)).not.toContain("private.png");
		expect(imagePrefill(draft, source.prompt, "poyo").composer).toMatchObject({
			request: { provider: "toapis", options: { promptOptimization: "standard" } },
		});
		const invalid = { ...draft, options: { ...draft.options, optimize_prompt_options: "fast" } };
		expect(imagePrefill(invalid, source.prompt, "toapis").composer).not.toHaveProperty(
			"request.options.promptOptimization",
		);
	},
);
