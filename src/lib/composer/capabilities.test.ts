import { expect, test } from "bun:test";
import { type ModelSpec, modelKey } from "#lib/core/model.ts";
import { sketch } from "#lib/core/models.fixture.ts";
import type { JsonSchema } from "#lib/core/schema.ts";
import { capabilitiesOf, inputSummary, priorities } from "./capabilities.ts";

const providers = [
	{ id: "south", name: "South", reservedFields: [], connected: true },
	{ id: "north", name: "North", reservedFields: [], connected: true },
];
const url = { type: "string", format: "uri" } as const;
const taken = (
	id: string,
	properties: JsonSchema["properties"],
	required: string[] = [],
): ModelSpec => ({
	...sketch,
	id,
	input: { type: "object", properties, required },
});
test("says which kinds of file a model takes, also deep inside its options", () => {
	const all = (models: ModelSpec[], reservedFields: string[] = []) => {
		const catalog = capabilitiesOf(
			models,
			providers.map((provider) => ({ ...provider, reservedFields })),
		);
		return [...catalog.values()].map((model) => inputSummary(model) || undefined);
	};
	const deep = taken("sketch-3", {
		shots: { type: "array", items: { type: "object", properties: { video_url: url } } },
		voice_url: url,
		image_url: url,
	});
	expect(all([sketch, deep])).toEqual(["Takes images", "Takes images, video and audio"]);
	expect(all([deep], ["image_url"])).toEqual(["Takes video and audio"]);
	expect(
		all([
			taken("sketch-5", { image_url: { ...url, description: "Any image except animated GIF." } }),
		]),
	).toEqual(["Takes images"]);
	expect(all([taken("sketch-4", { prompt: { type: "string" }, callback_id: url })])).toEqual([
		undefined,
	]);

	// Tiers of a model take the same. Its tasks do not, whatever their shared description lists.
	const shared = { image_url: url };
	expect(all([taken("reel-3/pro", shared), taken("reel-3/standard", shared)])).toEqual([
		"Takes images",
		"Takes images",
	]);
	expect(
		all([taken("reel-3/text-to-video", shared), taken("reel-3/image-to-video", shared)]),
	).toEqual([undefined, undefined]);
	expect(all([taken("reel-3/text-to-video", shared)])).toEqual([undefined]);
	expect(all([taken("reel-3-t2v", shared), taken("reel-3-i2v", shared)])).toEqual([
		undefined,
		undefined,
	]);
	const limited = {
		image_url: url,
		clips: {
			type: "array",
			description: "Clips to follow. Not supported by `reel-3/lite`.",
			items: { type: "object", properties: { video_url: url } },
		},
	} as const;
	// Half an answer would read as the whole one.
	expect(all([taken("reel-3/pro", limited), taken("reel-3/lite", limited)])).toEqual([
		undefined,
		undefined,
	]);
	expect(all([taken("reel-3/pro", limited)])).toEqual([undefined]);
	const forTasks = {
		image_url: { ...url, description: "Image-to-video start frame." },
		clip_url: { ...url, description: "Clip for reference-to-video." },
	} as const;
	for (const task of ["image-to-video", "edit"])
		expect(all([taken(`reel-3/${task}`, forTasks)])).toEqual([undefined]);
	expect(all([taken("reel-3/pro", forTasks)])).toEqual(["Takes images and video"]);
	const extra = { ...limited, clip_url: url };
	expect(all([taken("reel-3/pro", extra), taken("reel-3/lite", extra)])).toEqual([
		"Takes images and video",
		"Takes images and video",
	]);
	expect(
		all([taken("acme/reel-3-image-to-video", shared), taken("acme/sketch-3-edit", shared)]),
	).toEqual(["Takes images", "Takes images"]);
});

test("every filter applies to one variant, including optional media and roles inside a list", () => {
	const dual = taken(
		"dual",
		{
			first_frame_url: url,
			video_url: url,
			voices: {
				type: "object",
				required: ["reference_audio_url"],
				properties: { reference_audio_url: url },
			},
			image_with_roles: {
				type: "array",
				items: {
					type: "object",
					properties: { url, role: { enum: ["last"] } },
				},
			},
		},
		["first_frame_url", "video_url"],
	);
	const edit = { ...dual, operation: "image.edit" };
	const extend = { ...dual, operation: "video.extend" };
	const catalog = capabilitiesOf([edit, extend], providers);
	const info = catalog.get(modelKey(edit));
	expect(info).toEqual({
		inputs: ["image", "video", "audio"],
		required: ["image", "video"],
		roles: ["Edit", "Reference", "First frame", "Last frame"],
	});
	expect(info && inputSummary(info)).toBe("Requires images and video · Takes audio");
	expect([
		...priorities(catalog, ["audio", "video", "Reference", "First frame"], []).keys(),
	]).toEqual([modelKey(edit), modelKey(extend)]);
	expect([...priorities(catalog, ["image", "Last frame", "Extend"], []).keys()]).toEqual([
		modelKey(extend),
	]);
	expect(priorities(catalog, ["Edit", "Extend"], []).size).toBe(0);
});

test("vague file slots, empty lists and sound switches imply no inputs or operations", () => {
	const plain = taken("plain", {
		file_url: url,
		generate_audio: { type: "boolean" },
		reference_image_urls: { type: "array", items: url, maxItems: 0 },
		return_last_frame: { type: "boolean" },
	});
	const catalog = capabilitiesOf([plain], providers);
	expect(catalog.get(modelKey(plain))).toEqual({ inputs: [], required: [], roles: [] });
	expect([...priorities(catalog, [], ["video"]).keys()]).toEqual([modelKey(plain)]);
});

test("a named operation stays distinct even when its task shares a vague list of options", () => {
	const shared = { image_url: url, reference_audio_url: url };
	const text = taken("reel-4/text-to-video", shared);
	const frames = taken("reel-4/first-last-frame-to-video", shared);
	const catalog = capabilitiesOf([text, frames], providers);
	expect(catalog.get(modelKey(text))).toEqual({ inputs: [], required: [], roles: [] });
	expect(catalog.get(modelKey(frames))).toEqual({
		inputs: [],
		required: [],
		roles: ["First frame", "Last frame"],
	});
});

test("one variant can offer both edits and extensions through published choices", () => {
	const fields = {
		video_url: url,
		images: {
			type: "array",
			items: {
				type: "object",
				properties: {
					url,
					role: { type: "string", "x-suggestions": ["first_frame", "reference_image"] },
				},
			},
		},
	} satisfies JsonSchema["properties"];
	const mixed = taken("mixed", {
		...fields,
		task_type: { enum: ["edit", "extend", "auto"] },
	});
	const variants = taken("combined", {
		...fields,
		video_operation: { type: "string", "x-suggestions": ["generate", "edit", "extend"] },
	});
	const limited = taken("limited", {
		...fields,
		video_operation: { enum: ["edit", "extend"], description: "Not supported by some models." },
	});
	const catalog = capabilitiesOf([mixed, variants, limited], providers);
	expect([
		...priorities(catalog, ["video", "Edit", "Extend", "First frame", "Reference"], []).keys(),
	]).toEqual([modelKey(mixed), modelKey(variants)]);
	expect(catalog.get(modelKey(limited))?.roles).toEqual(["Reference", "First frame"]);
});
