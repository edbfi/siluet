import { expect, test } from "bun:test";
import {
	buildToapisDerivedVideoBody,
	createDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { contractDigest } from "./frame-evidence";
import {
	seedance2FrameBodyProblem,
	seedance2FrameCandidates,
	seedance2FrameEvidenceProblem,
} from "./seedance-2-frames";

for (const row of seedance2FrameCandidates) {
	test(`${row.key.model} ${row.key.operation} binds its own count and framing decision`, () => {
		expect(seedance2FrameEvidenceProblem(row)).toBeNull();
		expect(seedance2FrameEvidenceProblem(row, "0".repeat(64))).toBeTruthy();
		const { contract, countNote, ...rest } = row;
		expect(seedance2FrameEvidenceProblem({ ...rest, contract })).toBeTruthy();
		const other = seedance2FrameCandidates.find(
			(candidate) =>
				candidate.key.operation === row.key.operation && candidate.key.model !== row.key.model,
		);
		if (!other) throw Error("Missing other edition");
		const changed = { ...rest, countNote: other.countNote };
		expect(
			seedance2FrameEvidenceProblem({ ...changed, contract: contractDigest(changed) }),
		).toBeTruthy();
	});
}

test("Standard paired frames preserve signed order and distinguish absent settings from zero and false", () => {
	const row = seedance2FrameCandidates.find(
		({ key }) => key.operation === "first-and-last-frame-to-video" && key.model === "seedance-2",
	);
	if (!row) throw Error("Missing Standard paired frames");
	const draft = createDerivedVideoDraft(row, "boat", [
		"https://images.example.com/one.jpg",
		"https://images.example.com/two.png?sig=two",
	]);
	const body = buildToapisDerivedVideoBody(row, draft);
	expect(seedance2FrameBodyProblem(row, body, draft)).toBeFalse();
	for (const change of [
		{ seed: 0 },
		{ watermark: false },
		{ output_format: "mp4" },
		{ image_with_roles: [...(body.image_with_roles as unknown[])].reverse() },
	]) {
		expect(seedance2FrameBodyProblem(row, { ...body, ...change }, draft)).toBeTrue();
	}
});
