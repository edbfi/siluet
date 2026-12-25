import type { Refusal } from "../../jobs/types";

/** Siluet will not do what a page asked. The message is for the user. */
export class Refused extends Error {
	constructor(
		readonly status: 400 | 404 | 409 | 413 | 415 | 422,
		message: string,
		readonly more: Omit<Refusal, "message"> = {},
	) {
		super(message);
	}
}

/** The answer to a refused request. Any other error is a failure. */
export function refuse(reason: unknown) {
	if (!(reason instanceof Refused)) throw reason;
	const refusal: Refusal = { message: reason.message, ...reason.more };
	return Response.json(refusal, { status: reason.status });
}
