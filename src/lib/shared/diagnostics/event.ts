/** The diagnostics envelope (SPEC-diagnostics, "Event envelope"), shared by the view and report. */
export const levels = ["info", "warn", "error"] as const;
export type Level = (typeof levels)[number];
/** The stored integer severity of each level. */
export const severity: Record<Level, 10 | 20 | 30> = { info: 10, warn: 20, error: 30 };

export const categories = [
	"upload",
	"submission",
	"status",
	"save",
	"staging",
	"app",
	"diagnostics",
] as const;
export type Category = (typeof categories)[number];

export type DiagnosticProvider = "poyo" | "toapis";
export const providerRequestSources = [
	"x-request-id",
	"x-trace-id",
	"cf-ray",
	"request_id",
] as const;
export type ProviderRequestSource = (typeof providerRequestSources)[number];
export const httpMethods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;

export type DetailValue = string | number | boolean | null;

export type DiagnosticEvent = {
	v: 1;
	/** Store sequence; set on insert. */
	id: number;
	/** ISO 8601 UTC with milliseconds. */
	at: string;
	level: Level;
	category: Category;
	/** Registered dotted name, such as `upload.attempt.failed`. */
	type: string;
	/** Built from the type's template, never from provider text. */
	summary: string;
	provider: DiagnosticProvider | null;
	/** Exact model ID from the catalog. */
	model: string | null;
	operation: string | null;
	ids: {
		/** This process's nonce. */
		runtime: string;
		job: string | null;
		request: string | null;
		providerRequest: { from: ProviderRequestSource; id: string } | null;
		providerTask: string | null;
	};
	attempt: { n: number; of: number } | null;
	http: { method: string; endpoint: string; status: number | null; ms: number } | null;
	providerCode: string | null;
	/** Flat, per-type allowlist. */
	detail: Record<string, DetailValue>;
	/** Allowlisted flat path → checked or redacted value. */
	excerpt: Record<string, string | boolean> | null;
	truncated?: true;
};

/** An event as written, before the store assigns its sequence. */
export type StoredEvent = Omit<DiagnosticEvent, "id">;
