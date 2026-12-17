import { expect, test } from "bun:test";
import { jobSuffix, shortJobId } from "./short-id";

test("time-ordered jobs use the random end in labels and filenames", () => {
	for (const version of [6, 7]) {
		const id = `1f1db12d-aabb-${version}def-beef-bbaadeadc0de`;
		expect(jobSuffix(id)).toBe("deadc0de");
		expect(shortJobId(id)).toBe("deadc0de");
	}
	expect(shortJobId("1f1db12d-aabb-4def-beef-bbaadeadc0de")).toBe("1f1db12d");
});
