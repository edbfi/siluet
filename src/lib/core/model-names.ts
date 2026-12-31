import { sentence, wordsOf } from "./form/names";
import { type ModelKey, type ModelSpec, modelKey } from "./model";

/** `video.remix-strong` gives `Remix strong`. */
export const operationName = (operation: string) =>
	sentence(wordsOf(operation.slice(operation.lastIndexOf(".") + 1)));

/**
 * Whether one of two models may continue a task of the other: they are of one provider, and their IDs
 * start with the same word.
 */
export const related = (a: ModelKey, b: ModelKey) =>
	a.provider === b.provider && firstWord(a.id) === firstWord(b.id);
// `wordsOf` would split `SketchPad` in two.
const firstWord = (id: string) => wordsOf(id.toLowerCase())[0];

/** The same for every operation of a model. */
export const familyKey = (spec: ModelSpec) => modelKey({ ...spec, operation: "" });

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

/** The title of an entry without its own operation, which the catalog adds when a model has several. */
export function withoutOperation({ title, operation }: ModelSpec) {
	const end = ` ${operationName(operation)}`;
	return title.endsWith(end) ? title.slice(0, -end.length) : title;
}

/** What each entry is called where it stands alone, with its operation when the model has several. */
export function namesOf(models: ModelSpec[]) {
	const names = new Map<string, { family: string; several: boolean; full: string }>();
	for (const specs of Map.groupBy(models, familyKey).values()) {
		const family = sharedTitle(
			specs.map(specs.length > 1 ? withoutOperation : ({ title }) => title),
		);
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

/** What one entry of these models is called where it stands alone. */
export const nameIn = (models: ModelSpec[], spec: ModelSpec) => {
	const family = models.filter((other) => familyKey(other) === familyKey(spec));
	return namesOf(family).get(modelKey(spec))?.full ?? spec.title;
};
