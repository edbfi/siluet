<script lang="ts">
import { tick } from "svelte";
import type { SeedreamReference } from "#lib/shared/image-studio/references.ts";
import type { SeedreamProvider } from "#lib/shared/image-studio/seedream-options.ts";
import { type ReferenceDraft, referenceLabel } from "./draft-context.ts";
import ImageReferenceSlot from "./ImageReferenceSlot.svelte";
import type { LocalCopies } from "./local-copy.svelte.ts";
import {
	moveReference,
	type ReferenceSlots,
	removeReference,
	reserveIdentity,
	setReference,
} from "./reference-slots.ts";

let {
	provider,
	id,
	references = $bindable(),
	referenceDraft = $bindable(),
	max,
	previewIndex = $bindable(),
	status = $bindable(),
	localCopies,
	focusPreview,
}: {
	/** Null before a provider is connected: only a local JPEG or PNG can be prepared. */
	provider: SeedreamProvider | null;
	/** The fields' own ID: each slot's file input is `${id}-reference-${key}`, described by `${id}-reference-help`. */
	id: string;
	/** The edit's references as chosen: public URLs and attached files, in order. */
	references: SeedreamReference[];
	referenceDraft: ReferenceDraft;
	/** The row's reference maximum. */
	max: number;
	previewIndex: number;
	/** The announced result of the last selection change. */
	status: string;
	localCopies: LocalCopies;
	focusPreview: () => void;
} = $props();

const fileId = (key: number) => `${id}-reference-${key}`;
function change<T>(apply: (state: ReferenceSlots) => T): T {
	const state = { references, draft: referenceDraft, max, preview: previewIndex };
	const result = apply(state);
	previewIndex = state.preview;
	return result;
}
function select(
	index: number,
	reference: SeedreamReference,
	privateName?: string,
	replacementIdentity?: number,
) {
	change((state) => setReference(state, index, reference, privateName, replacementIdentity));
	status = "";
}
async function remove(index: number) {
	const key = change((state) => removeReference(state, index));
	status = "";
	await tick();
	if (key !== null) document.getElementById(fileId(key))?.focus({ preventScroll: true });
}
async function move(index: number, offset: -1 | 1) {
	const slot = change((state) => moveReference(state, index, offset));
	if (!slot) return;
	status = `Reference ${referenceLabel(slot.identity)} moved to position ${index + offset + 1} of ${references.length}.`;
	await tick();
	const up = document.getElementById(`${fileId(slot.key)}-up`) as HTMLButtonElement | null;
	const down = document.getElementById(`${fileId(slot.key)}-down`) as HTMLButtonElement | null;
	const [preferred, alternate] = offset === -1 ? [up, down] : [down, up];
	const focus =
		preferred && !preferred.disabled
			? preferred
			: (alternate ?? document.getElementById(fileId(slot.key)));
	focus?.focus();
}
async function show(index: number) {
	previewIndex = index;
	await tick();
	focusPreview();
}
</script>
{#each referenceDraft.slots as slot, index (slot.key)}
	<ImageReferenceSlot
		{provider}
		{index}
		{slot}
		fileId={fileId(slot.key)}
		helpId={`${id}-reference-help`}
		reference={references[index]}
		localCopy={localCopies.forSlot(slot.key)}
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
