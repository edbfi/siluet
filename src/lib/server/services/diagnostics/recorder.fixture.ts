import { words } from "../../db/diagnostic-store.fixture";
import type { RecordInput } from "./redaction";

export const poyoUpload = "https://api.poyo.ai/api/common/upload/stream";

export const failed = (overrides: Partial<RecordInput> = {}): RecordInput => ({
	type: "upload.failed",
	provider: "poyo",
	ids: { job: crypto.randomUUID(), request: crypto.randomUUID() },
	attempt: { n: 6, of: 6 },
	http: { method: "POST", endpoint: poyoUpload, status: 504, ms: 56_000 },
	detail: { position: 1, files: 2, reason: "http-5xx" },
	...overrides,
});

/** Upload failures whose redacted events are close to the 4 KiB cap. */
const bodies = Array.from({ length: 64 }, () =>
	JSON.stringify({
		msg: words(500),
		message: words(500),
		error: { message: words(500), type: "x" },
		detail: Array.from({ length: 5 }, () => ({ loc: ["body"], msg: words(500), type: "t" })),
	}),
);
let next = 0;
export const maximum = () => failed({ response: { body: bodies[next++ % bodies.length] } });
