import { expect, test } from "bun:test";
import type { SeedreamReference } from "#lib/shared/image-studio/references.ts";
import { createReferenceDraft } from "./draft-context.ts";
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
const slotsOf = (max: number): ReferenceSlots => ({
	references: [],
	draft: createReferenceDraft(),
	max,
	preview: 0,
});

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
	const slots: ReferenceSlots = { ...slotsOf(0), draft: { slots: [], nextIdentity: 0 } };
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
