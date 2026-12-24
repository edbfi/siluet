import { deriveRows } from "../../../scripts/media-catalog/derive";
import {
	shippedRow,
	standardAutoCandidate,
	textFrameCandidate,
} from "../../../scripts/media-catalog/queue-build";
import { g14cTextFrameIssuers } from "../../../src/lib/server/providers/poyo/text-frame-calibrations";
import {
	matchesTextFrameIssuer,
	standardAutoDigest,
	standardFixedDigest,
	type TextFrameModel,
} from "../../../src/lib/server/providers/poyo/text-frame-qualification";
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
		(model === "seedance-2" &&
			candidate.contract !== (auto ? standardAutoDigest : standardFixedDigest)) ||
		!g14cTextFrameIssuers.some((issuer) =>
			matchesTextFrameIssuer(issuer, model, candidate.contract),
		)
	)
		throw new Error(`Missing exact G14c issuance for ${model}.`);
	return candidate;
}

export function standardFixedFixture() {
	return shippedRow(candidateFor("seedance-2", false)) as VideoQueueRow;
}
