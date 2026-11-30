import { expect, test } from "bun:test";
import { type FileSlot, fileCountLabel, fileStateLabel } from "./file-state.ts";

const slots = (...outcomes: FileSlot["outcome"][]) =>
	outcomes.map((outcome, index) => ({
		position: [1, 3, 4][index],
		outcome,
		label: `reference ${[1, 3, 4][index]}`,
	}));

test("one file keeps its phase wording", () => {
	expect(fileStateLabel("uploaded", slots("stored"))).toBe("File uploaded · preparing edit");
	expect(fileStateLabel("uploading", slots("uploading"))).toBe("Uploading file");
	expect(fileStateLabel("edit-recorded", slots("stored"))).toBeNull();
});

test("several files are labelled from their slots", () => {
	expect(fileStateLabel("claimed", slots("unsent", "unsent", "unsent"))).toBe("Preparing upload");
	expect(fileStateLabel("uploading", slots("stored", "uploading", "unsent"))).toBe(
		"Uploading reference 3 · file 2 of 3",
	);
	expect(fileStateLabel("uploaded", slots("stored", "stored", "unsent"))).toBe(
		"2 of 3 files uploaded",
	);
	expect(fileStateLabel("uploaded", slots("stored", "stored", "stored"))).toBe(
		"3 files uploaded · preparing edit",
	);
	expect(fileStateLabel("stored", slots("stored", "stored", "unsent"))).toBe(
		"2 of 3 files uploaded · edit not sent",
	);
	expect(fileStateLabel("stored", slots("stored", "unusable", "unsent"))).toBe(
		"2 of 3 files uploaded · edit not sent",
	);
	expect(fileStateLabel("editing", slots("stored", "stored", "stored"))).toBe("Submitting edit");
});

test("a second-role job names its uploading slot and counts each role", () => {
	const roles = (labels: string[], ...outcomes: FileSlot["outcome"][]) =>
		outcomes.map((outcome, index) => ({ position: index + 1, outcome, label: labels[index] }));
	expect(
		fileStateLabel(
			"uploading",
			roles(["source image", "reference image 1"], "uploading", "unsent"),
		),
	).toBe("Uploading source image · file 1 of 2");
	expect(
		fileStateLabel(
			"uploading",
			roles(
				["source image", "reference image 1", "reference image 2"],
				"stored",
				"uploading",
				"unsent",
			),
		),
	).toBe("Uploading reference image 1 · file 2 of 3");
	const files = (count: number) => Array.from({ length: count }, (_, index) => index);
	expect(
		fileCountLabel({ references: 1, slots: files(1), sources: { references: 1, guides: 0 } }),
	).toBe("1 source image · 1 file");
	expect(
		fileCountLabel({ references: 2, slots: files(2), sources: { references: 1, guides: 1 } }),
	).toBe("1 source image · 1 reference image · 2 files");
	expect(
		fileCountLabel({ references: 5, slots: files(3), sources: { references: 1, guides: 4 } }),
	).toBe("1 source image · 4 reference images · 3 files");
	// Without roles: today's count.
	expect(fileCountLabel({ references: 3, slots: files(2) })).toBe("3 references · 2 files");
	expect(fileCountLabel({ references: 1, slots: files(1) })).toBe("1 reference · 1 file");
});
