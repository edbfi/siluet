/**
 * Gives every model the name that people see, and its maker.
 *
 * The ID says which model it is, since one page or title can cover several models. The provider's title
 * only confirms versions and shows how words are written. `names.json` holds what was reviewed for all
 * providers, and `names` in a provider's corrections the names that no rule gets right.
 */
import { type ModelSpec, modelKey } from "../src/lib/core/model";
import reviewed from "./names.json";
import type { Corrections, Note } from "./source";

type Maker = {
	/** Starts of an ID that say who made the model, and are no part of its name. */
	prefixes?: string[];
	/** Spelling of each of the maker's model families, by how an ID starts. */
	families?: Record<string, string>;
};
const spelled = new Map(Object.entries(reviewed.words));
const makers = Object.entries<Maker>(reviewed.makers);
const prefixes = makers.flatMap(([maker, { prefixes = [] }]) =>
	prefixes.map((prefix) => ({ maker, prefix })),
);
const families = makers
	.flatMap(([maker, { families = {} }]) =>
		Object.entries(families).map(([family, name]) => ({ maker, name, words: wordsOf(family) })),
	)
	// The longest first, since a shorter one may start the same.
	.sort((a, b) => b.words.length - a.words.length);

/** The start of an ID such as `sketchq3`, which has no mark between family and version. */
const glued = new RegExp(
	`^(?:${families.flatMap(({ words }) => (words.length > 1 ? [] : words)).join("|")})(?=[a-z]\\d)`,
	"i",
);

/** Words that say what a page is about, not which model. */
const general = new Set(
	"all and api edit editing generation image images in one official video videos".split(" "),
);
for (const { prefix } of prefixes) for (const word of wordsOf(prefix)) general.add(word);

/** Splits `sketch3.1-fast` into `sketch`, `3.1` and `fast`. */
function wordsOf(text: string) {
	return text
		.split(/[^A-Za-z\d.]+/)
		.filter(Boolean)
		.flatMap((word) => {
			const [, name, version] = /^([A-Za-z]{3,})(\d+(?:\.\d+)*)$/.exec(word) ?? [];
			return name && version ? [name, version] : [word];
		});
}

/** The same for spellings that a reader could take for one another, such as `V3.0` and `3`. */
const plain = (word: string) =>
	word
		.toLowerCase()
		.replace(/^v(?=\d)/, "")
		.replace(/^(\d+)\.0$/, "$1");
const look = (name: string) => wordsOf(name).map(plain).join(" ");

/** Names all models of one provider. `kept` were not read this time and may already have their name. */
export function nameModels(
	models: ModelSpec[],
	kept: Set<string>,
	corrections: Corrections,
): { models: ModelSpec[]; notes: Note[] } {
	const notes: Note[] = [];
	const users = Map.groupBy(models, ({ title }) => title);
	const isShared = (title: string) => new Set(users.get(title)?.map(({ id }) => id)).size > 1;
	const names = new Map<string, { name: string; maker?: string }>();
	for (const [id, specs] of Map.groupBy(models, ({ id }) => id)) {
		const note = (text: string) => notes.push({ about: "model", subject: id, text });
		const { maker, words, family } = readId(id);
		const titles = specs.map(({ title }) => title).filter((title) => title !== id);
		const joined = joinVersions(words, titles);
		const other =
			joined &&
			specs.find(
				({ title, operation }) =>
					title !== id && !isShared(title) && disagrees(title, joined, operation),
			);
		// Its last build already found no clear name, and what it read then is gone.
		const isStuck = !titles.length && specs.every((spec) => kept.has(modelKey(spec)));
		let name = Object.hasOwn(corrections.names ?? {}, id) ? corrections.names?.[id] : undefined;
		if (!name && !isStuck) {
			if (!joined) note("It shows its ID, since no title confirms its version.");
			else if (other) note(`It shows its ID, since its title says something else: ${other.title}`);
			else name = spell(joined, family, titles);
		}
		names.set(id, { name: name || id, ...(maker && { maker }) });
	}
	separate(names, notes);
	return {
		notes,
		models: models.map(({ title, maker: _, ...spec }) => {
			const { name = title, maker } = names.get(spec.id) ?? {};
			const { provider, operation, id, ...rest } = spec;
			return { provider, operation, id, title: name, ...(maker && { maker }), ...rest };
		}),
	};
}

/** Models that would look the same show their exact IDs, which never do. */
function separate(names: Map<string, { name: string }>, notes: Note[]) {
	for (let isDone = false; !isDone; ) {
		isDone = true;
		for (const group of Map.groupBy(names, ([, { name }]) => look(name)).values())
			for (const [id, entry] of group.length > 1 ? group : []) {
				if (entry.name === id) continue;
				const text = `It shows its ID, since several models would be called ${entry.name}.`;
				notes.push({ about: "model", subject: id, text });
				entry.name = id;
				isDone = false;
			}
	}
}

function readId(id: string) {
	const lower = id.toLowerCase();
	const start = prefixes.find(({ prefix }) => lower.startsWith(prefix));
	// `acme/acme-one` names its maker twice.
	const own = start ? id.slice(start.prefix.length) : id.replace(/^([\w.-]+)\/(?=\1\b)/i, "");
	const words = wordsOf(own.replace(glued, "$& "));
	const family = families.find((family) =>
		family.words.every((word, at) => words[at]?.toLowerCase() === word),
	);
	return { maker: start?.maker ?? family?.maker, words, family };
}

/** Reads `2-5` as version 2.5 if a title says so. Otherwise nobody knows what the numbers mean. */
function joinVersions(words: string[], titles: string[]) {
	const said = new Set(titles.flatMap(wordsOf).map(plain));
	const joined: string[] = [];
	for (const word of words) {
		const last = joined.at(-1);
		if (last && /^v?\d{1,2}$/i.test(last) && /^\d{1,2}$/.test(word)) {
			const version = `${last}.${word}`;
			if (!said.has(plain(version))) return;
			joined.splice(-1, 1, version);
		} else joined.push(word);
	}
	return joined;
}

/**
 * Whether a title names another model than these words of an ID: it has a version that they lack, or
 * each says something that the other does not.
 */
function disagrees(title: string, words: string[], operation: string) {
	const said = wordsOf(title).map(plain);
	const own = words.map(plain);
	const known = new Set([...general, ...wordsOf(operation.replaceAll(".", " ")).map(plain)]);
	const extra = said.filter((word) => !own.includes(word) && !known.has(word));
	const isMissing = own.some((word) => !said.includes(word) && !known.has(word));
	return extra.some((word) => /^\d/.test(word)) || (extra.length > 0 && isMissing);
}

/** Writes each word as it was reviewed, else as a title has it, else with a capital. */
function spell(words: string[], family: (typeof families)[number] | undefined, titles: string[]) {
	const written = new Map(
		titles
			.flatMap(wordsOf)
			.filter((word) => /[A-Z]/.test(word))
			.map((word) => [word.toLowerCase(), word]),
	);
	const rest = words
		.slice(family?.words.length ?? 0)
		.map(
			(word) =>
				spelled.get(word.toLowerCase()) ??
				written.get(word.toLowerCase()) ??
				word.charAt(0).toUpperCase() + word.slice(1),
		);
	return [...(family ? [family.name] : []), ...rest].join(" ");
}
