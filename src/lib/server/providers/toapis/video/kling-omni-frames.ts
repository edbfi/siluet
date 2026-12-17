import { isDeepStrictEqual } from "node:util";
import type { VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import { klingOmniFrames } from "../../../../shared/media-catalog/toapis-video-rows";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import inventory from "../video-rows-inventory.json";
import {
	contractDigest,
	frameCatalog,
	frameErrors,
	frameEvidenceChanged,
	frameStatus,
	reference,
} from "./frame-evidence";
import { klingContracts } from "./kling";

const base = klingContracts["kling-v3-omni"];
const source = `${reference}/videos/kling-v3-omni/generation`;
const pins: Record<string, string> = {
	"first-frame-to-video": "f8b85c0de321b594a792cad037cb97e18da8d98c379a265f5f765501e69e1aff",
	"first-and-last-frame-to-video":
		"27bc1b070432ab849e726e382dbffc96573e2070c9e9131d56e43bf78a2aeb63",
};

// Rule 4 carries MP4 alone. The shared response section says "typically"
// generation.task (214), so rule 5 allows either acknowledgement label.
export const klingOmniFrameCandidates = klingOmniFrames.map((row) => {
	const { key } = row;
	const note = { key, page: base.page.sha256, reviewed: "2026-12-16", statusGuide: frameStatus };
	const descriptor = {
		...base,
		...row,
		source,
		catalog: frameCatalog,
		errorGuide: frameErrors,
		submitStatuses: ["", "queued", "in_progress", "completed", "failed"],
		countNote: { ...note, lines: [13, 50, 148, 158, 200, 214, 318], statusLines: [395, 397, 501] },
		recoveryNote: { ...note, lines: [54, 214, 218, 318] },
		framingNote: {
			key,
			page: note.page,
			reviewed: note.reviewed,
			lines: [76, 80, 154, 158],
			quote: "Video aspect ratio.",
		},
		frames: row.frames.map(({ role }, index) => ({
			role,
			index,
			wire: "metadata.image_list",
			quote: "For first/end frame semantics, use `first_frame` or `end_frame`.",
		})),
		recorded: base.recorded?.filter(({ wire }) => wire !== "metadata"),
		rateKey: null,
	} as const;
	return { ...descriptor, contract: contractDigest(descriptor) } satisfies VideoQueueRow;
});

export function klingOmniFrameEvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	if (
		inventory.text.find((entry) => entry.model === row.key.model)?.accessed !==
			base.page.accessed ||
		frameEvidenceChanged(
			row,
			{
				source,
				page: base.page.sha256,
				record: "10ffd9e6a64306fccc36755734d37bc3324c2bff2128faf33dbf41fbc4c38684",
			},
			pins[row.key.operation],
			statusGuide,
		)
	)
		return "Kling v3 Omni frames require current evidence.";
	return null;
}

export function klingOmniFrameBodyProblem(
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	const {
		duration,
		mode,
		aspect_ratio,
		audio,
		watermark,
		"metadata.negative_prompt": negative,
	} = draft.options;
	const image_list = [{ image_url: draft.frames?.[0], type: "first_frame" }];
	if (draft.operation === "first-and-last-frame-to-video")
		image_list.push({ image_url: draft.frames?.[1], type: "end_frame" });
	return !isDeepStrictEqual(body, {
		model: "kling-v3-omni",
		prompt: draft.prompt,
		duration,
		mode,
		aspect_ratio,
		audio,
		watermark,
		disable_nsfw: false,
		metadata: { image_list, ...(negative !== undefined && { negative_prompt: negative }) },
	});
}
