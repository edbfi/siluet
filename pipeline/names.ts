/**
 * Gives every model the name that people see, and its maker.
 *
 * The ID says which model it is, since one page or title can cover several models. The provider's title
 * only confirms versions and shows how words are written. `names.json` holds what was reviewed for all
 * providers, and `names` in a provider's corrections the names that no rule gets right.
 */
import { type Evidence, type ModelSpec, modelKey } from "../src/lib/core/model";
import { operationName, withoutOperation } from "../src/lib/core/model-names";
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
	prefixes.map((prefix) => ({ maker, prefix, words: tokensOf(prefix).map(plain) })),
);
const families = makers
	.flatMap(([maker, { families = {} }]) =>
		Object.entries(families).map(([family, name]) => ({ maker, name, words: tokensOf(family) })),
	)
	// The longest first, since a shorter one may start the same.
	.sort((a, b) => b.words.length - a.words.length);

/** The start of an ID such as `sketchq3`, which has no mark between family and version. */
const glued = new RegExp(
	`^(?:${families.flatMap(({ words }) => (words.length > 1 ? [] : words)).join("|")})(?=[oqv]\\d)`,
	"i",
);

/** Words that say what a page is about, not which model. */
const general = new Set(
	"all and api editing generation image images in one video videos".split(" "),
);

/** Splits `sketch3.1-fast` into `sketch`, `3.1` and `fast`. */
function tokensOf(text: string) {
	return text
		.split(/[^A-Za-z\d.]+|(?<=[A-Za-z]{3})\.(?=\d)/)
		.filter(Boolean)
		.flatMap((word) => {
			const [, name, version] = /^([A-Za-z]{3,})(\d+(?:\.\d+)*)$/.exec(word) ?? [];
			return name && version ? [name, version] : [word];
		});
}

/** The same for spellings that a reader could take for one another, such as `V3.0` and `3`. */
function plain(word: string) {
	return word
		.toLowerCase()
		.replace(/^v(?=\d)/, "")
		.replace(/^(\d+)\.0$/, "$1");
}
/** Without spaces, since `SketchPad` and `Sketch Pad` are easy to mix up too. */
const look = (name: string) => tokensOf(name).map(plain).join("");

type Named = { name: string; maker?: string; operations: string[] };

/**
 * Names all models of one provider. The evidence has their titles as the provider wrote them, also of
 * models that could not be read this time. Without evidence, a model keeps its name.
 */
export function nameModels(
	models: ModelSpec[],
	evidence: Evidence[],
	corrections: Corrections,
): { models: ModelSpec[]; notes: Note[] } {
	const notes: Note[] = [];
	// After a repair, the evidence can be older than its model and then says nothing about it.
	const sources = new Map(models.map((spec) => [modelKey(spec), spec.source.hash]));
	const read = new Set(
		evidence
			.filter(({ model, hash }) => sources.get(modelKey(model)) === hash)
			.map(({ model }) => modelKey(model)),
	);
	const titles = evidence.filter(({ path, model }) => !path.length && read.has(modelKey(model)));
	const ownTitles = Map.groupBy(titles, ({ model }) => model.id);
	const users = new Map(
		[...Map.groupBy(titles, ({ quote }) => quote)].map(([title, group]) => [
			title,
			new Set(group.map(({ model }) => model.id)).size,
		]),
	);
	const names = new Map<string, Named>();
	for (const [id, specs] of Map.groupBy(models, ({ id }) => id)) {
		const { maker, words, family } = readId(id);
		const own = (ownTitles.get(id) ?? []).filter(({ quote }) => quote !== id);
		const written = own.map(({ quote }) => quote);
		const joined = joinVersions(words, written);
		const other = own.find(
			({ quote, model }) =>
				users.get(quote) === 1 && disagrees(quote, joined ?? words, model.operation, maker),
		);
		let name: string | undefined;
		if (Object.hasOwn(corrections.names ?? {}, id)) name = corrections.names?.[id];
		else if (!ownTitles.has(id))
			name = specs[0] && (specs.length > 1 ? withoutOperation(specs[0]) : specs[0].title);
		else if (joined && !other) name = spell(joined, family, written);
		else {
			const why = other
				? `its title says something else: ${other.quote}`
				: "no title confirms its version";
			notes.push(reviewNote(id, why));
		}
		const operations = specs.map(({ operation }) => operation);
		names.set(id, { name: name || id, ...(maker && { maker }), operations });
	}
	separate(names, notes);
	return {
		notes,
		models: models.map(({ provider, operation, id, title, maker: _, ...rest }) => {
			const { name = title, maker, operations = [] } = names.get(id) ?? {};
			// With several, each title ends in its operation. The app takes it off where it groups them.
			const full = operations.length > 1 ? `${name} ${operationName(operation)}` : name;
			return { provider, operation, id, title: full, ...(maker && { maker }), ...rest };
		}),
	};
}

const reviewNote = (id: string, why: string): Note => ({
	about: "model",
	subject: id,
	text: `It needs a reviewed name and shows its ID, since ${why}.`,
	urgent: true,
});

/** Models that would look the same show their exact IDs, which never do. */
function separate(names: Map<string, Named>, notes: Note[]) {
	for (let isDone = false; !isDone; ) {
		isDone = true;
		const shown = [...names].flatMap(([id, { name, operations }]) => [
			{ id, look: look(name) },
			// The page adds the operation to the name of a model that has several.
			...(operations.length > 1 ? operations : []).map((operation) => ({
				id,
				look: look(`${name} ${operationName(operation)}`),
			})),
		]);
		for (const group of Map.groupBy(shown, ({ look }) => look).values()) {
			const ids = new Set(group.map(({ id }) => id));
			for (const id of ids.size > 1 ? ids : []) {
				const entry = names.get(id);
				if (!entry || entry.name === id) continue;
				notes.push(reviewNote(id, `another model looks the same as ${entry.name}`));
				entry.name = id;
				isDone = false;
			}
		}
	}
}

function readId(id: string) {
	const lower = id.toLowerCase();
	const start = prefixes.find(({ prefix }) => lower.startsWith(prefix));
	// `acme/acme-one` names its maker twice.
	const own = start ? id.slice(start.prefix.length) : id.replace(/^([\w.-]+)\/(?=\1\b)/i, "");
	const words = tokensOf(own.replace(glued, "$& "));
	const family = families.find((family) =>
		family.words.every((word, at) => words[at]?.toLowerCase() === word),
	);
	return { maker: start?.maker ?? family?.maker, words, family };
}

/** Reads `2-5` as version 2.5 if a title says so. Otherwise nobody knows what the numbers mean. */
function joinVersions(words: string[], titles: string[]) {
	const said = new Set(titles.flatMap(tokensOf).map(plain));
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

/** Whether a title says something that these words of an ID do not, such as another version. */
function disagrees(title: string, words: string[], operation: string, maker?: string) {
	const known = new Set([
		...general,
		...[...words, ...tokensOf(operation.replaceAll(".", " ")), ...tokensOf(maker ?? "")].map(plain),
		...prefixes.flatMap((prefix) => (prefix.maker === maker ? prefix.words : [])),
	]);
	// Words in another script, or a plus sign, can name another model too.
	if (/(?![A-Za-z])\p{L}|\+/u.test(title)) return true;
	return tokensOf(title).some((word) => !known.has(plain(word)));
}

/** Writes each word as it was reviewed, else as a title has it, else with a capital. */
function spell(words: string[], family: (typeof families)[number] | undefined, titles: string[]) {
	const written = new Map(
		titles
			.flatMap(tokensOf)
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
