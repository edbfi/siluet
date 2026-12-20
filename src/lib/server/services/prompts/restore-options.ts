import type { QueueField } from "../../../shared/media-catalog/queue-row";
import type { PromptDraft } from "./snapshot";

export const optionsChanged = "Some options changed back to their defaults.";
export const attachAgain = "Attach the files or links again. Siluet doesn't keep them.";
export const modelRetired = "This model is no longer available. Your prompt is filled in.";

export function unavailableModelMessage({ provider, model }: PromptDraft) {
	return provider === "toapis" && (model === "muse-image" || model === "muse-video")
		? "New requests for this ToAPIs Muse model are on hold. Your prompt is filled in."
		: modelRetired;
}

type Scalar = PromptDraft["options"][string];
type Options<Value> = Record<string, Value | Scalar>;

/** Restore only current fields. Ignore missing-media errors and retain text for the creator to edit. */
export function restoreOptions<Value>(
	fields: readonly QueueField[],
	defaults: Readonly<Record<string, Value>>,
	{ options: saved, text }: PromptDraft,
	errors: (options: Options<Value>) => Partial<Record<string, string>>,
	choose: (options: Options<Value>, wire: string, value: Scalar) => Options<Value>,
) {
	const typed: Record<string, string> = {};
	const selected: Record<string, Scalar> = {};
	const controls = fields.filter(({ kind }) => kind !== "free-text");
	for (const { wire, kind } of fields) {
		if (kind === "free-text") {
			if (typeof text[wire] === "string") typed[wire] = text[wire];
			continue;
		}
		const value = saved[wire];
		if (typeof value === "string" || typeof value === "boolean" || Number.isFinite(value))
			selected[wire] = value;
	}
	const invalid = (options: Options<Value>) => {
		const problems = errors(options);
		return controls.filter(({ wire }) => problems[wire]);
	};
	const restored: Options<Value> = { ...selected, ...typed };
	const problems = invalid(restored);
	if (!problems.length)
		return {
			options: restored,
			changed: Object.keys(selected).length !== Object.keys(saved).length,
		};

	// Keep dependent choices together while replacing obsolete or missing values.
	for (const { wire } of problems) {
		if (Object.hasOwn(defaults, wire)) restored[wire] = defaults[wire];
		else delete restored[wire];
	}
	if (!invalid(restored).length) return { options: restored, changed: true };

	// Try the current composer's switches from its defaults if the old combination is held.
	let options: Options<Value> = { ...defaults, ...typed };
	for (const [wire, value] of Object.entries(selected)) {
		const next = choose(options, wire, value);
		if (!invalid(next).length) options = next;
	}
	return { options, changed: true };
}

export const sameModel =
	(saved: PromptDraft) =>
	({ key }: { key: Pick<PromptDraft, "provider" | "model" | "operation"> }) =>
		key.provider === saved.provider &&
		key.model === saved.model &&
		key.operation === saved.operation;

export function prefillMessage(changed: boolean, media: boolean) {
	return [changed && optionsChanged, media && attachAgain].filter(Boolean).join(" ");
}
