import { type DetailValue, httpMethods } from "../../../shared/diagnostics/event";
import type { RecordInput } from "./redaction";

/** What `handleError` and the outer `catch` in `handle` know about a failed request. */
export type FailedRequest = {
	hook: "handleError" | "handle";
	route: string | null;
	method: string;
	/** `locals.requestId`. */
	request: string | null;
	error: unknown;
};

/** A property of a caught value, whose getters may throw. */
function read(value: unknown, key: string): unknown {
	if (value === null || (typeof value !== "object" && typeof value !== "function"))
		return undefined;
	try {
		return Reflect.get(value, key);
	} catch {
		return undefined;
	}
}

/**
 * `app.request.failed`: the route ID, method, status, hook and the error's class name and code.
 * Never the error's message or stack (SPEC-diagnostics, "Redaction at write time", item 1).
 * Both hooks answer an unknown error with 500.
 */
export function requestFailed({ hook, route, method, request, error }: FailedRequest): RecordInput {
	const detail: Record<string, DetailValue> = {
		hook,
		method: (httpMethods as readonly string[]).includes(method) ? method : "OTHER",
		status: 500,
	};
	if (route !== null) detail.route = route;
	if (typeof error === "object") {
		const name = read(read(error, "constructor"), "name");
		if (typeof name === "string") detail.error = name;
		const code = read(error, "code");
		if (typeof code === "string" || Number.isSafeInteger(code)) detail.code = String(code);
	}
	return { type: "app.request.failed", ids: { request }, detail };
}
