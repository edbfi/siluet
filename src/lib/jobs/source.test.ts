import { expect, test } from "bun:test";
import { newAttachmentId } from "#lib/core/attachment.ts";
import { filePage } from "./file-page.ts";
import { draftSource } from "./source.ts";

test("the selected sibling follows its job, and an orphan opens itself in Gallery", () => {
	expect(filePage("a/b", "one & two")).toBe("/jobs/a%2Fb?file=one%20%26%20two");
	expect(filePage(undefined, "a#2")).toBe("/gallery?file=a%232");
	expect(filePage("running")).toBe("/jobs/running");
});

test("a saved frame is identifiable while waiting, after placement and when brought in twice", () => {
	const frame = {
		id: newAttachmentId(),
		name: "Shore.webp",
		kind: "image",
		saved: { id: "shore", type: "image/webp", size: 20 },
	} as const;
	const other = { ...frame, id: newAttachmentId(), saved: { ...frame.saved, id: "other" } };
	const draft = { values: { prompt: "Keep this", start: frame.id }, attachments: [frame, other] };
	const start = { id: "shore", type: "image/webp", name: "Shore.webp" };
	expect(draftSource(draft)).toMatchObject({ item: { id: "other" }, waiting: true });
	expect(draftSource(draft, frame.id)).toEqual({ item: start, waiting: false });
	expect(draftSource({ ...draft, values: {} }, frame.id)).toEqual({ item: start, waiting: true });
	expect(draftSource({ ...draft, attachments: [] }, frame.id)).toBeUndefined();
});
