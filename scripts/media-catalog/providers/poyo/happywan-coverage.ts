import { videoQueueRowFor } from "../../../../src/lib/server/providers/poyo/video-queue";
import {
	isFrameOperation,
	operationRoles,
} from "../../../../src/lib/shared/media-catalog/frame-roles";
import {
	isPoyoHappyWan,
	poyoHappyWanModels,
} from "../../../../src/lib/shared/media-catalog/poyo-happywan";
import type { Key } from "../../assignment";
import type { CoverageItem } from "../../coverage/items";
import type { DerivedOption } from "../../derived-row";

export function happyWanOption(
	key: Key & { verified: boolean },
	option: DerivedOption,
	slice: string,
	covered: "verified" | "contract-covered" | null,
): CoverageItem[] | undefined {
	const base = { ...key, slice, option: option.field };
	if (
		key.provider === "poyo" &&
		poyoHappyWanModels.some((id) => id === key.model) &&
		key.operation === "video-edit" &&
		option.field === "duration"
	)
		return [
			{
				...base,
				state: "pending",
				values: "-1",
				reason: "Source-following duration is reserved for video edits.",
			},
		];
	if (covered && isPoyoHappyWan(key)) {
		if (option.field === "output_format" || option.field === "return_last_frame")
			return [
				{
					...base,
					state: "pending",
					envelope: true,
					values: option.field === "output_format" ? '"mov"' : "true",
					reason:
						option.field === "output_format"
							? "MOV is outside Gallery’s MP4 profile"
							: "Returning the last frame adds a JPEG alongside the video",
				},
			];
		if (option.field === "reference_task_type")
			return key.operation === "reference-to-video"
				? [
						{
							...base,
							state: "pending",
							values: '"auto"',
							reason: "Automatic selection of reference mode remains pending.",
						},
					]
				: [];
	}
}

export function poyoFrameAdmissions(items: readonly CoverageItem[]) {
	return items.flatMap((item) => {
		if (item.option !== undefined || !isPoyoHappyWan(item) || !isFrameOperation(item.operation))
			return [];
		const { provider, model, route, operation, state } = item;
		const links = state === "verified" || state === "contract-covered" ? "Queue" : state;
		const local = videoQueueRowFor({
			provider: "poyo",
			model,
			route: "POST /api/generate/submit",
			operation,
		})?.localFrames;
		return operationRoles[operation].map((slot) => ({
			provider,
			model,
			route,
			operation,
			slot,
			links,
			files: local ? "Queue" : "Held",
		}));
	});
}
