import { expect, test } from "bun:test";
import { capitalised } from "../text";
import {
	duplicateReferenceSlots,
	labelList,
	localReferenceCap,
	maxReferenceSlots,
	repeatMessage,
	slotLabel,
	stageableReferences,
	uploadLimitMessage,
} from "./references";

const signed = "https://images.example.org/shot%2fa?sig=first&v=1&v=2#detail";
const distinct = "https://images.example.org/shot%2fa?sig=second&v=1&v=2#detail";
const remote = (url: string) => ({ kind: "url" as const, url, hostname: "images.example.org" });

test("reports the first repeated trimmed URL using its positions among all references", () => {
	const references = [
		remote(signed),
		{ kind: "file" as const, file: new File(["image"], "shot.png") },
		remote(distinct),
		remote(`  ${distinct}\t`),
		remote(signed),
	];
	expect(duplicateReferenceSlots(references)).toEqual([3, 4]);
	expect(references[3]).toEqual(remote(`  ${distinct}\t`));
});

test("keeps different signatures and URL spellings distinct even on the same host", () => {
	expect(
		duplicateReferenceSlots([
			remote(signed),
			remote(distinct),
			remote(signed.replace("%2f", "%2F")),
			remote(signed.replace("&v=1&v=2", "&v=2&v=1")),
			remote(signed.replace("#detail", "#other")),
		]),
	).toBeNull();
});

test("stages every local JPEG or PNG in order, unless another file keeps the draft offline", () => {
	const local = (name: string, type: string) => ({
		kind: "file" as const,
		file: new File(["image"], name, { type }),
	});
	const png = local("shot.png", "image/png");
	const jpeg = local("shot.JPEG", "");
	const generic = local("shot.jpg", "application/octet-stream");
	expect(stageableReferences([png])).toEqual([{ position: 1, file: png.file }]);
	expect(stageableReferences([jpeg, remote(signed), generic])).toEqual([
		{ position: 1, file: jpeg.file },
		{ position: 3, file: generic.file },
	]);
	// The same file twice stays visible: the duplicate refusal names both positions.
	expect(stageableReferences([png, png])).toEqual([
		{ position: 1, file: png.file },
		{ position: 2, file: png.file },
	]);
	for (const other of [
		local("shot.webp", "image/webp"),
		local("shot.png", "image/webp"),
		local("shot.gif", ""),
	]) {
		expect(stageableReferences([other])).toBeNull();
		expect(stageableReferences([png, other])).toBeNull();
	}
	expect(stageableReferences([remote(signed)])).toBeNull();
	expect(stageableReferences([])).toBeNull();
});

test("the same attached file in two slots is a duplicate", () => {
	const shared = { kind: "file" as const, file: new File(["image"], "a.png") };
	expect(
		duplicateReferenceSlots([shared, { kind: "file", file: new File(["image"], "a.png") }]),
	).toBeNull();
	expect(duplicateReferenceSlots([remote(signed), shared, shared])).toEqual([2, 3]);
});

test("names the upload limit with the files to replace, in S:59's words", () => {
	expect(localReferenceCap).toBe(10);
	expect(maxReferenceSlots).toBe(16);
	expect(uploadLimitMessage(1)).toBe(
		"Poyo.ai takes at most 10 uploaded files in one request. Replace 1 of them with public image links.",
	);
	expect(uploadLimitMessage(6)).toBe(
		"Poyo.ai takes at most 10 uploaded files in one request. Replace 6 of them with public image links.",
	);
});

test("names each slot by its role, and by position without roles", () => {
	const sources = { references: 1, guides: 4 };
	expect(slotLabel(1, sources)).toBe("source image");
	expect(slotLabel(2, sources)).toBe("reference image 1");
	expect(slotLabel(5, sources)).toBe("reference image 4");
	// Without sources, every site keeps its text today.
	expect(slotLabel(3)).toBe("reference 3");
	expect(slotLabel(3, undefined, "reference image")).toBe("reference image 3");
	// A malformed value, or a position outside it, falls back to the position.
	for (const malformed of [
		{ references: 0, guides: 1 },
		{ references: 1, guides: 5 },
		{ references: 1.5, guides: 0 },
		{ references: 1, guides: -1 },
		{ references: "1", guides: 0 },
		null,
		[],
	])
		expect(slotLabel(2, malformed as never)).toBe("reference 2");
	expect(slotLabel(6, sources)).toBe("reference 6");
	expect(slotLabel(2, { references: 2, guides: 0 })).toBe("source image 2");
});

test("lists slots by role, the source image first, and by position without roles", () => {
	const sources = { references: 1, guides: 3 };
	expect(labelList([1], sources)).toBe("source image");
	expect(labelList([3], sources)).toBe("reference image 2");
	expect(labelList([2, 4], sources)).toBe("reference images 1 and 3");
	expect(labelList([4, 1, 2, 3], sources)).toBe("source image and reference images 1, 2 and 3");
	expect(labelList([1])).toBe("reference 1");
	expect(labelList([1, 2, 3])).toBe("references 1, 2 and 3");
	expect(labelList([1, 2], undefined, "reference image")).toBe("reference images 1 and 2");
	expect(labelList([1, 2], { references: 0, guides: 2 } as never)).toBe("references 1 and 2");
	// A position below 1 or not a whole number is never named by role.
	expect(labelList([0, 2], sources)).toBe("references 0 and 2");
	expect(labelList([-1], sources)).toBe("reference -1");
	expect(labelList([1.5], sources)).toBe("reference 1.5");
	expect(capitalised("source image · Stored")).toBe("Source image · Stored");
	expect(capitalised("")).toBe("");
});

test("one duplicate rule runs across both roles, by global position", () => {
	const file = { kind: "file" as const, file: new File(["image"], "a.png") };
	const sources = { references: 1, guides: 3 };
	expect(duplicateReferenceSlots([remote(signed)], [remote(distinct), remote(signed)])).toEqual([
		1, 3,
	]);
	expect(duplicateReferenceSlots([file], [remote(signed), file])).toEqual([1, 3]);
	expect(
		duplicateReferenceSlots([remote(signed)], [remote(distinct), remote(` ${distinct}`)]),
	).toEqual([2, 3]);
	expect(duplicateReferenceSlots([remote(signed)], [remote(distinct)])).toBeNull();
	expect(repeatMessage(1, 3, sources)).toBe("Reference image 2 repeats the source image.");
	expect(repeatMessage(2, 3, sources)).toBe("Reference image 2 repeats reference image 1.");
	expect(repeatMessage(1, 2, undefined, "reference image")).toBe(
		"Reference image 2 repeats reference image 1.",
	);
});

test("localized roles keep the mask in position two and number guides from one", () => {
	const roles = { references: 1, masks: 1, guides: 3 };
	expect([1, 2, 3, 4, 5, 6].map((p) => slotLabel(p, roles))).toEqual([
		"source image",
		"mask",
		"guide 1",
		"guide 2",
		"guide 3",
		"reference 6",
	]);
	expect(labelList([4, 2, 1], roles)).toBe("source image, mask and guide 2");
	expect(repeatMessage(2, 5, roles)).toBe("Guide 3 repeats the mask.");
	expect(slotLabel(2, { ...roles, guides: 0 })).toBe("mask");
	expect(slotLabel(2, { ...roles, guides: 4 })).toBe("reference 2");
	expect(slotLabel(2, { ...roles, masks: 0 })).toBe("reference 2");
});
