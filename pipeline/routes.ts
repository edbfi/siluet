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
		if (route.startsWith(before) && route.endsWith(after) && /^[a-z-]{1,40}$/.test(action))
			return { name: name.replace(placeholder, action), output, isTemplate: true };
	}
}
