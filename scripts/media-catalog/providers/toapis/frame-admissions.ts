import {
	isFrameOperation,
	operationRoles,
} from "../../../../src/lib/shared/media-catalog/frame-roles";
import { isHappyWanKey } from "../../../../src/lib/shared/media-catalog/happywan";
import {
	miniLocalFrameKey,
	toapisVideoRows,
} from "../../../../src/lib/shared/media-catalog/toapis-video-rows";
import { sameKey } from "../../assignment";
import type { CoverageItem } from "../../coverage/items";

/** G11b frame slots are reported separately from the family-level B-local qualification. */
export function toapisFrameAdmissions(items: readonly CoverageItem[]) {
	return items.flatMap((item) => {
		if (
			item.option !== undefined ||
			item.provider !== "toapis" ||
			!isFrameOperation(item.operation)
		)
			return [];
		const { provider, model, route, operation, state } = item;
		const key = { provider, model, route, operation };
		const row = toapisVideoRows.find((candidate) => sameKey(candidate.key, key));
		const local = row && "localFrames" in row && row.localFrames;
		const followOn = sameKey(key, {
			...miniLocalFrameKey,
			operation: "first-and-last-frame-to-video",
		});
		const links = state === "verified" || state === "contract-covered" ? "Queue" : state;
		return operationRoles[operation].map((slot) => ({
			...key,
			slot,
			links,
			files: local
				? "Queue (JPEG or PNG)"
				: followOn
					? "Held (follow-on)"
					: isHappyWanKey(key)
						? "Pending"
						: "Held",
		}));
	});
}

export function toapisFrameAdmissionsTable(items: readonly CoverageItem[]) {
	return [
		"| Model | Route | Operation | Slot | Public link | Local file |",
		"| --- | --- | --- | --- | --- | --- |",
		...toapisFrameAdmissions(items).map(
			({ model, route, operation, slot, links, files }) =>
				`| \`${model}\` | \`${route}\` | \`${operation}\` | ${slot === "start" ? "Starting frame" : "Ending frame"} | ${links} | ${files} |`,
		),
	].join("\n");
}
