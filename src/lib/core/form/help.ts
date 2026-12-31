import type { Json } from "../json";
import { type Control, type Field, fieldAt, fieldsIn, labelAt } from "./fields";
import type { Path } from "./request";

/**
 * A provider's text about an option, for the user: without Markdown marks, and with the form's labels
 * in place of the names that stand for its fields. `path` is where the text stands.
 */
export function readableHelp(text: string, fields: Field[], path: Path) {
	const values = new Set(optionsIn(fields));
	const around = scopesAt(fields, path);

	/** The label of a name, when it is certainly a field that the user can find under that label. */
	function labelOf(name: string) {
		if (values.has(name)) return;
		const steps = name.split(".").flatMap((step) => {
			const [, word = "", index] = /^(.*?)(?:\[(\d*)\])?$/.exec(step) ?? [];
			return index ? [word, Number(index)] : [word];
		});
		for (const scope of around) {
			if (!fieldAt(scope, steps)) continue;
			const isClear = steps.every((step, at) => {
				const beside = at ? childrenOf(fieldAt(scope, steps.slice(0, at))) : scope;
				const label = beside.find(({ name }) => name === step)?.label;
				return beside.filter((field) => field.label === label).length < 2;
			});
			return isClear ? labelAt(scope, steps) : undefined;
		}
	}

	const inWords = (code: string) => {
		const [, name = "", rest = ""] = /^([\w.[\]]+)(\s*[=:].*)?$/.exec(code) ?? [];
		const label = labelOf(name);
		return label && label + rest.replace(/^\s*=\s*/, " = ");
	};

	return text
		.replace(/\*\*(\S(?:.*?\S)?)\*\*/g, "$1")
		.replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1")
		.replace(tokens, (token, at: number, whole: string) => {
			if (!token.startsWith("`")) {
				// In quotes it belongs to an example, which has to stay correct.
				const isQuoted = whole[at - 1] === '"' || whole[at + token.length] === '"';
				return !isQuoted && isName(token) ? (labelOf(token) ?? token) : token;
			}
			// Names listed together are of one kind, so one that is no field speaks for all of them.
			// After "`role` set to" stands a value.
			const areFields =
				!/`[^`\n]+` (?:set )?(?:to|is|as) $/.test(whole.slice(0, at)) &&
				[...token.matchAll(code)].every(
					([, text = ""]) => !isWord(text) || values.has(text) || inWords(text),
				);
			return token.replace(code, (_, text: string) => (areFields && inWords(text)) || text);
		})
		.trim();
}

const code = /`([^`\n]+)`/g;
/**
 * Names in backticks, alone or in a list, then an address or a mention, which stays whole, and then a
 * word or dotted path.
 */
const tokens =
	/`[^`\n]+`(?:(?:, (?:or |and )?| or | and | ?\/ ?)`[^`\n]+`)*|\w+:\/\/\S+|[@/]\w+|[A-Za-z_]\w*(?:\[\d*\])?(?:\.[A-Za-z_]\w*(?:\[\d*\])?)*/g;

/** Whether a word outside backticks can only be a name. `size` could also be an ordinary word. */
const isName = (word: string) => /[A-Za-z\d]_[A-Za-z\d]|[a-z][A-Z]|\w\.\w|\w\]/.test(word);

const isWord = (text: string) => /^[A-Za-z_][\w.[\]]*$/.test(text);

const childrenOf = (field: Field | undefined) =>
	fieldsIn(field?.control.kind === "list" ? field.control.item.control : field?.control);

/** The fields that a text can mean, nearest first: inside its own field, beside it and around it. */
function scopesAt(fields: Field[], path: Path) {
	const scopes = [fields];
	let inside = fields;
	for (const step of path) {
		if (typeof step === "number") continue;
		inside = childrenOf(inside.find(({ name }) => name === step));
		if (inside.length) scopes.unshift(inside);
	}
	return scopes;
}

/** Every text that a field offers. A name that is also a value may stand for either. */
function optionsIn(fields: Field[]): Json[] {
	const optionsOf = (control: Control): Json[] => {
		switch (control.kind) {
			case "choice":
				return control.options;
			case "text":
				return control.suggestions;
			case "list":
				return optionsOf(control.item.control);
			case "group":
				return optionsIn(control.fields);
			case "forms":
				return optionsIn(control.forms);
			default:
				return [];
		}
	};
	return fields.flatMap(({ control }) => optionsOf(control));
}

/** Help up to this length is shown as it is, unless it is a list. */
const shortHelp = 110;
/** Where a sentence ends, and not an abbreviation or a number. */
const sentenceEnd = /(?<!\b(?:e\.g|i\.e|etc|vs|approx|incl|max|min|no))[.!?](?=\s+[^\sa-z])/g;

/** Some providers list every value in one sentence. Then its beginning has to do. */
const longSentence = 240;

/** The first sentence of a long text, or a few short ones. The rest can be folded away. */
export function leadOf(text: string) {
	const [line = "", ...others] = text.split("\n");
	if (text.length <= shortHelp && others.length < 2) return text;
	const ends = [...line.matchAll(sentenceEnd)].map(({ index }) => index + 1);
	// A lone "Optional." helps nobody.
	const telling = ends.filter((end) => end >= 12);
	const lead = line.slice(0, telling.findLast((end) => end <= shortHelp) ?? telling[0]).trimEnd();
	if (lead.length <= longSentence) return lead;
	return `${lead.slice(0, lead.lastIndexOf(" ", shortHelp)).replace(/[,;:]$/, "")}…`;
}
