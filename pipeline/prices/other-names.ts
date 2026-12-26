import type { JsonSchema } from "../../src/lib/core/schema";
import { options } from "../schema";

const saysSo =
	/\balias|\balso (?:accept|be used|compatible)|\bcompatible (?:field|with)|equivalent to|normalizes it to/i;
/** What a price can depend on. A text also lists values, such as another word for a speed. */
const isSubject =
	/^n$|second|duration|length|resolution|size|ratio|range|audio|sound|image|video|frame|reference|url|count|num/i;

/**
 * More names that the provider accepts for an option, by its path. Many of them appear only in the
 * option's description, so the schema does not list them.
 */
export function otherNames(schema: JsonSchema): Record<string, string[]> {
	const found = new Map<string, Set<string>>();
	const add = (name: string, other: string) => {
		if (name !== other) found.set(name, (found.get(name) ?? new Set()).add(other));
	};
	for (const [path, { type, description = "" }] of options(schema)) {
		// A group accepts names inside it, not instead of it.
		if (type === "object") continue;
		const name = path.join(".");
		for (const statement of statements(description)) {
			if (!saysSo.test(statement) || /not compatible|incompatible/i.test(statement)) continue;
			for (const [, other = ""] of statement.matchAll(/`([a-z]\w*(?:\.\w+)*)`/g))
				if (isSubject.test(other)) {
					add(name, other);
					add(other, name);
				}
		}
	}
	return Object.fromEntries([...found].map(([name, others]) => [name, [...others]]));
}

/** The sentences of a description. A remark in brackets is a statement of its own. */
function statements(text: string) {
	const remarks: string[] = [];
	const rest = text
		// A list below "Compatible fields:" belongs to that sentence.
		.replace(/:[ \t]*\n(?=\s*- `[\w.]+`\s*(?:\n|$))/g, ": ")
		.replace(/`\s*\n\s*- (?=`[\w.]+`\s*(?:\n|$))/g, "`, ")
		.replace(/\(([^()]*)\)/g, (_, remark: string) => {
			remarks.push(remark);
			return "";
		});
	return [...remarks, rest].flatMap((part) => part.split(/\n|(?<=[.;])\s+/));
}
