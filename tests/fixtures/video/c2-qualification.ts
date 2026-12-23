import { c2AutoRow } from "../../../scripts/media-catalog/c2-auto";
import { deriveRows } from "../../../scripts/media-catalog/derive";
import { queueRow, shippedRow } from "../../../scripts/media-catalog/queue-build";
import {
	c2Admission,
	c2Candidate,
	c2Key,
	c2Profile,
	c2Projection,
} from "../../../src/lib/server/providers/poyo/c2-qualification";
import { currentC2, videoQueueRowFor } from "../../../src/lib/server/providers/poyo/video-queue";
import { canonicalJson } from "../../../src/lib/shared/media-catalog/canonical";
import type { VideoQueueRow } from "../../../src/lib/shared/media-catalog/queue-row";

/** Rebuild the pre-admission control on the current catalog and OpenAPI pins. */
function c2HeldRow() {
	const row = deriveRows().find((row) => row.model === c2Key.model);
	const base = row && queueRow(row, c2Key.operation, { qualification: null });
	if (!base || typeof base === "string") throw Error("Missing Seedance 2.5 text row.");
	return shippedRow(base) as VideoQueueRow;
}

const held = c2HeldRow();

/** Hosted checks must run on the issued projection. Only the held control is rebuilt. */
export function c2ProductionRows() {
	const qualified = videoQueueRowFor(c2Key);
	const candidate = c2Projection(held, currentC2);
	if (
		!qualified ||
		candidate === held ||
		qualified.contract !== c2Admission.digest ||
		canonicalJson(qualified) !== canonicalJson(candidate)
	)
		throw Error("C2 production row does not match the reviewed candidate.");
	return { held, qualified };
}

/** Preserve the synthetic #259 calibration identity independently of the real issuance. */
export function c2QualificationFixture(base = held) {
	const pins = {
		provider: "1".repeat(64),
		status: "2".repeat(64),
		maker: "3".repeat(64),
		host: "4".repeat(64),
	};
	const candidate = c2Candidate(base, pins);
	const literal = c2Candidate(base, pins, true);
	if (!candidate || !literal) throw new Error("Missing C2 candidate.");
	const issuers = [
		{ digest: candidate.contract, profile: c2Profile, heldDigest: base.contract },
	] as const;
	const qualification = { pins, issuers };
	return { held: base, qualified: c2Projection(base, qualification), qualification, literal };
}

// Pin the expanded pre-admission row, synthetic control and prospective issuer
// separately. Neither expanded issuer appears in production's c2Issuers.
export const c2AutoDigests = {
	heldDigest: "5824c497e9aa1d96618bb7005fca717cda4440a2a72bca67b9e9d6c5895c3328",
	fixtureDigest: "9479ab462e7d9088ad8fb596573980a07574601d4d69d395531b9ccbdc3de70c",
	admissionDigest: "d4bf2a2215a6eb18ccb57f43755c2fd3c8ee42d9b80b4df03c2db4e26fdbbb3d",
};

export function c2AutoFixture() {
	const held = c2AutoRow();
	if (!held) throw Error("Missing C2 Auto evidence.");
	const { qualified, qualification } = c2QualificationFixture(held);
	const admission = c2Candidate(held, currentC2.pins);
	if (
		!admission ||
		held.contract !== c2AutoDigests.heldDigest ||
		qualified.contract !== c2AutoDigests.fixtureDigest ||
		admission.contract !== c2AutoDigests.admissionDigest ||
		canonicalJson({ ...qualified, contract: admission.contract }) !== canonicalJson(admission)
	)
		throw Error("C2 Auto candidate changed.");
	return { held, qualified, qualification, admission };
}
