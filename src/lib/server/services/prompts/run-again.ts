import { promptMissing, promptsUnavailable } from "../../../shared/prompts/run-again";
import type { StudioRuntime } from "../owner/runtime";
import type { PromptDraft, PromptSnapshot } from "./snapshot";

type History = {
	jobs: Pick<StudioRuntime["jobs"], "runAgainTarget">;
	prompts: Pick<StudioRuntime["prompts"], "prefill">;
};
const record = (value: unknown) =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Validate the history target before opening the prompt store. */
export async function loadRunAgain(
	{ jobs, prompts }: History,
	studio: PromptSnapshot["studio"],
	query: URLSearchParams,
) {
	const from = query.getAll("from");
	const slots = query.getAll("slot");
	if (!from.length && !slots.length) return null;
	const missing = { message: promptMissing };
	const [id] = from;
	const [requested] = slots;
	if (from.length !== 1 || !id || id.length > 128 || slots.length > 1) return missing;
	const slot = requested === undefined ? undefined : Number(requested);
	if (
		requested !== undefined &&
		(studio !== "image" || !/^[1-9]\d*$/.test(requested) || !Number.isSafeInteger(slot))
	)
		return missing;
	try {
		const target = await jobs.runAgainTarget(studio, id, slot);
		if (!target) return missing;
		const { value, revision, state } = await prompts.prefill(id);
		if (state === "unavailable") return { message: promptsUnavailable };
		if (!value || value.studio !== studio) return missing;
		const draft = JSON.parse(value.draft) as Partial<PromptDraft>;
		if (
			draft?.v !== 1 ||
			typeof draft.model !== "string" ||
			typeof draft.operation !== "string" ||
			typeof draft.provider !== "string" ||
			!record(draft.options) ||
			!record(draft.text)
		)
			return missing;
		return {
			revision,
			prompt: value.prompt ?? "",
			draft: draft as PromptDraft,
			elements: target.elements,
			...("continued" in target && target.continued && { continued: true }),
		};
	} catch {
		return { message: promptsUnavailable };
	}
}
