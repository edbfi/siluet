<script lang="ts">
import { tick } from "svelte";
import {
	type ReferenceDraft,
	type ReferenceSlotDraft,
	referenceLabel,
} from "#lib/shared/image-studio/composer-draft.ts";
import { isGifReference, type SeedreamReference } from "#lib/shared/image-studio/references.ts";
import type { SeedreamProvider } from "#lib/shared/image-studio/seedream-options.ts";
import type { LocalCopies } from "../studio/local-copy.svelte.ts";
import ImageReferenceSlot from "./ImageReferenceSlot.svelte";
import {
	moveReference,
	type ReferenceSlots,
	removeReference,
	reserveIdentity,
	setReference,
} from "./reference-slots.ts";

let {
	provider,
	gif = false,
	linksOnly = false,
	guidesAttached = false,
	id,
	references = $bindable(),
	referenceDraft = $bindable(),
	slots,
	max,
	previewIndex = $bindable(),
	status = $bindable(),
	localCopies,
	focusPreview,
	onEdit,
	offset = 0,
	group = "reference",
	labelOf = (index: number) => `Reference image ${index + 1}`,
}: {
	/** Null before a provider is connected: only a local JPEG or PNG can be prepared. */
	provider: SeedreamProvider | null;
	gif?: boolean;
	linksOnly?: boolean;
	guidesAttached?: boolean;
	/** The fields' own ID: each slot's file input is `${id}-${group}-${key}`, described by `${id}-${group}-help`. */
	id: string;
	/** The group's references as chosen: public URLs and attached files, in order. */
	references: SeedreamReference[];
	referenceDraft: ReferenceDraft;
	/** The slots this group works on: the references' by default, or the guides'. */
	slots?: ReferenceSlotDraft[];
	/** The group's maximum. */
	max: number;
	/** The previewed position across every group. */
	previewIndex: number;
	/** The announced result of the last selection change. */
	status: string;
	localCopies: LocalCopies;
	focusPreview: () => void;
	onEdit: () => void;
	/** How many positions come before this group: a guide group follows the source images. */
	offset?: number;
	/** The group's name in its DOM IDs: `reference`, or `source` and `guide` on a second-role row. */
	group?: string;
	/** Each slot's visible name, by its index in the group. */
	labelOf?: (index: number) => string;
} = $props();

const fixed = $derived(linksOnly && group === "source");
const fileId = (key: number) => `${id}-${group}-${key}`;
const groupSlots = $derived(slots ?? referenceDraft.slots);
// Keep the spare form mounted at the combined limit so an unapplied URL
// and private name survive adding and removing the last element.
const visibleCount = $derived(
	group === "reference" && referenceDraft.elements?.length
		? Math.max(references.length, max - referenceDraft.elements.length)
		: groupSlots.length,
);
function change<T>(apply: (state: ReferenceSlots) => T): T {
	// The preview is global; this group sees it by its own index.
	const state = {
		references,
		draft: referenceDraft,
		slots: groupSlots,
		max,
		preview: previewIndex - offset,
	};
	const result = apply(state);
	previewIndex = state.preview + offset;
	return result;
}
function usesGifPreparation(reference: SeedreamReference | undefined) {
	return gif && reference?.kind === "file" && isGifReference(reference.file);
}
function select(
	index: number,
	reference: SeedreamReference,
	privateName?: string,
	replacementIdentity?: number,
) {
	// The last element can take the spare slot while its file is decoding.
	if (index >= visibleCount) {
		status = "File not attached. Remove an image or element first.";
		return false;
	}
	// A Bria GIF becomes a request edit after the staged copy verifies it.
	if (!usesGifPreparation(reference)) onEdit();
	change((state) => setReference(state, index, reference, privateName, replacementIdentity));
	status = "";
	return true;
}
async function remove(index: number) {
	// Verification already remembers an accepted GIF's draft. Removing a candidate leaves
	// the ordinary draft in place.
	if (!usesGifPreparation(references[index])) onEdit();
	const key = change((state) => removeReference(state, index));
	status = "";
	await tick();
	if (key !== null) document.getElementById(fileId(key))?.focus({ preventScroll: true });
}
async function move(index: number, by: -1 | 1) {
	const slot = change((state) => moveReference(state, index, by));
	if (!slot) return;
	onEdit();
	const moved = `Reference ${referenceLabel(slot.identity)}`;
	// A role group names the slot by its role; a lone reference group keeps its position.
	status =
		group === "reference"
			? `${moved} moved to position ${index + by + 1} of ${references.length}.`
			: `${moved} is now ${labelOf(index + by).toLowerCase()} of ${references.length}.`;
	await tick();
	const up = document.getElementById(`${fileId(slot.key)}-up`) as HTMLButtonElement | null;
	const down = document.getElementById(`${fileId(slot.key)}-down`) as HTMLButtonElement | null;
	const [preferred, alternate] = by === -1 ? [up, down] : [down, up];
	const focus =
		preferred && !preferred.disabled
			? preferred
			: (alternate ?? document.getElementById(fileId(slot.key)));
	focus?.focus();
}
async function show(index: number) {
	previewIndex = index + offset;
	await tick();
	focusPreview();
}
</script>
{#each groupSlots as slot, index (slot.key)}
	<ImageReferenceSlot
		{provider}
		{gif}
		{linksOnly}
		{fixed}
		preventRemoval={fixed && (guidesAttached || index < references.length - 1)}
		{index}
		hidden={index >= visibleCount}
		label={labelOf(index)}
		{slot}
		fileId={fileId(slot.key)}
		helpId={`${id}-${group}-help`}
		reference={references[index]}
		localCopy={localCopies.forSlot(slot.key)}
		fileStatus={localCopies.statusForSlot(slot.key)}
		canMoveDown={index < references.length - 1}
		reserveIdentity={() => reserveIdentity(referenceDraft)}
		onSelect={(reference, privateName, replacementIdentity) =>
			select(index, reference, privateName, replacementIdentity)}
		onRename={(name) => (slot.privateName = name)}
		onMove={(offset) => move(index, offset)}
		onRemove={() => remove(index)}
		onPreview={() => show(index)}
	/>
{/each}
