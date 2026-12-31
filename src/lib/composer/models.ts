import type { Provider } from "#lib/core/contract.ts";
import { type Field, type FieldOf, readForm } from "#lib/core/form/fields.ts";
import { type MediaKind, mediaKinds } from "#lib/core/form/media.ts";
import { wordsOf } from "#lib/core/form/names.ts";
import { type ModelSpec, modelKey, reservedFor } from "#lib/core/model.ts";
import { familyKey, namesOf, operationName } from "#lib/core/model-names.ts";

type ModelGroup = {
	key: string;
	title: string;
	/** One entry for each operation, in the order of the catalog. */
	specs: ModelSpec[];
};

/** Lower case with every separator as one space, so `gen 2` finds `Gen-2`. */
const plain = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, " ")} `;

/**
 * Where a searched number may stand. `sketch 5` means version 5, 5.5 or V5 and not 4.5, which the list
 * would even put first. Inside another number counts only while no model fits otherwise, and the 2 of
 * `i2v` never does.
 */
const inTask = "\\p{L}(?=\\d\\p{L})";
const numberPlaces = [`(?<![\\d.]|${inTask})0*`, `(?<!${inTask})`];
function searches(query: string) {
	// Some write 5,5 for 5.5.
	const words = plain(query.replace(/(\d),(\d)/g, "$1.$2"))
		.split(" ")
		.filter(Boolean);
	return numberPlaces.map((place) => {
		const inside = words.map(
			(word) => new RegExp((/^\d/.test(word) ? place : "") + word.replaceAll(".", "\\."), "u"),
		);
		return (text: string) => inside.every((word) => word.test(text));
	});
}

/** The models of each provider by title, with their operations, that contain every searched word. */
export function groupModels(models: ModelSpec[], providers: Provider[], query = "") {
	const names = namesOf(models);
	const texts = models.map((spec) => {
		const { title, id, maker = "", operation } = spec;
		const provider = providers.find(({ id }) => id === spec.provider)?.name ?? "";
		// `sketch-4-5` is version 4.5, not a version 5.
		const spelled = id.replace(/(?<![\d.])(\d)-(\d)(?![\d\p{L}])/gu, "$1.$2");
		const text = plain(`${title} ${spelled} ${maker} ${operationName(operation)} ${provider}`);
		return { spec, text };
	});
	let found: ModelSpec[] = [];
	for (const fits of searches(query)) {
		found = texts.flatMap(({ spec, text }) => (fits(text) ? spec : []));
		if (found.length) break;
	}
	return providers.flatMap((provider) => {
		const groups = new Map<string, ModelGroup>();
		for (const spec of found) {
			if (spec.provider !== provider.id) continue;
			const key = familyKey(spec);
			const family = names.get(modelKey(spec))?.family ?? spec.title;
			const group = groups.get(key) ?? { key, title: family, specs: [] };
			group.specs.push(spec);
			groups.set(key, group);
		}
		const sorted = [...groups.values()].sort((a, b) =>
			a.title.localeCompare(b.title, "en", { numeric: true }),
		);
		return sorted.length ? [{ provider, groups: sorted }] : [];
	});
}

/**
 * The kinds of file that each model takes beside its prompt, such as `Takes images and audio`, by the
 * key of the model.
 */
export function takenFiles(models: ModelSpec[], providers: Provider[]) {
	const ids = new Set(models.map(({ id }) => id));
	const read = models.map((spec) => {
		const provider = providers.find(({ id }) => id === spec.provider);
		const form = readForm(spec.input, reservedFor(spec, provider?.reservedFields));
		const fields = mediaIn(form, (text) => isLimiting(text, ids, spec.id));
		const { line, task } = splitId(spec.id);
		const described = fields.map(({ name, schema }) => [name, schema]);
		return { spec, fields, task, shared: JSON.stringify([spec.provider, line, described]) };
	});
	const alike = Map.groupBy(read, ({ shared }) => shared);
	return new Map(
		read.flatMap(({ spec, fields, shared, task }) => {
			// One description for a whole line, such as text to video and image to video, does not say
			// which of its models takes what. The one that starts from text may be the last of its line.
			const isVague =
				/\btext to\b|\bt2/.test(task) || alike.get(shared)?.some((other) => other.task !== task);
			const kindsOf = (some: typeof fields) => some.flatMap(({ control }) => control.accepts);
			const found = new Set(kindsOf(fields.filter(({ isLimited }) => !isLimited)));
			const isPartial = kindsOf(fields).some((kind) => !found.has(kind));
			const words = mediaKinds.filter((kind) => found.has(kind)).map((kind) => plural[kind]);
			return words.length && !isVague && !isPartial
				? [[modelKey(spec), `Takes ${new Intl.ListFormat("en-GB").format(words)}`]]
				: [];
		}),
	);
}
const plural: Record<MediaKind, string> = { image: "images", video: "video", audio: "audio" };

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
	const [line] = wordsOf(id);
	const own = tasksIn(id);
	const hasTask =
		own.length > 0 || wordsOf(id).some((word) => word === "edit" || word === "extend");
	return (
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
};

function mediaIn(
	fields: Field[],
	isLimit: (text: string) => boolean,
	isInLimited = false,
): MediaField[] {
	return fields.flatMap((field) => {
		const isLimited = isInLimited || isLimit(field.help ?? "");
		const { control } = field;
		switch (control.kind) {
			case "media":
				// A field that takes any file does not say what the model does with it.
				return control.accepts.length < mediaKinds.length ? [{ ...field, control, isLimited }] : [];
			case "list":
				return mediaIn([control.item], isLimit, isLimited);
			case "group":
				return mediaIn(control.fields, isLimit, isLimited);
			case "forms":
				return mediaIn(control.forms, isLimit, isLimited);
			default:
				return [];
		}
	});
}
