import type { Corrections, Source } from "./source";

/** Whether a reviewed correction leaves out a route. */
export const isExcluded = (route: string, { exclude = {} }: Corrections) =>
	Object.hasOwn(exclude, `POST ${route}`);

/** The operation that a documented route belongs to. */
export function matchOperation(operations: Source["operations"], route: string) {
	for (const [name, { route: pattern, output }] of Object.entries(operations)) {
		// A placeholder in the operation's name stands for any action. Others are printed as they are.
		const placeholder = /\{(\w+)\}/.exec(name)?.[0];
		const [before = "", after = ""] = pattern.replace("POST ", "").split(placeholder ?? "\n");
		if (!placeholder) {
			if (before === route) return { name, output, isTemplate: false };
			continue;
		}
		const action = route.slice(before.length, after ? -after.length : undefined);
		// One hyphen between words, so no two actions read the same.
		const isPlain = action.length <= 40 && /^[a-z]+(?:-[a-z]+)*$/.test(action);
		if (route.startsWith(before) && route.endsWith(after) && isPlain)
			return { name: name.replace(placeholder, action), output, isTemplate: true };
	}
}
