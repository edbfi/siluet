import type { Provider } from "#lib/core/contract.ts";
import { type ModelSpec, modelKey } from "#lib/core/model.ts";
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
export function groupModels(
	models: ModelSpec[],
	providers: Provider[],
	query = "",
	priorities?: Map<string, number>,
) {
	const names = namesOf(models);
	const matching = priorities ? models.filter((spec) => priorities.has(modelKey(spec))) : models;
	const texts = matching.map((spec) => {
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
	const ranked = Map.groupBy(found, (spec) => priorities?.get(modelKey(spec)) ?? 0);
	return [...ranked.keys()]
		.sort((a, b) => a - b)
		.flatMap((rank) =>
			providers.flatMap((provider) => {
				const groups = new Map<string, ModelGroup>();
				for (const spec of ranked.get(rank) ?? []) {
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
				return sorted.length ? [{ key: `${rank}-${provider.id}`, provider, groups: sorted }] : [];
			}),
		);
}
