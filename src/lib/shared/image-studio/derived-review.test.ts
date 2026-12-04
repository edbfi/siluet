import { expect, test } from "bun:test";
import { poyoAccessNote, toapisAccessNote } from "../media-catalog/eligibility";
import { d4Disclosure } from "../media-catalog/filtering";
import { queueRows } from "../media-catalog/image-queue";
import type { ImageQueueRow } from "../media-catalog/queue-row";
import { derivedWording, samePathSentence } from "./derived-review";

const poyo = (model: string) =>
	queueRows.find(
		(row) => row.key.model === model && row.key.operation === "text-to-image",
	) as ImageQueueRow;
/** The same ID as a ToAPIs row typed from its page, as G10a's descriptors build it. */
const asToapis = (row: ImageQueueRow, d4: ImageQueueRow["d4"]): ImageQueueRow => ({
	...row,
	key: { ...row.key, provider: "toapis", route: "POST /v1/images/generations" },
	d4,
	page: {
		url: "https://docs.toapis.com/docs/en/api-reference/images/minimax-h3-image/generation",
		accessed: "2026-12-04",
		sha256: "9b34e37d".padEnd(64, "0"),
	},
	saveBound: { mode: "pixels", maxPixels: 20_000_000 },
});

test("a ToAPIs row's Review names its page, its D4 wording and ToAPIs access; the Poyo.ai row of the same ID names Poyo.ai's", () => {
	const h3 = poyo("minimax-h3-image");
	const ofPoyo = derivedWording(h3);
	expect(ofPoyo.samePath).toBe(samePathSentence);
	expect(ofPoyo.access).toBe(poyoAccessNote);

	const open = derivedWording(asToapis(h3, { d4: "open-absent" }));
	expect(open.samePath).toBe(
		"Same request path as verified Seedream 5.5 on ToAPIs. Options from ToAPIs' page read on 2026-12-04 (9b34e37). This model was not tested individually.",
	);
	expect(open.d4).toEqual([d4Disclosure("toapis")]);
	expect(open.access).toBe(toapisAccessNote);
	// A declared ToAPIs row binds no disclosure.
	expect(derivedWording(asToapis(h3, { d4: "declared" })).d4).toEqual([]);
});

test("a verified Poyo.ai representative's sentence never names the ToAPIs row of the same ID", () => {
	// qwen-image-2.1 is Poyo.ai's verified boolean and integer representative.
	const qwen = poyo("qwen-image-2.1");
	expect(derivedWording(qwen).samePath).toContain("qwen-image-2.1 is verified on Poyo.ai");
	expect(derivedWording(asToapis(qwen, { d4: "open-absent" })).samePath).not.toContain(
		"verified on Poyo.ai",
	);
});
