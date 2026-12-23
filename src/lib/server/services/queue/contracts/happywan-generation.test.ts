import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { generationV1 } from "./happywan-generation-v1";
import { generationV2 } from "./happywan-generation-v2";
import { generationV3 } from "./happywan-generation-v3";
import { generationV4 } from "./happywan-generation-v4";
import { generationV5 } from "./happywan-generation-v5";
import { generationV7 } from "./happywan-generation-v7";
import { generationV8 } from "./happywan-generation-v8";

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
	expect(digest(generationV4)).toBe(
		"b924b019644a4c7c604b2b1c7353d102dd0ca30a2178a81dc1abdf0d121fb37b",
	);
	expect(digest(generationV5)).toBe(
		"ecbb28038b12f34bb206f74acb3f96113c58bf181cf9e04c69cd545fdcf2f977",
	);
	expect(digest(generationV7)).toBe(
		"8e73c0b0962dad24df27990d75ada6aea312f2dce2039f8e3ff866e41f6f3bff",
	);
	expect(digest(generationV8)).toBe(
		"d4ea96c06df47b7482107db24ea35be71b2ac54e5b9224c295ea40466a2385e3",
	);
	expect(generationV8.rows.poyo).toEqual(generationV7.rows.poyo);
	expect(generationV8.providerEvidence).toEqual(generationV7.providerEvidence);
	expect(generationV5.rows.toapis).not.toEqual(generationV4.rows.toapis);
	expect(generationV5.providerEvidence.toapis).toEqual(generationV4.providerEvidence.toapis);
});
