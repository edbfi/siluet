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
export function c2QualificationFixture() {
	const pins = {
		provider: "1".repeat(64),
		status: "2".repeat(64),
		maker: "3".repeat(64),
		host: "4".repeat(64),
	};
	const candidate = c2Candidate(held, pins);
	const literal = c2Candidate(held, pins, true);
	if (!candidate || !literal) throw new Error("Missing C2 candidate.");
	const issuers = [{ digest: candidate.contract, profile: c2Profile }] as const;
	const qualification = { pins, issuers };
	return { held, qualified: c2Projection(held, qualification), qualification, literal };
}
