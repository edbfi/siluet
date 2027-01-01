import type { Provider } from "#lib/core/contract.ts";
import { type Field, type FieldOf, readForm } from "#lib/core/form/fields.ts";
import { type MediaKind, mediaKinds } from "#lib/core/form/media.ts";
import { wordsOf } from "#lib/core/form/names.ts";
import { type ModelSpec, modelKey, reservedFor } from "#lib/core/model.ts";

export const roles = [
	"Edit",
	"Reference",
	"Extend",
	"First frame",
	"Last frame",
	"Keyframes",
] as const;
type Role = (typeof roles)[number];
export type Capability = MediaKind | Role;
export type Capabilities = {
	inputs: MediaKind[];
	required: MediaKind[];
	roles: Role[];
};

function choices(field: Field) {
	const { control } = field;
	const options =
		control.kind === "choice" ? control.options : (field.schema["x-suggestions"] ?? []);
	return options.filter((option) => typeof option === "string");
}

/** Some variants let the user choose the operation when sending. */
export function operationChoices(field: Field) {
	const name = wordsOf(field.name).join(" ");
	if (!/\b(?:mode|operation|task|task type|generation type)$/.test(name)) return [];
	return choices(field)
		.map((value) => wordsOf(value).join(" "))
		.filter((value) => /^(?:(?:image|video) )?(?:edit|extend|reference|inpaint)$/.test(value));
}

/** A task or input can name several roles. A bare image URL says nothing about editing or frames. */
function rolesOf(task: string, fields: MediaField[]) {
	const found = new Set<Role>();
	if (/\b(?:edits?|editing|inpaint)\b/.test(task)) found.add("Edit");
	if (/\b(?:extend|extension)\b/.test(task)) found.add("Extend");
	if (/\b(?:reference|ref2v)\b/.test(task)) found.add("Reference");
	if (/\bfirst (?:last )?frame\b/.test(task)) found.add("First frame");
	if (/\blast frame\b/.test(task)) found.add("Last frame");
	if (/\bkeyframes?\b/.test(task)) found.add("Keyframes");
	for (const { control, names } of fields) {
		const words = names.flatMap(wordsOf);
		if (words.some((word) => /^references?$/.test(word))) found.add("Reference");
		if (!control.accepts.includes("image")) continue;
		if (words.some((word) => /^(?:first|start)$/.test(word))) found.add("First frame");
		if (words.some((word) => /^(?:last|end)$/.test(word))) found.add("Last frame");
		if (words.some((word) => /^keyframes?$/.test(word))) found.add("Keyframes");
	}
	return roles.filter((role) => found.has(role));
}

const plural: Record<MediaKind, string> = { image: "images", video: "video", audio: "audio" };
const list = new Intl.ListFormat("en-GB");
export function inputSummary({ inputs, required }: Capabilities) {
	const describe = (kinds: MediaKind[]) => list.format(kinds.map((kind) => plural[kind]));
	const optional = inputs.filter((kind) => !required.includes(kind));
	return [
		required.length && `Requires ${describe(required)}`,
		optional.length && `Takes ${describe(optional)}`,
	]
		.filter(Boolean)
		.join(" · ");
}

function kindsOf(fields: MediaField[]) {
	return mediaKinds.filter((kind) => fields.some(({ control }) => control.accepts.includes(kind)));
}

/** A list of objects such as { url, role } can be the only way to add a clip. */
export function inputKinds(field: Field) {
	return kindsOf(mediaIn([field], () => false));
}

/** Read the whole catalog before filtering. Another variant can reveal a shared, vague schema. */
export function capabilitiesOf(models: ModelSpec[], providers: Provider[]) {
	const ids = new Set(models.map(({ id }) => id));
	const read = models.map((spec) => {
		const provider = providers.find(({ id }) => id === spec.provider);
		const form = readForm(spec.input, reservedFor(spec, provider?.reservedFields));
		const limited = (text: string) => isLimiting(text, ids, spec.id);
		const fields = mediaIn(form, limited);
		const modes = form.flatMap((field) =>
			limited(field.help ?? "") ? [] : operationChoices(field),
		);
		const { line, task } = splitId(spec.id);
		const described = fields.map(({ name, schema, required }) => [name, schema, required]);
		return { spec, fields, task, modes, shared: JSON.stringify([spec.provider, line, described]) };
	});
	const alike = Map.groupBy(read, ({ shared }) => shared);
	return new Map(
		read.map(({ spec, fields, shared, task, modes }) => {
			// A description for a whole line does not tell us which task takes which inputs.
			const vague =
				/\btext to\b|\bt2/.test(task) || alike.get(shared)?.some((other) => other.task !== task);
			const clear = fields.filter(({ isLimited }) => !isLimited);
			const known = new Set(kindsOf(clear));
			const partial = kindsOf(fields).some((kind) => !known.has(kind));
			const usable = vague || partial ? [] : clear;
			return [
				modelKey(spec),
				{
					inputs: kindsOf(usable),
					required: kindsOf(usable.filter((field) => field.required)),
					roles: rolesOf(
						[...wordsOf(spec.operation), task, ...(!vague ? modes : [])].join(" "),
						usable,
					),
				},
			];
		}),
	);
}

/** Match every selection on the same variant. Files in the draft affect order only. */
export function priorities(
	catalog: Map<string, Capabilities>,
	filters: Capability[],
	attached: MediaKind[],
) {
	const results = new Map<string, number>();
	for (const [key, { inputs, required, roles }] of catalog) {
		const offered: Capability[] = [...inputs, ...roles];
		if (!filters.every((filter) => offered.includes(filter))) continue;
		const takesAll = attached.every((kind) => inputs.includes(kind));
		const needsMore = attached.length > 0 && required.some((kind) => !attached.includes(kind));
		results.set(key, !takesAll ? 2 : needsMore ? 1 : 0);
	}
	return results;
}

const taskWord =
	/^(?:text|image|video|reference|keyframes?|first|last|frames?|edit|extend|to|(?:t|i|v|se|ref)2[iv])$/;
/** `reel-3/text-to-video` is the task `text to video` of the line `reel 3`. */
function splitId(id: string) {
	const { task = [], line = [] } = Object.groupBy(wordsOf(id), (word) =>
		taskWord.test(word) ? "task" : "line",
	);
	return { task: task.join(" "), line: line.join(" ") };
}

/**
 * Text that names models, such as `Not supported by reel-3-lite`, or the task of another one limits a
 * field to some of them. A name of the same line counts too when the catalog has no such model any more.
 */
function isLimiting(text: string, ids: Set<string>, id: string) {
	if (!text) return false;
	const [line] = wordsOf(id);
	const own = tasksIn(id);
	const hasTask =
		own.length > 0 || wordsOf(id).some((word) => word === "edit" || word === "extend");
	return (
		/\b(?:except|unsupported by|not supported (?:by|in|on)|only (?:for|on|in) (?:the )?\S+ models?)\b/i.test(
			text,
		) ||
		(text.match(/[\w./:-]+/g) ?? []).some(
			(word) =>
				ids.has(word.replace(/[.:]+$/, "")) || (/\w[-/]\w/.test(word) && wordsOf(word)[0] === line),
		) ||
		(hasTask && tasksIn(text).some((task) => !own.includes(task)))
	);
}
/** Such as `image-to-video`. */
const tasksIn = (text: string): string[] => text.toLowerCase().match(/[a-z]+-to-[a-z]+/g) ?? [];

type MediaField = FieldOf<"media"> & {
	/** Only some of the models that share its description take it. */
	isLimited: boolean;
	/** Include the role and name of a surrounding list such as reference_images. */
	names: string[];
};

function mediaIn(
	fields: Field[],
	isLimit: (text: string) => boolean,
	parent = { limited: false, required: true, names: [] as string[] },
): MediaField[] {
	return fields.flatMap((field) => {
		const limited = parent.limited || isLimit(field.help ?? "");
		const required = parent.required && field.required;
		const names = [...parent.names, field.name];
		const { control } = field;
		switch (control.kind) {
			case "media":
				// A field that takes any file does not say what the model does with it.
				return control.max > 0 && control.accepts.length === 1
					? [{ ...field, control, required, names, isLimited: limited }]
					: [];
			case "list":
				return control.max > 0
					? mediaIn([control.item], isLimit, { limited, required, names })
					: [];
			case "group": {
				const role = control.fields.find(({ name }) => name === "role");
				if (role && !isLimit(role.help ?? "")) names.push(...choices(role));
				return mediaIn(control.fields, isLimit, { limited, required, names });
			}
			case "forms":
				return mediaIn(control.forms, isLimit, { limited, required: false, names });
			default:
				return [];
		}
	});
}
