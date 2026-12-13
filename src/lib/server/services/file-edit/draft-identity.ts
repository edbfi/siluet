import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import type { StagedMediaDescriptor } from "../../../shared/media-staging/descriptor";
import type { ProviderId } from "../../../shared/providers/connections";
import type { StageMode } from "../media-staging/stages";

type Input =
	| { kind: "url"; role: string; url: string }
	| {
			kind: "file";
			role: string;
			/** Stable for this attachment, including re-preparation after lease expiry. */
			attachment: string;
			stage: StagedMediaDescriptor;
			mode: StageMode;
			profile: string;
			/** Includes the role only when it changes the transfer. */
			uploadContract: string;
	  };

/** A single job, after operation validation and exact stage checks. No request/retry dispatches. */
export type ResolvedDraft = {
	provider: ProviderId;
	credentialRevision: number;
	model: string;
	route: string;
	operation: string;
	contract: string | null;
	prompt: string;
	/** Resolved JSON values including any provider-native output count. */
	options: Readonly<Record<string, unknown>>;
	cleaning: CleaningSetting;
	slots: readonly Input[];
};

type UncheckedInput =
	| Extract<Input, { kind: "url" }>
	| Omit<Extract<Input, { kind: "file" }>, "mode">;
export type DraftInput = Omit<ResolvedDraft, "slots"> & { slots: readonly UncheckedInput[] };

const transferOf = ({ stage, uploadContract }: Extract<UncheckedInput, { kind: "file" }>) => [
	stage.digest,
	stage.size,
	stage.mime,
	uploadContract,
];

export function draftFiles({ slots }: DraftInput) {
	const distinct = new Map<string, number>();
	const files: { position: number; first: number }[] = [];
	for (const [index, slot] of slots.entries()) {
		if (slot.kind === "url") continue;
		const key = JSON.stringify(transferOf(slot));
		const position = index + 1;
		const first = distinct.get(key) ?? position;
		distinct.set(key, first);
		files.push({ position, first });
	}
	return files;
}

export function checkedDraft(draft: DraftInput, modes: readonly StageMode[]): ResolvedDraft {
	let file = 0;
	const slots = draft.slots.map((slot) =>
		slot.kind === "file" ? { ...slot, mode: modes[file++] } : slot,
	);
	if (file !== modes.length) throw new Error("Missing file preparation");
	return { ...draft, slots };
}

/** Keep only the fingerprint and the ordered, one-based slot mapping in memory. */
export function draftIdentity(draft: ResolvedDraft) {
	const {
		provider,
		credentialRevision,
		model,
		route,
		operation,
		contract,
		prompt,
		options,
		cleaning,
	} = draft;
	const slots = draft.slots.map((slot) => {
		const { kind, role } = slot;
		if (slot.kind === "url") return { kind, role, url: slot.url.trim() };
		const { attachment, stage, mode, profile } = slot;
		const { transform } = stage;
		const { revision, rotated, width, height, wav } = mode;
		const transfer = transferOf(slot);
		return {
			kind,
			role,
			attachment,
			transfer,
			transform,
			profile,
			revision,
			rotated,
			width,
			height,
			wav,
			mp4: mode.mp4,
		};
	});
	const identity = canonicalJson({
		provider,
		credentialRevision,
		model,
		route,
		operation,
		contract,
		prompt,
		options,
		cleaning: { enabled: cleaning.enabled, revision: cleaning.revision },
		slots,
	});
	return {
		fingerprint: createHash("sha256").update(identity).digest("hex"),
		files: draftFiles(draft),
	};
}
