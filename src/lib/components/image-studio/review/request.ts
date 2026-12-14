import type { DerivedDraft } from "#lib/shared/image-studio/derived.ts";
import type { StageDescriptor } from "#lib/shared/image-studio/file-edit.ts";
import type { SeedreamDraft } from "#lib/shared/image-studio/seedream.ts";
import type { ZImageDraft } from "#lib/shared/image-studio/z-image.ts";
import type { QueueKey } from "#lib/shared/media-catalog/queue-row.ts";
import type { ReleasedImageOperation } from "#lib/shared/media-catalog/registry.ts";
import {
	type Accepted,
	type BatchReview,
	type Editor,
	queueEnvelope,
	reviewSlot,
} from "../../studio/batch.ts";
import type { LocalCopies } from "../../studio/local-copy.svelte.ts";

type FileReference =
	| { kind: "pending"; draft: string; generation: number }
	| { kind: "url"; url: string }
	| { kind: "file"; stage: StageDescriptor };
export type QueueInput = {
	operationKey: ReleasedImageOperation["key"] | QueueKey;
	draft: SeedreamDraft | ZImageDraft | FileDraft | DerivedDraft;
	count: number;
	retryLimit: number;
	/** The staged files a file edit reviews, in reference order. */
	files?: { position: number; stage: StageDescriptor }[];
};
type FileDraft = Omit<SeedreamDraft, "references"> & {
	references: FileReference[];
	guides?: FileReference[];
};

export type QueueReview = BatchReview & { token: string; files?: QueueInput["files"] };

// Preserve URL positions while pending slots acquire their staged descriptors.
export function stagedDraft(snapshot: QueueInput["draft"], localCopies: LocalCopies): FileDraft {
	const withStages = (list: readonly { kind: string; url?: string }[], offset: number) =>
		list.map((reference, index): FileReference => {
			const copy = localCopies.at(offset + index + 1);
			if (copy) return reviewSlot(copy) as FileReference;
			return { kind: "url", url: reference.url ?? "" };
		});
	const own = (snapshot as SeedreamDraft).references;
	const second = "guides" in snapshot ? (snapshot.guides as DerivedDraft["guides"]) : undefined;
	return {
		...(snapshot as SeedreamDraft),
		references: withStages(own, 0),
		...(second && { guides: withStages(second, own.length) }),
	};
}

// The JSON a Review or Queue POST carries: the request without its local bookkeeping.
export const wire = ({ files: _files, ...input }: QueueInput) => input;

/** Renew only the staged positions, then freeze the exact body a manual Retry will resend. */
export function queueBody(
	input: QueueInput,
	reviewed: QueueReview,
	accepted: Accepted,
	editor?: Editor,
) {
	const approval =
		editor && reviewed.batch
			? queueEnvelope(editor, reviewed.batch.terms, accepted)
			: { acceptUnknown: accepted.acceptUnknown };
	let draft = input.draft;
	if (input.files) {
		const stages = new Map(reviewed.files?.map(({ position, stage }) => [position, stage]));
		const renew = (list: FileReference[], offset = 0) =>
			list.map((reference, index) => {
				const stage = stages.get(offset + index + 1);
				return stage ? { kind: "file" as const, stage } : reference;
			});
		const edit = draft as FileDraft;
		draft = {
			...edit,
			references: renew(edit.references),
			...(edit.guides && { guides: renew(edit.guides, edit.references.length) }),
		};
	}
	return JSON.stringify({ ...wire(input), draft, token: reviewed.token, ...approval });
}
