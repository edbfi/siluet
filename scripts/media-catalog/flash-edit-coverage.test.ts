import { expect, test } from "bun:test";
import {
	flashEditAdmission,
	flashEditReviewEvidence,
} from "../../src/lib/server/providers/toapis/flash-edit";
import { flashEditOperation } from "../../src/lib/shared/media-catalog/registry";
import { contractOptions, coverage } from "./coverage";
import { deriveRows } from "./derive";
import { toapisRows } from "./toapis-derive";
import { flashEditCoverage, toapisVideoCoverageRows } from "./toapis-video-coverage";

test("the approved Flash edit moves one A to C and D only after admission", () => {
	const current = coverage();
	const edit = flashEditCoverage({ ...flashEditReviewEvidence, qualified: true });
	if (!edit) throw new Error("The approved fixture pins did not qualify");
	expect(flashEditCoverage(flashEditAdmission)).toBeNull();
	const after = coverage({
		toapis: [...toapisRows(), ...toapisVideoCoverageRows(), edit.row],
		contract: [...contractOptions(deriveRows()), edit.coverage],
	});
	const key = flashEditOperation.key;
	const own = (candidate?: { provider: string; route: string; operation: string; model: string }) =>
		candidate?.provider === key.provider &&
		candidate.route === key.route &&
		candidate.operation === key.operation &&
		candidate.model === key.model;
	const tags = (result: typeof current) =>
		result.tag.filter(({ key }) => own(key)).map(({ kind }) => kind);
	expect(tags(current)).toEqual(["A"]);
	expect(tags(after)).toEqual(["C", "D"]);
	expect(after.tag.filter(({ key }) => !own(key))).toEqual(
		current.tag.filter(({ key }) => !own(key)),
	);
	expect(after.items.find((item) => own(item) && !item.option)?.state).toBe("contract-covered");
	expect(after.blocking).toEqual({
		...current.blocking,
		A: current.blocking.A - 1,
		C: current.blocking.C + 1,
		D: current.blocking.D + 1,
	});
	expect(after.tagBlocking).toBe(current.tagBlocking + 1);
});
