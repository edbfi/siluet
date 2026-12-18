import { expect, test } from "bun:test";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import { sha256 } from "../../project";
import { happyWanEvidence } from "./happywan";
import { klingEvidenceFor } from "./kling4";

test("the 0460d4a re-pin changes only the catalog hash in the qualified generation evidence", () => {
	const catalog = "75893a2f0d1a356978ce024d7b9cc82c84c49d344b7f5812a57767c761d0ce5d";
	const prior = (evidence: typeof happyWanEvidence | ReturnType<typeof klingEvidenceFor>) =>
		sha256(canonicalJson({ ...evidence, catalog }));
	expect(prior(happyWanEvidence)).toBe(
		"f089a9a861b52ba138ab568c6cf639c33603ebe3efa6237beeb4dfcd119af534",
	);
	expect(prior(klingEvidenceFor("text-to-video"))).toBe(
		"3c28ef10a95bfb5056ec4ef44b9d02209559c59ebe3434f512164420a0422d5a",
	);
	expect(prior(klingEvidenceFor("first-frame-to-video"))).toBe(
		"4084f77c5ed414e1472617d386b00612531b7e916a4eac91fd378b1a12572be6",
	);
	expect(prior(klingEvidenceFor("reference-to-video"))).toBe(
		"930567ba92418d981288edaf3a85fbfe72c42ae1efeb2a75e0db905773bd0060",
	);
});
