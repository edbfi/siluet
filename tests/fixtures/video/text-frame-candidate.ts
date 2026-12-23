import { deriveRows } from "../../../scripts/media-catalog/derive";
import { shippedRow, textFrameCandidate } from "../../../scripts/media-catalog/queue-build";
import { standardAutoCandidate } from "../../../scripts/media-catalog/standard-text-auto";
import {
	textFrameIssuer,
	textFrameIssuers,
} from "../../../src/lib/server/providers/poyo/text-frame-calibrations";
import type { TextFrameModel } from "../../../src/lib/server/providers/poyo/text-frame-qualification";
import type { VideoQueueRow } from "../../../src/lib/shared/media-catalog/queue-row";
import { textFrameModels } from "./text-frame-cases";

export const measureAuto = process.env.SILUET_G14C_AUTO === "1";
export const measurementModels: TextFrameModel[] = measureAuto ? ["seedance-2"] : textFrameModels;
let rows: ReturnType<typeof deriveRows> | undefined;

export function candidateFor(model: TextFrameModel, auto = measureAuto) {
	rows ??= deriveRows();
	const row = rows.find((entry) => entry.model === model);
	const candidate = row && (auto ? standardAutoCandidate(row) : textFrameCandidate(row));
	if (!candidate) throw new Error(`Missing exact G14c candidate for ${model}.`);
	if (
		auto &&
		(candidate.contract !== "d3a22e9cbc3e6eca8f27d28ff42132019d90a6aa78c5d99d348188424e7861ac" ||
			textFrameIssuers.some(({ digest }) => digest === candidate.contract))
	)
		throw new Error("Unexpected G14c Auto digest or production issuance.");
	return candidate;
}

export function standardAutoFixture() {
	const candidate = candidateFor("seedance-2", true);
	return {
		row: shippedRow(candidate) as VideoQueueRow,
		issuer: textFrameIssuer("seedance-2", candidate.contract),
	};
}
