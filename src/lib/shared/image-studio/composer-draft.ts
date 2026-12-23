import type { DerivedDraft } from "#lib/shared/image-studio/derived.ts";
import type { SeedreamReference } from "#lib/shared/image-studio/references.ts";
import type { SeedreamDraft } from "#lib/shared/image-studio/seedream.ts";
import type { ZImageDraft } from "#lib/shared/image-studio/z-image.ts";
import type { PickerProvider } from "#lib/shared/media-catalog/picker-row.ts";
import type { RatioSource } from "#lib/shared/media-catalog/ratio-match.ts";

export type ReferenceSlotDraft = { key: number; identity: number; privateName: string };
/**
 * An edit's slots: the references', and on a row with a second-role input the guides' after them.
 * Both draw from one `nextIdentity`, so no two slots share a key, letter or move status.
 */
export type ReferenceDraft = {
	slots: ReferenceSlotDraft[];
	guides?: ReferenceSlotDraft[];
	elements?: { key: number; slots: ReferenceSlotDraft[]; views: SeedreamReference[] }[];
	nextIdentity: number;
};

export type ComposerDraft =
	| { model: "seedream-5.5"; request: SeedreamDraft; references: ReferenceDraft }
	| { model: "z-image"; request: ZImageDraft; privateName: string }
	/**
	 * A Queue-eligible derived row; `provider` and `request.model` name its exact key. An edit's
	 * references are kept as chosen, with their files, and signed into `request.references` by
	 * position.
	 */
	| {
			model: "derived";
			provider: PickerProvider;
			request: DerivedDraft;
			/** Retain the previous model’s prompt outside the prompt-free translation request. */
			priorPrompt?: string;
			/** Restore the last preset when leaving Muse Image 2 exact size. */
			museTier?: string;
			references: ReferenceDraft;
			sources: SeedreamReference[];
			/** The second-role references as chosen, on a row that takes them (G6b). */
			guideSources: SeedreamReference[];
	  };

export type ImageDraftMemory = {
	draft?: ComposerDraft;
	/** Where an edit's shape field value came from (G15), kept beside its draft. */
	ratioSource?: RatioSource;
};

/**
 * The ratio source a page starts with: a remembered draft's own, `chosen` for a draft remembered
 * without one, so Siluet never overrides it, and `default` for a fresh draft.
 */
export const restoredRatioSource = (memory: ImageDraftMemory): RatioSource =>
	memory.draft ? (memory.ratioSource ?? "chosen") : "default";

export function createReferenceDraft(): ReferenceDraft {
	return { slots: [{ key: 0, identity: 0, privateName: "" }], nextIdentity: 1 };
}

/** Slots for an edit with a second-role input: one empty slot in each group. */
export function createGuideDraft(): ReferenceDraft {
	return {
		slots: [{ key: 0, identity: 0, privateName: "" }],
		guides: [{ key: 1, identity: 1, privateName: "" }],
		nextIdentity: 2,
	};
}

export function referenceLabel(identity: number): string {
	const letter = String.fromCharCode(65 + (identity % 26));
	const group = Math.floor(identity / 26);
	return `${letter}${group ? group + 1 : ""}`;
}
