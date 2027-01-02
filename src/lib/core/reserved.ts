import { isObject, type Json, type JsonObject } from "./json";

/** Reserved names apply at the root and throughout two top-level settings objects. */
export const reservesFields = (top: string | undefined) =>
	top === undefined || top === "metadata" || top === "extra";

/** The first field the user cannot set, in form or JSON input. */
export function findReserved(input: Json, reserved: string[], top?: string): string | undefined {
	if (Array.isArray(input)) {
		for (const item of input) {
			const found = findReserved(item, reserved, top);
			if (found) return found;
		}
	} else if (isObject(input)) {
		for (const [name, value] of Object.entries(input)) {
			if (reserved.includes(name)) return name;
			if (!reservesFields(top ?? name)) continue;
			const found = findReserved(value, reserved, top ?? name);
			if (found) return found;
		}
	}
}

/** Drivers leave out the same fields before adding their own values. */
export function withoutFields(input: JsonObject, reserved: string[]): JsonObject {
	function strip(value: Json, top: string): Json {
		if (!reservesFields(top)) return value;
		if (Array.isArray(value)) return value.map((item) => strip(item, top));
		return isObject(value) ? copy(value, top) : value;
	}
	function copy(object: JsonObject, top?: string): JsonObject {
		return Object.fromEntries(
			Object.entries(object)
				.filter(([name]) => !reserved.includes(name))
				.map(([name, value]) => [name, strip(value, top ?? name)]),
		);
	}
	return copy(input);
}
