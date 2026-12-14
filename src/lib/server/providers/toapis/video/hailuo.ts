import { createHash } from "node:crypto";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { hailuo02Key, hailuo23Key, isHailuoText } from "../../../../shared/media-catalog/hailuo";
import type { RecordedVideoField, VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import refused from "../MiniMax-Hailuo-02.check.json";
import { videoStatusGuide } from "../video-status-guide";
import { admitted, media } from "./contract";

// https://docs.toapis.com/docs/en/api-reference/videos/minimax-hailuo/generation.md
// https://docs.toapis.com/docs/en/api-reference/videos/minimax-hailuo-2.3/generation.md
// Both acknowledge video and poll generation.task (168/153). Neither offers request lookup.
// These exact text keys use the separate count and MP4 checks under G11a rules 1–3.
const pages = {
	[hailuo02Key.model]: "d83b376f3b1ff59dcaae35422ab6579e7068d52963f96893a4d59dd214ad7733",
	[hailuo23Key.model]: "75dc932f62542b63b5b37b99586f0925d3ef48e23040168940a7321ca12a6f8b",
} as const;

// 2026-12-09: HTTP 400, code 2013, no ID. 11.6 credits remain provisional.
// This binds only the refused 512P × 6 s pair. The retry alone established MP4.
const refusal = {
	record: "e06dedb438adce211da2dc5309d07b85cffeb4a51de4442e3b652ac91229e430",
	page: "d83b376f3b1ff59dcaae35422ab6579e7068d52963f96893a4d59dd214ad7733",
	statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
};
const digest = createHash("sha256").update(canonicalJson(refused)).digest("hex");

export function hailuoEvidenceProblem(row: VideoQueueRow, guide: string = videoStatusGuide.sha256) {
	if (!isHailuoText(row.key)) return null;
	const note = row.refusedTier;
	const pin =
		row.key.model === hailuo02Key.model ? pages[hailuo02Key.model] : pages[hailuo23Key.model];
	if (
		row.page?.sha256 === pin &&
		row.countNote &&
		row.containerNote &&
		(row.key.model !== hailuo02Key.model
			? !note
			: note &&
				note.record === digest &&
				note.record === refusal.record &&
				note.page === row.page?.sha256 &&
				note.page === refused.page.sha256 &&
				note.statusGuide === guide &&
				note.statusGuide === refused.statusGuide.sha256)
	)
		return null;
	return "Queue waits for a review of this Hailuo model’s generation and status evidence.";
}

function contract(model: keyof typeof pages) {
	const standard = model === hailuo02Key.model;
	const controls = standard ? 104 : 91;
	const recorded: RecordedVideoField[] = [
		media("image_urls", "string[]", standard ? 72 : 73, "First frame image URL array.", 1),
		{
			wire: "metadata",
			type: "object",
			reason: "held",
			line: standard ? 86 : 87,
			quote: "Extended parameters.",
		},
		{
			wire: "metadata.prompt_optimizer",
			type: "boolean",
			reason: "held",
			default: true,
			line: controls + 4,
			quote: "Auto-optimize prompt.",
		},
		{
			wire: "metadata.fast_pretreatment",
			type: "boolean",
			reason: "held",
			default: false,
			line: controls + 10,
			quote: "Shorten prompt optimization time.",
		},
		{
			wire: "metadata.aigc_watermark",
			type: "boolean",
			reason: "held",
			default: false,
			line: controls + 16,
			quote: "Whether to add watermark to the generated video.",
		},
		...["callback_url", "metadata.callback_url"].map((wire) => ({
			wire,
			type: "string" as const,
			reason: "callback" as const,
			line: controls + 20,
			quote: "ToAPIs final Task Webhook",
		})),
	];
	if (standard)
		recorded.push(
			media(
				"metadata.last_frame_image",
				"string",
				92,
				"Last frame image URL for **first-last-frame generation mode**.",
			),
		);
	return admitted(
		model,
		pages[model],
		{ seconds: 10, quote: "Options: `6` or `10`" },
		{
			accessed: "2026-12-14",
			fixed: { disable_nsfw: false },
			d4: { d4: "open-absent" },
			containerChecked: true,
			recovery: "uncorrelated",
			submitObjects: ["video"],
			recorded,
		},
	);
}

export const hailuoContracts = {
	[hailuo02Key.model]: { ...contract(hailuo02Key.model), refusedTier: refusal },
	[hailuo23Key.model]: contract(hailuo23Key.model),
};
