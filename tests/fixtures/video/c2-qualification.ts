import {
	c2Candidate,
	c2Key,
	c2Profile,
	c2Projection,
} from "../../../src/lib/server/providers/poyo/c2-qualification";
import { videoQueueRowFor } from "../../../src/lib/server/providers/poyo/video-queue";

/** Synthetic evidence for the real held row. Queue and Save receive independent copies on restart. */
export function c2QualificationFixture() {
	const held = videoQueueRowFor(c2Key);
	if (!held) throw new Error("Missing Seedance 2.5 text row.");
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
