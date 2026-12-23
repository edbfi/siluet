import { deriveRows } from "../../../scripts/media-catalog/derive";
import { c2AutoRow, queueRow, shippedRow } from "../../../scripts/media-catalog/queue-build";
import { c2AutoCalibration } from "../../../src/lib/server/providers/poyo/c2-calibration";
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

const row = deriveRows().find((row) => row.model === c2Key.model);
if (!row) throw Error("Missing Seedance 2.5 text row.");

/** Rebuild the pre-admission control on the current catalog and OpenAPI pins. */
const base = queueRow(row, c2Key.operation, { qualification: null });
if (typeof base === "string") throw Error("Missing held C2 row.");
const held = shippedRow(base) as VideoQueueRow;

/** Check the packaged issuance against the measured row and rebuild the fixed fallback independently. */
export function c2ProductionRows() {
	const qualified = videoQueueRowFor(c2Key);
	const fixed = c2Projection(held, currentC2);
	const auto = c2AutoFixture();
	if (
		!qualified ||
		fixed.contract !== c2Admission.digest ||
		qualified.contract !== auto.admission.contract ||
		canonicalJson(qualified) !== canonicalJson(c2Projection(auto.held, currentC2))
	)
		throw Error("C2 production row does not match the reviewed candidate.");
	return { held, fixed, qualified };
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

/** Recompute the three measured digests. The synthetic issuer stays in this fixture. */
export function c2AutoFixture() {
	const held = c2AutoRow({ row });
	if (!held) throw Error("Missing C2 Auto evidence.");
	const { qualified, qualification } = c2QualificationFixture(held);
	const admission = c2Candidate(held, currentC2.pins);
	if (
		!admission ||
		held.contract !== c2AutoCalibration.heldDigest ||
		qualified.contract !== c2AutoCalibration.fixtureDigest ||
		admission.contract !== c2AutoCalibration.admissionDigest ||
		canonicalJson({ ...qualified, contract: admission.contract }) !== canonicalJson(admission)
	)
		throw Error("C2 Auto candidate changed.");
	return { held, qualified, qualification, admission };
}
