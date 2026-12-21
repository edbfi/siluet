// What a claim saves (SPEC-stored-prompts "What is stored and when"): the prompt sent on the
// wire and only what the composer needs to prefill a fresh Review. Media slots, URLs, the Review
// token, the quote, consents and a batch's count and retry limit never enter it.

type Scalar = string | number | boolean;

/** The composer draft a saved prompt keeps, by wire name. */
export type PromptDraft = {
	v: 1;
	provider: string;
	model: string;
	operation: string;
	/** Every reviewed non-media option, in its catalog kind's form. */
	options: Record<string, Scalar>;
	/** The composer's other free-text inputs, such as `negative_prompt`. */
	text: Record<string, string>;
};
export type PromptSnapshot = {
	studio: "image" | "video";
	/** The trimmed prompt sent on the wire, or null for an operation without one. */
	prompt: string | null;
	draft: PromptDraft;
};
type Key = { provider: string; model: string; operation: string };
type Body = {
	readonly input?: unknown;
	readonly prompt?: unknown;
	readonly [field: string]: unknown;
};

const scalar = (value: unknown): value is Scalar =>
	typeof value === "string" ||
	typeof value === "boolean" ||
	(typeof value === "number" && Number.isFinite(value));
const record = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const prompted = (value: unknown) =>
	typeof value === "string" && value.trim() ? value.trim() : null;

/** The prompt a request body sends: Poyo.ai's `input.prompt`, or ToAPIs' top-level `prompt`. */
export function wirePrompt(body: Body) {
	return prompted(record(body.input) ? body.input.prompt : body.prompt);
}

/**
 * The non-media option kinds a saved draft keeps: a catalog enum (sizes and ratios included,
 * custom ones too), a color or palette, a switch, a whole number such as a seed or the output count `n`,
 * and a finite number. Any other kind, such as a media slot, is left out.
 */
const optionKinds: ReadonlySet<string> = new Set(["enum", "boolean", "integer", "number", "color"]);

/**
 * A derived row's snapshot: each value the row declares as an option or free text, by wire name.
 * A value the row does not declare, or declares with another kind, is left out.
 */
export function fieldSnapshot(
	studio: PromptSnapshot["studio"],
	key: Key,
	body: Body,
	values: Readonly<Record<string, unknown>>,
	fields: readonly { readonly wire: string; readonly kind: string }[],
): PromptSnapshot {
	const options: Record<string, Scalar> = {};
	const text: Record<string, string> = {};
	for (const { wire, kind } of fields) {
		// A localized edit sends its mask as a scalar link. It is never a prompt setting.
		if (wire === "mask_url") continue;
		const value = values[wire];
		if (!Object.hasOwn(values, wire) || !scalar(value)) continue;
		if (kind === "free-text") {
			if (typeof value === "string") text[wire] = value;
		} else if (optionKinds.has(kind)) options[wire] = value;
	}
	return { studio, prompt: wirePrompt(body), draft: draft(key, options, text) };
}

// Fields a shipped body sends that the creator never chooses: the filtering flag (D4) and the
// correlation ID Siluet assigns at Queue.
const fixed = new Set(["enable_safety_checker", "disable_nsfw", "client_business_id"]);
const link = /^(?:https?|data|blob|file):/i;

/**
 * A shipped operation's snapshot, from its reviewed wire body: every scalar it sends by wire name,
 * ToAPIs' `metadata` members as `metadata.<name>`. The wires its descriptor names in `freeText`
 * keep their text as written, links included. Seedream 5.5 keeps only its Standard mode from
 * the optimization object. Seedance 2.5 text keeps its search choice. Other arrays, objects
 * and URIs carry media and roles, so the snapshot drops them (snapshot.test.ts).
 */
export function bodySnapshot(
	studio: PromptSnapshot["studio"],
	key: Key,
	body: Body,
	freeText: readonly string[] = [],
) {
	const options: Record<string, Scalar> = {};
	const text: Record<string, string> = {};
	const add = (name: string, value: unknown) => {
		if (fixed.has(name) || !scalar(value)) return;
		if (freeText.includes(name)) {
			if (typeof value === "string") text[name] = value;
			return;
		}
		if (typeof value === "string" && link.test(value)) return;
		options[name] = value;
	};
	const poyo = record(body.input);
	const fields = poyo ? (body.input as Readonly<Record<string, unknown>>) : body;
	for (const [name, value] of Object.entries(fields)) {
		if (name === "prompt" || (!poyo && name === "model")) continue;
		if (
			key.provider === "toapis" &&
			key.model === "doubao-seedream-5-5" &&
			name === "optimize_prompt_options" &&
			record(value) &&
			value.mode === "standard"
		) {
			add(name, value.mode);
			continue;
		}
		if (studio === "video" && name === "tools") {
			if (
				!poyo &&
				key.provider === "toapis" &&
				key.model === "seedance-2-5" &&
				key.operation === "text-to-video" &&
				Array.isArray(value) &&
				value.length === 1 &&
				record(value[0]) &&
				Object.keys(value[0]).length === 1 &&
				value[0].type === "web_search"
			)
				add(name, value[0].type);
			continue;
		}
		if (!poyo && name === "metadata" && record(value)) {
			for (const [member, inner] of Object.entries(value)) add(`metadata.${member}`, inner);
			continue;
		}
		add(name, value);
	}
	return { studio, prompt: wirePrompt(body), draft: draft(key, options, text) };
}

function draft(key: Key, options: PromptDraft["options"], text: PromptDraft["text"]): PromptDraft {
	return {
		v: 1,
		provider: key.provider,
		model: key.model,
		operation: key.operation,
		options,
		text,
	};
}
