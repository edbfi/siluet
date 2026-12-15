import { expect, test } from "bun:test";
import {
	flashEditAdmission,
	flashEditBlocker,
	measuredFlashEvidence,
} from "../../src/lib/server/providers/toapis/flash-edit";
import { flashEditOperation } from "../../src/lib/shared/media-catalog/registry";
import { contractOptions, coverage, sameKey } from "./coverage";
import { deriveRows } from "./derive";
import { toapisRows } from "./toapis-derive";
import { flashEditCoverage, toapisVideoCoverageRows } from "./toapis-video-coverage";

test("the measured Flash edit requires all four pins and leaves public sources held", () => {
	expect(flashEditBlocker(flashEditAdmission)).toBeString();
	const pins = measuredFlashEvidence();
	expect(flashEditCoverage(pins)?.coverage).toBeDefined();
	for (const pin of ["page", "pricingGuide", "statusGuide", "uploadGuide"])
		expect(flashEditCoverage({ ...pins, [pin]: "0".repeat(64) })).toMatchObject({
			row: { countHeld: true },
			coverage: null,
		});
});

test("the held public source alone keeps the measured Flash edit in C", () => {
	const row = flashEditCoverage(measuredFlashEvidence())?.row;
	if (!row) throw new Error("Missing measured Flash edit");
	const options = row.options.filter(({ field }) => field === "video_with_roles[].url");
	const result = coverage({ toapis: [{ ...row, options }] });
	expect(result.tag.filter(({ key }) => key && sameKey(key, flashEditOperation.key))).toMatchObject(
		[{ kind: "C", reason: expect.stringContaining("public source links") }],
	);
});

test("the measured Flash edit moves only its own A to C and D", () => {
	const after = coverage();
	const key = flashEditOperation.key;
	const own = (candidate?: { provider: string; route: string; operation: string; model: string }) =>
		candidate?.provider === key.provider &&
		candidate.route === key.route &&
		candidate.operation === key.operation &&
		candidate.model === key.model;
	const current = coverage({
		toapis: [
			...toapisRows(),
			...toapisVideoCoverageRows().filter(
				({ model, operations }) => model !== key.model || !operations.includes(key.operation),
			),
		],
		contract: contractOptions(deriveRows()).filter(({ key }) => !own(key)),
	});
	const tags = (result: typeof current) =>
		result.tag.filter(({ key }) => own(key)).map(({ kind }) => kind);
	expect(tags(current)).toEqual(["A"]);
	expect(tags(after)).toEqual(["C", "D"]);
	expect(after.tag.filter(({ key }) => !own(key))).toEqual(
		current.tag.filter(({ key }) => !own(key)),
	);
	expect(after.items.find((item) => own(item) && !item.option)?.state).toBe("contract-covered");
});
