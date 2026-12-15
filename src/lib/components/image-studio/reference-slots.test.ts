import { expect, test } from "bun:test";
import { createGuideDraft, createReferenceDraft } from "#lib/shared/image-studio/composer-draft.ts";
import type { SeedreamReference } from "#lib/shared/image-studio/references.ts";
import {
	moveReference,
	type ReferenceSlots,
	removeReference,
	setReference,
} from "./reference-slots.ts";

const url = (name: string): SeedreamReference => ({
	kind: "url",
	url: `https://img.example/${name}.png`,
	hostname: "img.example",
});
const slotsOf = (max: number): ReferenceSlots => {
	const draft = createReferenceDraft();
	return { references: [], draft, slots: draft.slots, max, preview: 0 };
};

test("a one-reference row keeps one slot: filling it adds none, and removing it leaves an empty one to focus", () => {
	const slots = slotsOf(1);
	setReference(slots, 0, url("a"));
	expect(slots.references).toHaveLength(1);
	expect(slots.draft.slots).toHaveLength(1);
	const focus = removeReference(slots, 0);
	expect(slots.references).toEqual([]);
	expect(slots.draft.slots).toHaveLength(1);
	expect(focus).toBe(slots.draft.slots[0].key);
	expect(slots.preview).toBe(0);
});

test("removing a reference with no slot after it focuses nothing instead of throwing", () => {
	// A row whose cap is already reached by its references and slots leaves no slot to refill.
	const slots: ReferenceSlots = {
		...slotsOf(0),
		draft: { slots: [], nextIdentity: 0 },
		slots: [],
	};
	expect(removeReference(slots, 0)).toBeNull();
});

test("slots follow the row's maximum, with one empty slot until it is reached", () => {
	const slots = slotsOf(3);
	setReference(slots, 0, url("a"));
	setReference(slots, 1, url("b"));
	expect(slots.draft.slots).toHaveLength(3);
	setReference(slots, 2, url("c"));
	expect(slots.draft.slots).toHaveLength(3);
	expect(slots.preview).toBe(2);
	// Removing the middle one focuses the slot that takes its place and keeps the preview on it.
	slots.preview = 1;
	const next = slots.draft.slots[2].key;
	expect(removeReference(slots, 1)).toBe(next);
	expect(slots.references.map((reference) => reference.kind === "url" && reference.url)).toEqual([
		"https://img.example/a.png",
		"https://img.example/c.png",
	]);
	expect(slots.preview).toBe(1);
	expect(slots.draft.slots).toHaveLength(3);
});

test("replacing a reference gives its slot a new identity, and a move carries the slot with it", () => {
	const slots = slotsOf(10);
	setReference(slots, 0, url("a"));
	setReference(slots, 1, url("b"));
	const [first] = slots.draft.slots;
	const identity = first.identity;
	setReference(slots, 0, url("c"), "private");
	expect(first.identity).not.toBe(identity);
	expect(first.privateName).toBe("private");
	slots.preview = 0;
	expect(moveReference(slots, 0, 1)).toBe(first);
	expect(slots.draft.slots[1]).toBe(first);
	expect(slots.preview).toBe(1);
	// The last reference cannot move past the empty slot.
	expect(moveReference(slots, 1, 1)).toBeNull();
});

test("source and guide slots draw from one identity counter, so no two share a key or letter", () => {
	const draft = createGuideDraft();
	expect(draft.slots).toHaveLength(1);
	expect(draft.guides).toHaveLength(1);
	const guides = draft.guides ?? [];
	const source: ReferenceSlots = { references: [], draft, slots: draft.slots, max: 1, preview: 0 };
	const guide: ReferenceSlots = { references: [], draft, slots: guides, max: 4, preview: 0 };
	setReference(source, 0, url("source"));
	setReference(guide, 0, url("g1"));
	setReference(guide, 1, url("g2"));
	// The source stays one slot; the guides keep one empty slot until their maximum.
	expect(draft.slots).toHaveLength(1);
	expect(guides).toHaveLength(3);
	const identities = [...draft.slots, ...guides].map(({ identity }) => identity);
	const keys = [...draft.slots, ...guides].map(({ key }) => key);
	expect(new Set(identities).size).toBe(identities.length);
	expect(new Set(keys).size).toBe(keys.length);
	// Replacing the source takes a fresh identity from the same counter.
	setReference(source, 0, url("other"));
	expect(identities).not.toContain(draft.slots[0].identity);
	expect(moveReference(guide, 0, 1)?.identity).toBe(identities[1]);
	expect(removeReference(guide, 0)).toBe(guides[0].key);
	expect(guide.references).toHaveLength(1);
});

test("a later element follows filled views even when a full group regains an empty slot", () => {
	const state = slotsOf(4);
	state.draft.elements = [{ key: 1, slots: state.slots, views: state.references }];
	for (const name of ["front", "left", "right", "back"])
		setReference(state, state.references.length, url(name));
	state.preview = 4;
	removeReference(state, 1);
	expect(state.slots).toHaveLength(4);
	expect(state.preview).toBe(3);
});

test("removing the source image keeps a previewed guide when the group keeps its slot count", () => {
	// A source group of one keeps its empty slot, so a guide previewed after it stays put.
	const slots = slotsOf(1);
	setReference(slots, 0, url("source"));
	slots.preview = 2;
	removeReference(slots, 0);
	expect(slots.draft.slots).toHaveLength(1);
	expect(slots.preview).toBe(2);
});

test("removing a source from a larger source group moves a previewed guide back by one", () => {
	// No catalog row has more than one source image yet; a group of three loses its spare slot.
	const slots = slotsOf(3);
	setReference(slots, 0, url("first"));
	setReference(slots, 1, url("second"));
	expect(slots.draft.slots).toHaveLength(3);
	slots.preview = 4;
	removeReference(slots, 0);
	expect(slots.draft.slots).toHaveLength(2);
	expect(slots.preview).toBe(3);
});
