import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { bodySnapshot } from "../prompts/snapshot";
import { createDraftBatches } from "./draft-batches";
import { draftReview, fileDraft, parseComposer } from "./draft-review";

const mac = (...parts: unknown[]) =>
	createHmac("sha256", "test").update(JSON.stringify(parts)).digest("hex");
const scope = { owner: "owner", session: "session" };
const editor = { composer: crypto.randomUUID(), revision: 3, attachments: [crypto.randomUUID()] };
const draft = {
	provider: "toapis",
	credentialRevision: 1,
	model: "test",
	operation: "edit",
	route: "/submit",
	contract: null,
	prompt: "test",
	options: {},
	cleaning: { enabled: true, revision: 1 },
	slots: [
		{
			kind: "file",
			role: "guide",
			attachment: editor.attachments[0],
			profile: "image",
			uploadContract: "image",
			stage: {
				draft: crypto.randomUUID(),
				handle: crypto.randomUUID(),
				digest: "0".repeat(64),
				size: 324,
				mime: "image/jpeg",
				transform: "none",
				deadline: 123,
			},
			mode: { revision: 1, rotated: false, width: 32, height: 16 },
		},
	],
} as const;

test("Review binds the numbered transfer and composer without issuing a standalone signature", () => {
	const batches = createDraftBatches(4);
	const reviews = draftReview(batches, mac);
	const original = mac("existing signed Review");
	const reviewed = reviews.issue({ ...scope, ...editor }, draft, original);
	if (typeof reviewed === "string") throw new Error(reviewed);
	expect(reviewed.signature).not.toBe(original);
	const body = { ...editor, terms: reviewed.batch.terms, acceptUploadCost: true };
	const accepted = parseComposer(body, "submit");
	if (!accepted) throw new Error("Missing consent");
	expect(reviews.signature(accepted, original)).toBe(reviewed.signature);
	const slot = body.terms.slots[0];
	for (const change of [
		{ ...body, composer: crypto.randomUUID() },
		{ ...body, attachments: [crypto.randomUUID()] },
		{ ...body, terms: { ...body.terms, batch: crypto.randomUUID() } },
		{ ...body, terms: { ...body.terms, slots: [{ ...slot, copy: 2 }] } },
		{ ...body, terms: { ...body.terms, slots: [{ ...slot, transfer: "share" as const }] } },
	])
		expect(reviews.signature(change, original)).not.toBe(reviewed.signature);
	expect(reviews.binding(accepted, "binding")).not.toBe(
		reviews.binding({ ...accepted, acceptUploadCost: false }, "binding"),
	);
	expect(batches.observe({ ...scope, ...editor, revision: 4 })).toBe("ok");
	expect(reviews.issue({ ...scope, ...editor }, draft, original)).toBe("changed");
	// A replay needs the original accepted binding, even after the composer is gone.
	const binding = reviews.binding(accepted, "binding");
	batches.shutdown();
	expect(reviews.binding(accepted, "binding")).toBe(binding);
});

test("composer input keeps server identity separate, and Queue needs a complete numbered plan", () => {
	expect(parseComposer(editor, "review")).toEqual(editor);
	for (const invalid of [
		{ ...editor, owner: "other" },
		{ ...editor, revision: 1.2 },
		{ ...editor, attachments: ["not an id"] },
		{ ...editor, terms: {} },
	])
		expect(parseComposer(invalid, "review")).toBeNull();
	expect(parseComposer(editor, "submit")).toBeNull();
});

test("ToAPIs provisional and checked drafts bind the current upload endpoint", () => {
	const input = fileDraft(
		editor,
		draft.slots,
		{
			key: draft,
			snapshot: () => bodySnapshot("image", draft, { prompt: draft.prompt }),
			contract: null,
		},
		1,
		draft.cleaning,
	);
	expect(input?.slots[0]).toMatchObject({
		uploadContract: "https://api.toapis.com/v1/uploads/images",
	});
});
