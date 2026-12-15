import type {
	ReferenceDraft,
	ReferenceSlotDraft,
} from "#lib/shared/image-studio/composer-draft.ts";
import type { SeedreamReference } from "#lib/shared/image-studio/references.ts";

/**
 * One group of an edit's chosen references, in order, with the slots it works on and the previewed
 * position within it. Slots follow the group's maximum, with one empty slot until it is reached.
 * Identities come from the draft, which a source group and a guide group share.
 */
export type ReferenceSlots = {
	references: SeedreamReference[];
	draft: ReferenceDraft;
	slots: ReferenceSlotDraft[];
	max: number;
	preview: number;
};

export function reserveIdentity(draft: ReferenceDraft) {
	return draft.nextIdentity++;
}

function keepEmptySlot({ references, draft, slots, max }: ReferenceSlots) {
	if (slots.length === references.length && slots.length < max) {
		const identity = reserveIdentity(draft);
		slots.push({ key: identity, identity, privateName: "" });
	}
}

/** Fills or replaces one slot; a replaced reference takes a new identity. */
export function setReference(
	state: ReferenceSlots,
	index: number,
	reference: SeedreamReference,
	privateName = "",
	replacementIdentity?: number,
) {
	const slot = state.slots[index];
	if (state.references[index]) slot.identity = replacementIdentity ?? reserveIdentity(state.draft);
	slot.privateName = privateName;
	state.references[index] = reference;
	keepEmptySlot(state);
	state.preview = index;
}

/** Removes one reference and returns the key of the slot now at its position, if one is left. */
export function removeReference(state: ReferenceSlots, index: number): number | null {
	const before = state.slots.length;
	state.references.splice(index, 1);
	state.slots.splice(index, 1);
	keepEmptySlot(state);
	const count = state.references.length;
	// Guides follow all source slots. Elements follow only filled references, even at the cap.
	if (!state.draft.elements && state.preview >= before)
		state.preview += state.slots.length - before;
	else if (state.preview === index) state.preview = Math.min(index, Math.max(0, count - 1));
	else if (state.preview > index) state.preview--;
	return state.slots[index]?.key ?? null;
}

/** Moves one reference by one position and returns its slot, or null when it cannot move. */
export function moveReference(
	state: ReferenceSlots,
	index: number,
	offset: -1 | 1,
): ReferenceSlotDraft | null {
	const destination = index + offset;
	const { references, slots } = state;
	const reference = references[index];
	if (!reference || !references[destination]) return null;
	const slot = slots[index];
	references.splice(index, 1);
	references.splice(destination, 0, reference);
	slots.splice(index, 1);
	slots.splice(destination, 0, slot);
	if (state.preview === index) state.preview = destination;
	else if (state.preview === destination) state.preview = index;
	return slot;
}
