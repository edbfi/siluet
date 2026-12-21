import sharp from "sharp";

// Ideogram 4.6 Images (multi-output image sets spec, S1). Pages read anonymously on 2026-12-08:
// https://docs.poyo.ai/api-manual/image-series/ideogram-v4-6.md
//   d75ca432044607b6546d3e9ba9de1a2e852c0bdc699c8756bc3543a40ebb7366
//   :37 "`n` (integer): Number of images, `1` to `8`. Default is `1`."
//   :61 "When the task is `finished`, `files` contains one entry per generated image, each with
//        `file_url` and `file_type: image`."
// https://docs.poyo.ai/api-manual/image-series/ideogram-v4-6-edit.md
//   2ef31917bc26a43b8a076f806a261684b27e6d8ceb9c39ca2c29e4150c92685d
//   :52 "`n` (integer): Number of results, `1` to `8`. Default is `1`."
//   :66 "… `files` contains one entry per edited image, each with `file_url` and `file_type: image`."
// Pinned catalog `ec73207`, both rows' `n` text: "Each delivered image is charged; undelivered
// images are refunded." Neither page states the output type, an order or an expiry; the status
// guide (`task-management/status.md`, 26a5e20eb2ab053d…) keeps files for 3 days.
export const ideogramTask = "ideogram-set-fixture";
export const ideogramPrompt = "Three postcards of one harbour town: dawn, noon and dusk.";

/** The exact text-to-image body for `n` images on the composer's preselected options. */
export const ideogramSubmit = (n: number) => ({
	model: "ideogram-v4.6",
	input: { prompt: ideogramPrompt, quality: "medium", size: "auto", n },
});

// Link-only edits use the localized roles and fixed options in catalog/references.ts
// (ideogramMaskEvidence). Guide order deliberately differs from lexical order.
const key = {
	provider: "poyo",
	model: "ideogram-v4.6-edit",
	route: "POST /api/generate/submit",
	operation: "localized-mask-image-edit",
} as const;
const source = "https://media.example.org/photo.jpg?sig=x%2By&v=1&v=2#view";
const mask = "https://media.example.org/mask.png";
const guides = [
	"https://guide.example.org/c",
	"https://guide.example.org/a",
	"https://guide.example.org/b",
];
const link = (url: string) => ({ kind: "url", url }) as const;
const options = { quality: "medium", size: "auto", n: 1 };
const draft = {
	model: key.model,
	operation: key.operation,
	prompt: "Paint the gate",
	options,
	references: [link(source), link(mask)],
};
const submit = (n: number, withGuides = n !== 1) => ({
	model: "ideogram-v4.6-edit",
	input: {
		prompt: "Paint the gate",
		quality: "medium",
		size: "auto",
		context_window: "auto",
		edit_precision: "high",
		image_urls: [source],
		mask_url: mask,
		...(withGuides && { reference_image_urls: guides }),
		n,
	},
});

export const ideogramMask = { key, source, mask, guides, link, draft, submit };

// Deliberately reverse lexical path order: delivery order is the array order.
export const ideogramPaths = [
	"/result/ideogram-set/c.png",
	"/result/ideogram-set/b.jpg",
	"/result/ideogram-set/a.webp",
] as const;
export const ideogramUrls = ideogramPaths.map(
	(path) => `https://93.184.216.34${path}?sig=private-ideogram-fixture`,
);
export const ideogramFiles = ideogramUrls.map((file_url) => ({ file_type: "image", file_url }));
export const ideogramAck = () => Response.json({ code: 200, data: { task_id: ideogramTask } });
export const ideogramRejected = () =>
	Response.json({ code: 400, error: { type: "validation_error" } }, { status: 400 });
export const ideogramUncertain = () => new Response(null, { status: 502 });
export const ideogramThrottled = () =>
	Response.json(
		{ code: 429, error: { type: "rate_limit_error" } },
		{ status: 429, headers: { "retry-after": "15" } },
	);
export const ideogramStatus = (
	status = "finished",
	files: unknown = ideogramFiles,
	task_id = ideogramTask,
	credits_amount = 36,
) => Response.json({ code: 200, data: { task_id, status, files, credits_amount } });
export const ideogramUnavailable = () => Response.json({ code: 404 }, { status: 404 });

/** One PNG, one JPEG and one still WebP, in delivery order: the types Gallery verifies. */
export const ideogramImages = async () => {
	const image = (background: string) =>
		sharp({ create: { width: 96, height: 64, channels: 3, background } });
	return [
		{ bytes: await image("#d9c7a3").png().toBuffer(), mime: "image/png", extension: "png" },
		{ bytes: await image("#5d8aa8").jpeg().toBuffer(), mime: "image/jpeg", extension: "jpg" },
		{ bytes: await image("#3b3355").webp().toBuffer(), mime: "image/webp", extension: "webp" },
	] as const;
};

export const imageDelivery = (bytes: Buffer, mime: string) =>
	new Response(new Uint8Array(bytes), {
		headers: { "content-type": mime, "content-length": String(bytes.length) },
	});
