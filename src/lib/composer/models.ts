import { type ModelKey, type ModelSpec, modelKey } from "#lib/core/model.ts";
import { readableName, wordsOf } from "./names.ts";

export type Provider = {
	id: string;
	name: string;
	/** Fields that Siluet sets itself. */
	reservedFields: string[];
	/** A key is saved, so jobs can be sent. */
	connected: boolean;
};

/** Every field of a model that Siluet sets itself. */
export const reservedFor = (spec: ModelSpec | undefined, reservedFields: string[] = []) =>
	spec?.referenceField ? [...reservedFields, spec.referenceField] : reservedFields;

type ModelGroup = {
	key: string;
	title: string;
	/** One entry for each operation, in the order of the catalog. */
	specs: ModelSpec[];
};

/** `video.remix-strong` gives `Remix strong`. */
export const operationName = (operation: string) =>
	readableName(operation.slice(operation.lastIndexOf(".") + 1));

/**
 * Whether one of two models may continue a task of the other: they are of one provider, and their IDs
 * start with the same word.
 */
export const related = (a: ModelKey, b: ModelKey) =>
	a.provider === b.provider && firstWord(a.id) === firstWord(b.id);
// `wordsOf` would split `SketchPad` in two.
const firstWord = (id: string) => wordsOf(id.toLowerCase())[0];

const familyKey = (spec: ModelSpec) => modelKey({ ...spec, operation: "" });

/** The words that every title starts with: `Reel Blend` and `Reel Zoom` give `Reel`. */
function sharedTitle([first = "", ...others]: string[]) {
	const words = first.split(" ");
	const isShared = (count: number) => {
		const start = words.slice(0, count).join(" ");
		return others.every((title) => title === start || title.startsWith(`${start} `));
	};
	while (words.length > 1 && !isShared(words.length)) words.pop();
	return isShared(words.length) ? words.join(" ") : first;
}

/** What each entry is called where it stands alone, with its operation when the model has several. */
export function namesOf(models: ModelSpec[]) {
	const names = new Map<string, { family: string; several: boolean; full: string }>();
	for (const specs of Map.groupBy(models, familyKey).values()) {
		const family = sharedTitle(specs.map(({ title }) => title));
		const several = specs.length > 1;
		for (const spec of specs)
			names.set(modelKey(spec), {
				family,
				several,
				full: several ? `${family} (${operationName(spec.operation)})` : spec.title,
			});
	}
	return names;
}

/** Lower case with every separator as one space, so `gen 2` finds `Gen-2`. */
const plain = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, " ")} `;

/** The models of each provider by title, with their operations, that contain every searched word. */
export function groupModels(models: ModelSpec[], providers: Provider[], query = "") {
	const words = plain(query).split(" ").filter(Boolean);
	const names = namesOf(models);
	return providers.flatMap((provider) => {
		const groups = new Map<string, ModelGroup>();
		for (const spec of models) {
			if (spec.provider !== provider.id) continue;
			const text = plain(
				`${spec.title} ${spec.id} ${operationName(spec.operation)} ${provider.name}`,
			);
			if (!words.every((word) => text.includes(word))) continue;
			const key = familyKey(spec);
			const title = names.get(modelKey(spec))?.family ?? spec.title;
			const group = groups.get(key) ?? { key, title, specs: [] };
			group.specs.push(spec);
			groups.set(key, group);
		}
		const sorted = [...groups.values()].sort((a, b) =>
			a.title.localeCompare(b.title, "en", { numeric: true }),
		);
		return sorted.length ? [{ provider, groups: sorted }] : [];
	});
}
