import type { JsonObject } from "./json";
import type { OutputKind } from "./model";

/** At most `count` starts in any window of `perMs`. */
export type Rate = { count: number; perMs: number };

/** Everything a driver may use. It has no database access. */
export type DriverContext = {
	key: string;
	fetch: (url: string, init: RequestInit) => Promise<Response>;
	signal: AbortSignal;
};

/**
 * A request the provider documents. CI matches a page's route to it. `{name}` in a route stands for
 * one path segment. It is part of the operation's name if the name has the same `{name}`. Otherwise it
 * is a required input field, which the driver sends in the address.
 */
export type Operation = { route: `POST /${string}`; output?: OutputKind };

/** Input fields that hold further settings, where a reserved field counts as well. */
export const settingsFields: readonly string[] = ["metadata", "extra"];

export type Submission = {
	operation: string;
	model: string;
	input: JsonObject;
	/** Siluet's own reference for the job, sent only when the model's page documents a field for it. */
	reference?: { field: string; value: string };
};

export type Submitted =
	| { outcome: "accepted"; task: string }
	/**
	 * The provider said no, so nothing was started or charged. `retryAfterMs` is set only when a rate
	 * limit was the reason, so the same request may be sent again after that time.
	 */
	| { outcome: "refused"; message: string; code?: string; retryAfterMs?: number }
	/** The reply was lost or unreadable. The request is never sent again. */
	| { outcome: "unknown"; message: string };

export type ResultFile = {
	url: string;
	/** A copy of the same file, for when `url` cannot be reached. */
	fallbackUrl?: string;
	expiresAt?: Date;
};

export type Charge =
	| { state: "settled"; amount: number; currency: "credits" | "USD" }
	| { state: "pending" | "unavailable" };

export type TaskState = {
	/** From 0 to 100. */
	progress?: number;
	/** The provider's own words. */
	message?: string;
	/** Absent while the provider has not said anything about it. */
	charge?: Charge;
} & (
	| { state: "queued" | "running" | "failed" }
	/** The task continues once the user sends the named operation with this input. */
	| { state: "needs-input"; label: string; operation: string; input: JsonObject }
	/** `notice` is for what Siluet itself has to say about the files. */
	| { state: "finished"; files: ResultFile[]; notice?: string }
	/** The provider does not know the task. This never proves that a request was not received. */
	| { state: "missing" }
);

export type UploadFile = { name: string; type: string; size: number; stream: () => ReadableStream };

/**
 * What every driver function except `submit` throws when it has no answer.
 * `refused`: the same request would fail again. `throttled` and `unavailable`: try again later.
 */
export class ProviderError extends Error {
	constructor(
		readonly reason: "throttled" | "unauthorized" | "refused" | "unavailable",
		message: string,
		readonly retryAfterMs?: number,
	) {
		super(message);
	}
}

/** The only application code that knows a provider's addresses, field names and error format. */
export type Driver = {
	id: string;
	name: string;
	limits: { submit: Rate; status: Rate; upload: Rate };
	operations: Record<string, Operation>;
	/**
	 * Input fields the driver sets itself, also anywhere inside `settingsFields`. The composer hides them
	 * and the server refuses them.
	 */
	reservedFields: string[];
	/** Returns only when the provider accepts the key. */
	checkKey(context: DriverContext): Promise<void>;
	submit(context: DriverContext, submission: Submission): Promise<Submitted>;
	status(context: DriverContext, operation: string, task: string): Promise<TaskState>;

	// The app offers a feature only when its function exists.
	find?(context: DriverContext, operation: string, reference: string): Promise<string | null>;
	upload?(context: DriverContext, file: UploadFile): Promise<{ url: string; expiresAt?: Date }>;
	balance?(context: DriverContext): Promise<{ amount: number; currency: "credits" | "USD" }>;
};
