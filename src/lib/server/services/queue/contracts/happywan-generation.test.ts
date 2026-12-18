import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { generationV1 } from "./happywan-generation-v1";
import { generationV2 } from "./happywan-generation-v2";

test("HappyWan reader pins stay fixed when the issuing catalog changes", () => {
	const digest = (pins: typeof generationV1) =>
		createHash("sha256").update(canonicalJson(pins)).digest("hex");
	expect(digest(generationV1)).toBe(
		"9895b9c6b16b5f2acba443ec0647906c9130dedf223a60e8161d6b75da7ce2a2",
	);
	expect(digest(generationV2)).toBe(
		"216e7d8d172bf8e46b53fce9d14b31bd21a743a2a62ebc8dfc32fa199d012ec7",
	);
});
