import type { DiagnosticProvider } from "../../../shared/diagnostics/event";
import { fileUploadRoutes } from "../../../shared/image-studio/file-edit";
import { legacyToapisOrigin, toapisOrigin } from "../../../shared/providers/toapis-origin";
import { poyoErrorCodes, poyoVideoSubmitUrl } from "../../providers/poyo/video";
import { toapisErrorCodes } from "../../providers/toapis/image";

/** How an allowlisted excerpt value is checked (SPEC-diagnostics, item 6). */
export type FieldKind = "id" | "code" | "bool" | "text";
/** Flat paths; `*` stands for an array index. */
export type Allowlist = Readonly<Record<string, FieldKind>>;

// https://docs.poyo.ai/api-manual/file-series/upload-stream.md
// https://docs.poyo.ai/api-manual/error-codes.md (accessed 2026-12-08)
const poyoUpload: Allowlist = {
	code: "code",
	"detail.*.loc.*": "code",
	"detail.*.type": "code",
	"error.type": "code",
	"error.code": "code",
	success: "bool",
	msg: "text",
	detail: "text",
	"detail.*.msg": "text",
	message: "text",
	"error.message": "text",
};
// src/lib/server/providers/poyo/status.ts and the submit envelope.
const poyoTask: Allowlist = {
	code: "code",
	"error.type": "code",
	"error.code": "code",
	"error.param": "code",
	"data.status": "code",
	"data.task_id": "id",
	message: "text",
	"error.message": "text",
	"data.error_message": "text",
};
// https://docs.toapis.com/docs/en/api-reference/uploads/images (accessed 2026-12-08); the
// audios (`0c6b6743d330`) and videos (`1871ab28f956`) pages, accessed 2026-12-08, document
// the same refusal envelope. A string `error` that fails the code charset is text instead.
const toapisUpload: Allowlist = {
	code: "code",
	"error.code": "code",
	"error.type": "code",
	error: "code",
	success: "bool",
	message: "text",
	"error.message": "text",
};
// https://docs.toapis.com/docs/en/api-reference/errors and the task status pages.
const toapisTask: Allowlist = {
	"error.code": "code",
	"error.type": "code",
	"error.param": "code",
	"error.reason": "code",
	status: "code",
	request_id: "id",
	id: "id",
	"error.message": "text",
};

export type Endpoint = {
	kind: "task" | "upload";
	provider: DiagnosticProvider;
	excerpt: Allowlist;
};

// Historical reports keep their original templates, as do reads for pre-transition jobs.
const toapisEndpoints = [legacyToapisOrigin, toapisOrigin].flatMap((origin) => {
	const upload: Endpoint = { kind: "upload", provider: "toapis", excerpt: toapisUpload };
	const task: Endpoint = { kind: "task", provider: "toapis", excerpt: toapisTask };
	return [
		[`${origin}/v1/uploads/images`, upload],
		[`${origin}/v1/uploads/audios`, upload],
		[`${origin}/v1/uploads/videos`, upload],
		[`${origin}/v1/images/generations`, task],
		[`${origin}/v1/images/generations/{task_id}`, task],
		[`${origin}/v1/videos/generations`, task],
		[`${origin}/v1/videos/generations/{task_id}`, task],
	] as const;
});

/** Registered origin and path templates, each with its excerpt allowlist. */
export const endpoints: ReadonlyMap<string, Endpoint> = new Map<string, Endpoint>([
	[fileUploadRoutes.poyo, { kind: "upload", provider: "poyo", excerpt: poyoUpload }],
	[poyoVideoSubmitUrl, { kind: "task", provider: "poyo", excerpt: poyoTask }],
	[
		"https://api.poyo.ai/api/generate/status/{task_id}",
		{ kind: "task", provider: "poyo", excerpt: poyoTask },
	],
	...toapisEndpoints,
]);

/** A URL equal to a registered endpoint's fixed form survives the pattern pass. */
export const isRegisteredEndpoint = (url: string) => !url.includes("{") && endpoints.has(url);

/** The paths of registered endpoints, which a URL's slashless path never hides alone. */
export const endpointPaths: ReadonlySet<string> = new Set(
	[...endpoints.keys()].map((url) => new URL(url.replace(/\{[^}]*\}/gu, "x")).pathname.slice(1)),
);

const states = [
	// src/lib/server/providers/poyo/status.ts
	"not_started",
	"running",
	"finished",
	"failed",
	// src/lib/server/providers/toapis/image.ts and video.ts
	"queued",
	"in_progress",
	"completed",
];

/** Codes kept when the call's free-text inputs are no longer in memory. */
export const recognizedCodes: ReadonlySet<string> = new Set([
	...toapisErrorCodes,
	...poyoErrorCodes.flatMap((pair) => pair.split(":")),
	"rate_limit_error",
	"429",
	"500",
	"502",
	"503",
	"504",
	...states,
]);
