import { expect, test } from "bun:test";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import { sha256 } from "../../project";
import { happyWanEvidence } from "./happywan";
import { klingEvidenceFor } from "./kling4";

const catalogV4 = "c7802b7344fb80d3abf1051a8ed880d0ac4dbc25667fa559991e53f367005d80";
const catalogV5 = "c85036a99bc04e9dea87d1210b9405fd2c8abed624804de2dfe419beb73bcf0f";

// Restore the v3 catalog and eight changed Alibaba sections. Every other component,
// including the schema and manual pins, must retain its prior evidence.
function previousMakerEvidence() {
	const evidence = structuredClone(happyWanEvidence);
	const api = {
		"0": "17a9080e11fb0527b70e81bf4d8966ca4b82e2c02861b4324063239b2d7d0416",
		"2": "29f133791997d0a7a0c6b3aa41fd9574faddb95430d9ea8164ea049f8418b840",
		"3": "96bc9fe8d2b8a69a1e2dcb52aaf4cd92af5dfa7273532ba4b54bee968cac4ea8",
		"5": "fcb622d36a575a8d59ae2405374fc3cd6dc823c49dcc26ea2c61337304666c5b",
		"6": "1b8b13622cb52bb22dde32a3ef9fb0c185102ca8b0e7f252f88ddab7e4dae439",
	};
	const guide = {
		"1": "2edb5975c089890c930e01a2877d23ebd48f671ad7b1b81ab50ab91edef58c67",
		"2": "a4e9a96ea69ee767318cf2ee9ac36782bedb4e529569c82d4f4a521726efe2ac",
		"3": "76188cf65f1918f1cb9669d385246263562f30b154038db34595dd8308f6601c",
	};
	for (const [index, sha256] of Object.entries(api))
		evidence.api.sections[Number(index)].sha256 = sha256;
	for (const [index, sha256] of Object.entries(guide))
		evidence.guide.sections[Number(index)].sha256 = sha256;
	return { ...evidence, catalog: catalogV4 };
}

test("HappyWan restores v5 and v4 with their catalogs alone and v3 with the earlier maker sections", () => {
	expect(sha256(canonicalJson(previousMakerEvidence()))).toBe(
		"1a0256fa8f2ae7fa5a4a71e6b7676b7f63a54908aaccaa1289e67eb17548d64f",
	);
	expect(sha256(canonicalJson({ ...happyWanEvidence, catalog: catalogV4 }))).toBe(
		"0221e256978949349df79e5dc3cf72406091ad274229ff45f3eb2068f97162a8",
	);
	expect(sha256(canonicalJson({ ...happyWanEvidence, catalog: catalogV5 }))).toBe(
		"1ccf324a7b1f4ecc5cdcf26bc7a49ebaaaf83880d5debf545e5f8bf831e8a461",
	);
});

test("restoring the earlier catalog hash reproduces the qualified generation evidence", () => {
	const catalog = "75893a2f0d1a356978ce024d7b9cc82c84c49d344b7f5812a57767c761d0ce5d";
	const prior = (evidence: typeof happyWanEvidence | ReturnType<typeof klingEvidenceFor>) =>
		sha256(canonicalJson({ ...evidence, catalog }));
	expect(prior(previousMakerEvidence())).toBe(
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
