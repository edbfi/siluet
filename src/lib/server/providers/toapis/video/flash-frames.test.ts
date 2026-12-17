import { expect, test } from "bun:test";
import {
	buildToapisDerivedVideoBody,
	createDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import {
	flashFrameBodyProblem,
	flashFrameCandidates,
	flashFrameEvidenceProblem,
} from "./flash-frames";
import { contractDigest } from "./frame-evidence";

for (const row of flashFrameCandidates) {
	test(`Flash ${row.key.operation} requires its reviewed count, framing and status evidence`, () => {
		expect(flashFrameEvidenceProblem(row)).toBeNull();
		expect(flashFrameEvidenceProblem(row, "0".repeat(64))).toBeTruthy();
		const { countNote, contract, ...rest } = row;
		expect(flashFrameEvidenceProblem({ ...rest, contract })).toBeTruthy();
		const changed = { ...rest, countNote, fixed: { ...row.fixed, aspect_ratio: "16:9" } };
		expect(
			flashFrameEvidenceProblem({ ...changed, contract: contractDigest(changed) }),
		).toBeTruthy();
	});
}
test("Flash checks the filled paired body against both signed links and the fixed output fields", () => {
	const row = flashFrameCandidates.find(
		({ key }) => key.operation === "first-and-last-frame-to-video",
	);
	if (!row) throw Error("Missing paired frames");
	const draft = createDerivedVideoDraft(row, "boat", [
		"http://images.example.com/one.jpg",
		"https://images.example.com/two.png?sig=two",
	]);
	const body = buildToapisDerivedVideoBody(row, draft);
	expect(flashFrameBodyProblem(row, body, draft)).toBeFalse();
	expect(
		flashFrameBodyProblem(
			row,
			{ ...body, image_with_roles: [...(body.image_with_roles as unknown[])].reverse() },
			draft,
		),
	).toBeTrue();
	expect(flashFrameBodyProblem(row, { ...body, return_last_frame: true }, draft)).toBeTrue();
});
