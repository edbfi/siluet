import {
	type ComposerDraft,
	createReferenceDraft,
} from "../../../shared/image-studio/composer-draft";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { queueRows } from "../../../shared/media-catalog/image-queue";
import { nanoOfficial } from "../../providers/toapis/image";
import type { StudioRuntime } from "../owner/runtime";
import type { PromptDraft } from "./snapshot";

type History = {
	jobs: Pick<StudioRuntime["jobs"], "nanoTarget">;
	prompts: Pick<StudioRuntime["prompts"], "prefill">;
};

// No previous prompt, system instruction, local reference or signed link crosses this boundary.
function savedOptions(raw: string, operation: string) {
	try {
		const draft: PromptDraft = JSON.parse(raw);
		if (
			draft?.v === 1 &&
			draft.provider === "toapis" &&
			draft.model === nanoOfficial &&
			draft.operation === operation &&
			typeof draft.options === "object" &&
			draft.options !== null
		)
			return draft.options;
	} catch {
		// An unreadable draft still allows a follow-up with two explicit choices.
	}
}

export async function nanoPrefill({ jobs, prompts }: History, query: URLSearchParams) {
	const missing = {
		message: "This job is unavailable for a follow-up.",
	} as const;
	const [id, ...extra] = query.getAll("continue");
	if (!id || extra.length || query.has("from") || query.has("slot")) return missing;
	const row = queueRows.find(
		({ key }) =>
			key.provider === "toapis" && key.model === nanoOfficial && key.operation === "text-to-image",
	);
	if (!row) return missing;
	try {
		const target = await jobs.nanoTarget(id);
		if (!target?.operation || target.pending) return missing;
		const { value, revision, state } = await prompts.prefill(id);
		const options =
			state === "available" && value?.claimId === id && value.studio === "image" && value.draft
				? savedOptions(value.draft, target.operation)
				: undefined;
		const request = createDerivedDraft(row, "");
		request.continues = id;
		for (const wire of ["size", "metadata.resolution"]) {
			const field = row.fields.find((f) => f.wire === wire);
			const offered = field?.values?.find((v) => v === options?.[wire]);
			if (offered === undefined) delete request.options[wire];
			else request.options[wire] = offered;
		}
		const composer: ComposerDraft = {
			model: "derived",
			provider: "toapis",
			request,
			references: createReferenceDraft(),
			sources: [],
			guideSources: [],
		};
		return {
			composer,
			revision,
			message: "",
			blankSettings:
				request.options.size === undefined && request.options["metadata.resolution"] === undefined,
		};
	} catch {
		return missing;
	}
}
