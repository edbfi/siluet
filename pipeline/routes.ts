import { resolveOperation } from "../src/lib/core/operation";
import type { Corrections, Source } from "./source";

/** Whether a reviewed correction leaves out a route. */
export const isExcluded = (route: string, { exclude = {} }: Corrections) =>
	Object.hasOwn(exclude, `POST ${route}`);

/** The operation that a documented route belongs to. */
export function matchOperation(operations: Source["operations"], route: string) {
	for (const [name, { route: pattern, output }] of Object.entries(operations)) {
		const match = resolveOperation(name, route, pattern.slice("POST ".length));
		if (match) return { name: match.name, output, isTemplate: !!match.action };
	}
}
