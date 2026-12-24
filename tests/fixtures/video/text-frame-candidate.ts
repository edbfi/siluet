import { deriveRows } from "../../../scripts/media-catalog/derive";
import {
	flux3AutoCandidate,
	shippedRow,
	standardAutoCandidate,
	textFrameCandidate,
} from "../../../scripts/media-catalog/queue-build";
import {
	g14cTextFrameIssuers,
	textFrameIssuer,
} from "../../../src/lib/server/providers/poyo/text-frame-calibrations";
import {
	matchesTextFrameIssuer,
	standardAutoDigest,
	standardFixedDigest,
	type TextFrameModel,
} from "../../../src/lib/server/providers/poyo/text-frame-qualification";
import type { VideoQueueRow } from "../../../src/lib/shared/media-catalog/queue-row";
import { flux3AutoDigest } from "./flux3-auto";
import { textFrameModels } from "./text-frame-cases";

export const measureFluxAuto = process.env.SILUET_G14C_AUTO === "flux3";
export const measureAuto = measureFluxAuto || process.env.SILUET_G14C_AUTO === "1";
export const measurementModels: TextFrameModel[] = measureFluxAuto
	? ["flux-3/text-to-video"]
	: measureAuto
		? ["seedance-2"]
		: textFrameModels;
let rows: ReturnType<typeof deriveRows> | undefined;

export function candidateFor(model: TextFrameModel, auto = measureAuto) {
	rows ??= deriveRows();
	const row = rows.find((entry) => entry.model === model);
	if (model === "flux-3/text-to-video" && auto) {
		const expanded = row && flux3AutoCandidate(row);
		if (
			!expanded ||
			expanded.contract !== flux3AutoDigest ||
			g14cTextFrameIssuers.some((issuer) => issuer.digest === flux3AutoDigest)
		)
			throw Error("Expected the unissued FLUX 3 Auto candidate.");
		return expanded;
	}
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

export function flux3AutoFixture() {
	const model = "flux-3/text-to-video";
	const row = shippedRow(candidateFor(model, true)) as VideoQueueRow;
	return { row, issuer: textFrameIssuer(model, row.contract) };
}
