import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { generationV1 } from "./happywan-generation-v1";
import { generationV2 } from "./happywan-generation-v2";
import { generationV3 } from "./happywan-generation-v3";

test("HappyWan reader pins stay fixed when the issuing catalog changes", () => {
	const digest = (pins: typeof generationV1) =>
		createHash("sha256").update(canonicalJson(pins)).digest("hex");
	expect(digest(generationV1)).toBe(
		"63bdfaa740b55bb9ea828022e80021ed5ac97a102d7436a4639a4b2c29f97153",
	);
	expect(digest(generationV2)).toBe(
		"c9b6733b723ccffd610ddb68af48cc370f08e66612c8477337cf2cbc2439f4e5",
	);
	expect(digest(generationV3)).toBe(
		"52549128687f456327c2b146296a26c9631b8d758bd6ca61d6eeb5e69b421806",
	);
});
