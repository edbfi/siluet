import type { RecordedVideoField, VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import { containerNotes } from "../container-notes";
import { countNotes } from "../count-notes";

// Bind the model's reviewed count and container evidence to its page and Save limit.
export const admitted = (
	model: string,
	sha256: string,
	save: { seconds: number; quote: string },
	contract: Pick<
		VideoQueueRow,
		"fixed" | "d4" | "recorded" | "recovery" | "submitObjects" | "submitStatuses" | "wanAudio"
	> & {
		accountRegion?: true;
		accessed?: string;
		/** The page states no container: a reviewed note on a paid check settles it (rule 3). */
		containerChecked?: true;
		/** The page states one output itself, so no one-output note binds it (decision 1). */
		countStated?: true;
	},
) => {
	const note = countNotes.find((candidate) => candidate.model === model);
	const container = containerNotes.find((candidate) => candidate.model === model);
	return {
		page: { accessed: contract.accessed ?? "2026-12-09", sha256 },
		...(contract.accountRegion && { accountRegion: true as const }),
		save: { ...save, basis: "provider" as const },
		count: null,
		// The page states no count: without its reviewed note the row is held for count.
		...(!contract.countStated && {
			countNote: note ? { page: note.page, statusGuide: note.statusGuide } : null,
		}),
		...(contract.containerChecked && {
			containerNote: container
				? {
						record: container.record,
						page: container.page,
						statusGuide: container.statusGuide,
						...(container.recordRanUnder && { recordRanUnder: container.recordRanUnder }),
						...(container.rule7 && { rule7: container.rule7 }),
					}
				: null,
		}),
		...(contract.recovery && { recovery: contract.recovery }),
		...(contract.submitObjects && { submitObjects: contract.submitObjects }),
		...(contract.submitStatuses && { submitStatuses: contract.submitStatuses }),
		...(contract.wanAudio && { wanAudio: contract.wanAudio }),
		fixed: contract.fixed,
		recorded: contract.recorded,
		d4: contract.d4,
		formats: ["mp4"],
		rateKey: model,
		basis: sha256,
	} satisfies Omit<VideoQueueRow, "key" | "prompt" | "fields" | "combinations" | "contract">;
};

// A shared cap is the model-wide item limit that a section other than the field's own states.
export const media = (
	wire: string,
	type: RecordedVideoField["type"],
	line: number,
	quote: string,
	maxItems?: number,
	cap?: readonly [line: number, quote: string],
): RecordedVideoField => ({
	wire,
	type,
	...(maxItems !== undefined && { maxItems }),
	...(cap && { cap: { line: cap[0], quote: cap[1] } }),
	reason: "another operation's media",
	line,
	quote,
});
