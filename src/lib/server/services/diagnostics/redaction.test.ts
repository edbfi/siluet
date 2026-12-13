import { describe, expect, test } from "bun:test";
import { fastestRun } from "../../../../../tests/linear-time";
import { placeholder, truncate } from "../../../shared/diagnostics/patterns";
import { queuedVideoChoices } from "../../../shared/media-catalog/picker";
import { releasedOperations } from "../../../shared/media-catalog/registry";
import { unsafeUploadText } from "./links";
import { type RecordInput, redactEvent } from "./redaction";
import { redactText, type Sensitive, secrets, wordAutomaton } from "./text-redaction";
import { eventTypes } from "./types";

const context = {
	runtime: "runtime-1",
	now: Date.UTC(2026, 11, 8, 21, 31, 2, 120),
	dataDirectory: "/srv/siluet-data",
};
const job = "0b8e7d0c-3a5f-4e7b-9c1d-2f3a4b5c6d7e";
const request = "1d2e3f40-5a6b-4c7d-8e9f-a0b1c2d3e4f5";
const toapisUpload = "https://toapis.com/v1/uploads/images";
const poyoUpload = "https://api.poyo.ai/api/common/upload/stream";
const toapisTask = "https://toapis.com/v1/images/generations/{task_id}";
const poyoStatus = "https://api.poyo.ai/api/generate/status/{task_id}";

const upload = (overrides: Partial<RecordInput> = {}): RecordInput => ({
	type: "upload.attempt.failed",
	provider: "toapis",
	model: "doubao-seedream-5-5",
	operation: "edit",
	ids: { job, request },
	attempt: { n: 3, of: 6 },
	http: { method: "POST", endpoint: toapisUpload, status: 502, ms: 12_400 },
	detail: {
		position: 1,
		files: 2,
		mime: "image/png",
		bytes: 18_204_331,
		reason: "http-5xx",
		retryInMs: 8000,
	},
	...overrides,
});

const redact = (input: RecordInput) => redactEvent(input, context);
/**
 * The in-place pass over one text field. An upload response whose text holds a link or an escape
 * keeps none of it (SPEC-upload-activity §6), so that redaction is checked here directly.
 */
const inPlace = (text: string, extra: Sensitive = {}) => {
	const result = redactText(text, secrets(extra, context.dataDirectory), { excerpts: false });
	return result.withheld ? "withheld" : result.text;
};
const event = (input: RecordInput) => {
	const result = redact(input);
	if (!result.event) throw new Error("dropped");
	return result.event;
};

// Sentinel markers (SPEC-diagnostics "Tests").
const key = "sk-live-KEYMARKER0123456789abcdef";
const prompt = "Nora Vale walks through PROMPTMARKER harbor at dusk with a lantern";
const negative = "NEGMARKER blurry hands extra fingers";
const signature = "SIGMARKERabcdef0123456789";
const signed = `https://cdn.private.test/bucket/obj.png?X-Amz-Signature=${signature}&x=1`;
const hosted = "https://files.hosted.test/u/HOSTPATHMARKER/upload-object.png";
const single = "https://single.hosted.test/SINGLESEGMARKER";
const filename = "FILEMARKER-holiday.png";
const sensitive: Sensitive = {
	credential: key,
	texts: [prompt, negative],
	urls: [signed, hosted, single],
	filenames: [filename],
};
const markers = [
	"KEYMARKER",
	"PROMPTMARKER",
	"NEGMARKER",
	"SIGMARKER",
	"cdn.private.test",
	"files.hosted.test",
	"HOSTPATHMARKER",
	"SINGLESEGMARKER",
	"FILEMARKER",
	"srv/siluet-data",
	"nora",
	"BEARERMARKER",
	"SCHEMELESSMARKER",
	"USERMARKER",
	"ABSPATHMARKER",
	"emailmarker",
	"555",
];
const planted = [
	key,
	`Bearer BEARERMARKER${"x".repeat(8)}`,
	prompt,
	negative,
	signed,
	signature,
	hosted,
	"files.hosted.test",
	"/u/HOSTPATHMARKER/upload-object.png",
	"u/HOSTPATHMARKER/upload-object.png",
	"u/HOSTPATHMARKER/upload-object.png.",
	"/SINGLESEGMARKER",
	"SINGLESEGMARKER.",
	"schemeless.example.test/SCHEMELESSMARKER?q=1",
	"https://USERMARKER:pw@login.example.test/x",
	filename,
	"/home/creator/ABSPATHMARKER/a.png",
	context.dataDirectory,
	"emailmarker@example.test",
	"+1 (555) 010-9999",
];
const variants = (value: string) => [
	value,
	`"${value}"`,
	`(${value}).`,
	JSON.stringify(value).slice(1, -1),
	encodeURIComponent(value),
	encodeURIComponent(encodeURIComponent(value)),
	value.toUpperCase(),
	value.replaceAll(" ", "  \n "),
	value.length > 6 ? `${value.slice(0, 5)}\u0000${value.slice(5)}` : value,
];
const leaks = (text: string) =>
	markers.filter((marker) => text.toLowerCase().includes(marker.toLowerCase()));

describe("sentinels", () => {
	test("no marker survives in any allowlisted provider field", () => {
		for (const value of planted)
			for (const spelling of variants(value)) {
				const body = {
					success: false,
					message: `upload failed: ${spelling}`,
					code: spelling,
					error: { code: spelling, type: "invalid_request", message: `see ${spelling} please` },
				};
				const stored = JSON.stringify(
					event(
						upload({
							sensitive,
							response: { headers: { "x-request-id": spelling }, body: JSON.stringify(body) },
						}),
					),
				);
				expect({ spelling, leaks: leaks(stored) }).toEqual({ spelling, leaks: [] });
			}
	});

	test("no marker survives in Poyo.ai nested fields and array items", () => {
		for (const value of planted) {
			const body = {
				code: 422,
				msg: `bad ${value}`,
				detail: [
					{ loc: ["body", value, 3], msg: `value ${value} rejected`, type: value },
					{ loc: ["body"], msg: "ok", type: "value_error" },
				],
				error: { type: value, code: value, message: value },
			};
			const stored = JSON.stringify(
				event(
					upload({
						provider: "poyo",
						model: "seedream-5.5",
						http: { method: "POST", endpoint: poyoUpload, status: 422, ms: 10 },
						sensitive,
						response: { headers: { "cf-ray": value }, body: JSON.stringify(body) },
					}),
				),
			);
			expect({ value, leaks: leaks(stored) }).toEqual({ value, leaks: [] });
		}
	});

	test("an HTML 502 page keeps only its content type and length, and none with a link", () => {
		const plain = "<html><body>Bad gateway</body></html>";
		const page = (body: string) =>
			event(upload({ sensitive, response: { contentType: "text/html; charset=utf-8", body } }));
		expect(page(plain).excerpt).toEqual({
			bytes: String(Buffer.byteLength(plain)),
			contentType: "text/html",
		});
		// SPEC-upload-activity §6: the planted links withhold the whole upload response.
		const linked = page(`<html><body>${planted.join(" ")}</body></html>`);
		expect(linked.excerpt).toBeNull();
		expect(linked.detail.providerTextWithheld).toBe(true);
	});

	test("a partly percent-encoded key and a key in the content type are hidden", () => {
		// Letters only, so only the known-value pass can catch it.
		const plain = "plainlettersecretvalue";
		const partly = "plain%6Cetter%73ecretvalue";
		const page = (body: string) =>
			event(
				upload({
					sensitive: { credential: plain },
					response: { contentType: `text/x-${plain}`, body },
				}),
			);
		expect(page("<p>x</p>").excerpt).toEqual({ bytes: "8" });
		// SPEC-upload-activity §6: an upload response with an escape is withheld whole.
		const escaped = page(`<p>${partly}</p>`);
		expect(escaped.excerpt).toBeNull();
		expect(escaped.detail.providerTextWithheld).toBe(true);
		expect(JSON.stringify(escaped)).not.toContain("secretvalue");
		// Status and generation text still takes the decoding pass.
		expect(inPlace(`key ${partly}`, { credential: plain })).toBe("key [key hidden]");
	});

	test("a once-encoded key and a withheld content type are hidden", () => {
		// Only the once-decoded text spells this key: `%zz` stops its own decoded spelling.
		expect(inPlace("key pq%zz%2541rst%75vwxyz", { credential: "pq%zz%41rstuvwxyz" })).toBe(
			"key [key hidden]",
		);
		const withheld = event(
			upload({
				sensitive: { textHeld: false },
				response: { contentType: "private/prompt", body: "<p>x</p>" },
			}),
		);
		expect(withheld.excerpt).toEqual({ bytes: "8" });
		expect(withheld.detail.providerTextWithheld).toBe(true);
	});

	test("the claim token never reaches the store", () => {
		const claim = "Zm9vYmFyLWNsYWltLXRva2VuLTAxMjM0NTY3ODlhYmNkZWY";
		const stored = JSON.stringify(
			event(
				upload({
					response: { body: JSON.stringify({ success: false, message: `token ${claim}` }) },
				}),
			),
		);
		expect(stored).not.toContain(claim);
	});
});

describe("excerpts", () => {
	test("a Digest credential's parameters never reach the excerpt", () => {
		const response = 'response="6629fae49393a05397450978507c4ef1"';
		for (const digest of [
			`username="alice", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", ${response}`,
			// RFC 9110 §11.2 allows whitespace around a parameter's `=`.
			'username = "alice", realm = "x", response = "6629fae49393a05397450978507c4ef1"',
			// Header-like text inside a quoted parameter is not the next header.
			`username="alice", uri="/x#Authorization: y", ${response}`,
		]) {
			const message = `rejected Authorization: Digest ${digest}`;
			const stored = event(
				upload({ response: { body: JSON.stringify({ success: false, message }) } }),
			);
			expect({ digest, message: stored.excerpt?.message }).toEqual({
				digest,
				message: "rejected Authorization: Bearer [hidden]",
			});
		}
		// A quoted path before a query is withheld whole, as a link would be.
		const quoted = event(
			upload({
				response: {
					body: JSON.stringify({
						success: false,
						message: `rejected Authorization: Digest uri="/x?Authorization: y", ${response}`,
					}),
				},
			}),
		);
		expect(quoted.excerpt).toBeNull();
		expect(quoted.detail.providerTextWithheld).toBe(true);
	});

	test("an unquoted Authorization header ends at its line, so the next line's reason stays", () => {
		for (const credential of [
			"Basic dXNlcjpwYXNz",
			'Digest username="alice", response="6629fae4"',
		]) {
			const message = `Authorization: ${credential}\nreason: file too large`;
			const stored = event(
				upload({ response: { body: JSON.stringify({ success: false, message }) } }),
			);
			expect({ credential, message: stored.excerpt?.message }).toEqual({
				credential,
				message: "Authorization: Bearer [hidden] reason: file too large",
			});
		}
	});

	test("a credential in a serialized header pair never reaches the excerpt", () => {
		const stored = (message: string) =>
			event(upload({ response: { body: JSON.stringify({ success: false, message }) } })).excerpt
				?.message;
		// Headers entries, as in [...headers].
		expect(stored('headers: [["authorization","Basic dXNlcjpwYXNz"],["accept","*/*"]]')).toBe(
			'headers: [["authorization","Bearer [hidden]"],["accept","*/*"]]',
		);
		// Flat rawHeaders, name then value.
		expect(
			stored("rawHeaders: ['Host', 'x', 'Authorization', 'Token abc123', 'Accept', '*/*']"),
		).toBe("rawHeaders: ['Host', 'x', 'Authorization', 'Bearer [hidden]', 'Accept', '*/*']");
		// A list of header names holds no credential.
		const names = 'vary: ["Authorization", "Content-Type"]';
		expect(stored(names)).toBe(names);
	});

	test("a quoted field ending in an Authorization name never hides the next header", () => {
		const message =
			"{ message: 'see Authorization:', headers: { Authorization: 'Basic dXNlcjpwYXNz' } }";
		const stored = event(
			upload({ response: { body: JSON.stringify({ success: false, message }) } }),
		);
		expect(stored.excerpt?.message).toContain("Bearer [hidden]");
		expect(stored.excerpt?.message).not.toMatch(/Basic|dXNl/u);
	});

	test("a registered endpoint inside a Digest parameter keeps the credential hidden", () => {
		const message = `rejected Authorization: Digest username="alice", uri="${toapisUpload}", response="6629fae49393a05397450978507c4ef1"`;
		expect(inPlace(message)).toBe("rejected Authorization: Bearer [hidden]");
	});

	test("a link directly after an emoji variation selector never reaches the excerpt", () => {
		for (const link of ["studio:8080/private", "www.example.org", "localhost:8080/admin"]) {
			const message = `upload failed ⚠️${link} retry`;
			const stored = event(
				upload({ response: { body: JSON.stringify({ success: false, message }) } }),
			);
			expect(stored.excerpt?.message).toBe("upload failed ⚠️[URL hidden] retry");
		}
	});

	test("a ToAPIs refusal keeps its documented fields", () => {
		const stored = event(
			upload({
				http: { method: "POST", endpoint: toapisUpload, status: 400, ms: 120 },
				response: {
					headers: { "X-Request-Id": "req_01HXYZ", "cf-ray": "8f1a2b3c4d5e6f70-SJC" },
					body: JSON.stringify({ success: false, message: "File too large" }),
				},
			}),
		);
		expect(stored.excerpt).toEqual({ success: false, message: "File too large" });
		expect(stored.ids.providerRequest).toEqual({ from: "x-request-id", id: "req_01HXYZ" });
		expect(stored.truncated).toBeUndefined();
	});

	test("a ToAPIs audio or video upload keeps its HTTP metadata, refusal and MIME type", () => {
		for (const [endpoint, mime] of [
			["https://toapis.com/v1/uploads/audios", "audio/wav"],
			["https://toapis.com/v1/uploads/videos", "video/mp4"],
		]) {
			const result = redact(
				upload({
					http: { method: "POST", endpoint, status: 400, ms: 120 },
					detail: { position: 1, files: 1, mime },
					response: {
						body: JSON.stringify({
							success: false,
							message: "File too large",
							error: "file_too_large",
						}),
					},
				}),
			);
			expect(result.rejected).toBe(0);
			expect(result.event?.http).toEqual({ method: "POST", endpoint, status: 400, ms: 120 });
			expect(result.event?.detail.mime).toBe(mime);
			expect(result.event?.excerpt).toEqual({
				success: false,
				message: "File too large",
				error: "file_too_large",
			});
			expect(result.event?.providerCode).toBe("file_too_large");
		}
	});

	test("a Poyo.ai upload 429 keeps detail and the general envelope's error.type", () => {
		const upload429 = event(
			upload({
				provider: "poyo",
				model: "seedream-5.5",
				http: { method: "POST", endpoint: poyoUpload, status: 429, ms: 40 },
				response: {
					headers: { "cf-ray": "8f1a2b3c4d5e6f70-SJC" },
					body: JSON.stringify({
						detail: [{ loc: ["body", "file", 0], msg: "Too many uploads", type: "rate_limited" }],
					}),
				},
			}),
		);
		expect(upload429.excerpt).toEqual({
			"detail.0.loc.0": "body",
			"detail.0.loc.1": "file",
			"detail.0.loc.2": "0",
			"detail.0.msg": "Too many uploads",
			"detail.0.type": "rate_limited",
		});
		expect(upload429.ids.providerRequest).toEqual({ from: "cf-ray", id: "8f1a2b3c4d5e6f70-SJC" });
		const general = event(
			upload({
				provider: "poyo",
				http: { method: "POST", endpoint: poyoUpload, status: 429, ms: 40 },
				response: {
					body: JSON.stringify({
						code: 429,
						error: { type: "rate_limit_error", message: "Rate limit exceeded" },
					}),
				},
			}),
		);
		expect(general.excerpt).toEqual({
			code: "429",
			"error.type": "rate_limit_error",
			"error.message": "Rate limit exceeded",
		});
		expect(general.providerCode).toBe("rate_limit_error");
	});

	test("a ToAPIs task error keeps its codes, IDs and request_id", () => {
		const stored = event(
			upload({
				type: "upload.failed",
				http: { method: "GET", endpoint: toapisTask, status: 400, ms: 5 },
				response: {
					body: JSON.stringify({
						id: "task_01HXYZABC",
						status: "failed",
						request_id: "0b8e7d0c-3a5f-4e7b-9c1d-123456789012",
						error: {
							code: "provider_capability_not_supported",
							type: "content_policy_violation",
							param: "first-and-last-frame-to-video",
							message: "Not supported",
						},
						extra: "dropped",
					}),
				},
			}),
		);
		expect(stored.excerpt).toEqual({
			id: "task_01HXYZABC",
			status: "failed",
			request_id: "0b8e7d0c-3a5f-4e7b-9c1d-123456789012",
			"error.code": "provider_capability_not_supported",
			"error.type": "content_policy_violation",
			"error.param": "first-and-last-frame-to-video",
			"error.message": "Not supported",
		});
		expect(stored.providerCode).toBe("provider_capability_not_supported");
		expect(stored.ids.providerRequest).toEqual({
			from: "request_id",
			id: "0b8e7d0c-3a5f-4e7b-9c1d-123456789012",
		});
		expect(stored.truncated).toBe(true);
	});

	test("a Poyo.ai status keeps its codes, task ID and message", () => {
		const stored = event(
			upload({
				type: "upload.failed",
				provider: "poyo",
				http: { method: "GET", endpoint: poyoStatus, status: 200, ms: 5 },
				response: {
					body: JSON.stringify({
						code: 200,
						data: { task_id: "task-abc_123", status: "failed", error_message: "Upstream busy" },
					}),
				},
			}),
		);
		expect(stored.excerpt).toEqual({
			code: "200",
			"data.task_id": "task-abc_123",
			"data.status": "failed",
			"data.error_message": "Upstream busy",
		});
		expect(stored.providerCode).toBe("200");
	});

	test("arrays keep five items and mark the event truncated", () => {
		const detail = Array.from({ length: 7 }, (_, i) => ({ loc: ["body", i], msg: "m", type: "t" }));
		const stored = event(
			upload({
				provider: "poyo",
				http: { method: "POST", endpoint: poyoUpload, status: 422, ms: 1 },
				response: { body: JSON.stringify({ detail }) },
			}),
		);
		expect(Object.keys(stored.excerpt ?? {}).filter((k) => k.endsWith(".msg"))).toHaveLength(5);
		expect(stored.truncated).toBe(true);
	});

	test("a code holding a known value, an email or a phone number falls to the next candidate", () => {
		for (const bad of [key, "nora@example.test", "+15550109999", "lisbon-harbor-dusk"]) {
			const stored = event(
				upload({
					type: "upload.failed",
					sensitive: { ...sensitive, texts: ["Lisbon-Harbor-Dusk"] },
					response: {
						headers: {
							"x-request-id": bad === "+15550109999" ? "5550109999" : bad,
							"cf-ray": "abc123-SJC",
						},
						body: JSON.stringify({ error: { code: bad, type: "invalid_request" }, code: 400 }),
					},
				}),
			);
			expect(stored.providerCode).toBe("invalid_request");
			expect(stored.ids.providerRequest).toEqual({ from: "cf-ray", id: "abc123-SJC" });
			expect(JSON.stringify(stored).toLowerCase()).not.toContain("lisbon");
		}
	});

	test("without the prompt, only verified IDs and recognized codes survive", () => {
		const shaped = "Lisbon_Harbor_Dusk";
		const stored = event(
			upload({
				type: "upload.failed",
				http: { method: "GET", endpoint: toapisTask, status: 400, ms: 5 },
				sensitive: { textHeld: false, verifiedIds: new Set(["task_verified_1"]) },
				response: {
					headers: { "x-request-id": shaped },
					body: JSON.stringify({
						id: "task_verified_1",
						request_id: "unverified_1",
						error: { code: shaped, type: "content_policy_violation", message: "contains Lisbon" },
					}),
				},
			}),
		);
		expect(stored.excerpt).toEqual({
			id: "task_verified_1",
			"error.type": "content_policy_violation",
		});
		expect(stored.providerCode).toBe("content_policy_violation");
		expect(stored.ids.providerRequest).toBeNull();
		expect(stored.detail.providerTextWithheld).toBe(true);
	});

	test("without the prompt, a verified ID or recognized code still passes the known-value and pattern checks", () => {
		const credential = "task_abcdef1234567890";
		const phone = "4155550123";
		const result = redact(
			upload({
				type: "upload.failed",
				http: { method: "GET", endpoint: toapisTask, status: 400, ms: 5 },
				ids: { job, request, providerTask: credential },
				sensitive: {
					credential,
					filenames: ["failed"],
					textHeld: false,
					verifiedIds: new Set([credential, phone, "sk-verifiedtoken123"]),
				},
				response: {
					headers: { "x-request-id": phone },
					body: JSON.stringify({
						id: credential,
						request_id: "sk-verifiedtoken123",
						status: "failed",
						error: { type: "content_policy_violation" },
					}),
				},
			}),
		);
		expect(result.event?.ids.providerTask).toBeNull();
		expect(result.event?.ids.providerRequest).toBeNull();
		expect(result.event?.excerpt).toEqual({ "error.type": "content_policy_violation" });
		expect(JSON.stringify(result.event)).not.toMatch(/abcdef1234567890|4155550123|verifiedtoken/u);
	});

	test.each(["https://toapis.com", "https://api.toapis.com"])(
		"ToAPIs retains only registered templates at %s and redacts the credential",
		(origin) => {
			for (const path of [
				"uploads/images",
				"uploads/audios",
				"uploads/videos",
				"images/generations",
				"images/generations/{task_id}",
				"videos/generations",
				"videos/generations/{task_id}",
			]) {
				const endpoint = `${origin}/v1/${path}`;
				const http = { method: path.includes("{") ? "GET" : "POST", endpoint, status: 400, ms: 5 };
				const stored = event(
					upload({
						http,
						sensitive,
						response: {
							body: JSON.stringify({ error: { code: "invalid_request", message: key } }),
						},
					}),
				);
				expect(stored.http).toEqual(http);
				expect(stored.excerpt?.["error.code"]).toBe("invalid_request");
				expect(JSON.stringify(stored)).not.toContain(key);
			}
			const endpoint = `${origin}/v1/videos/generations/private-business-id`;
			expect(
				event(upload({ http: { method: "GET", endpoint, status: 400, ms: 5 } })).http,
			).toBeNull();
		},
	);

	test("registered endpoints survive while other provider-origin URLs are hidden", () => {
		expect(
			inPlace(`retry ${toapisUpload} not https://toapis.com/v1/uploads/abc or ${toapisUpload}?k=v`),
		).toBe(`retry ${toapisUpload} not [URL hidden] or [URL hidden]`);
	});
});

describe("echoed input", () => {
	const status = (message: string, texts: string[]) =>
		event({
			type: "upload.failed",
			provider: "toapis",
			http: { method: "GET", endpoint: toapisTask, status: 400, ms: 1 },
			sensitive: { texts },
			response: { body: JSON.stringify({ error: { message } }) },
		}).excerpt?.["error.message"];

	test("a 24-character slice, a short prompt and re-cased, re-spaced forms are hidden", () => {
		const long = "A quiet portrait of the lighthouse keeper's daughter in morning fog";
		expect(status("Blocked: 'LIGHTHOUSE   keeper's daughter' is not allowed", [long])).toBe(
			"Blocked: '[prompt hidden]' is not allowed",
		);
		expect(status("rejected: Moonlit Bay.", ["moonlit bay"])).toBe("rejected: [prompt hidden].");
		expect(status("rejected: STRASSE at noon", ["Straße at noon"])).toBe(
			"rejected: [prompt hidden]",
		);
		expect(status("rejected: STRAẞE at noon", ["Straße at noon"])).toBe(
			"rejected: [prompt hidden]",
		);
		const hangul = "한강 다리 위의 노라";
		expect(status(`rejected: ${hangul.normalize("NFD")}`, [hangul])).toBe(
			"rejected: [prompt hidden]",
		);
	});

	test("a private name from a longer prompt is hidden in status text but not in upload text", () => {
		const long = "Portrait of Nora Vale standing beside the old harbor crane at sunset";
		const secret = secrets({ texts: [long] });
		const message = "Name NORA  vale is restricted";
		expect(redactText(message, secret, { excerpts: true })).toEqual({
			text: "Name [prompt hidden] is restricted",
			withheld: false,
			cut: false,
		});
		expect(status(message, [long])).toBe(message);
	});

	test("word runs over a long, repetitive prompt and message take linear time", () => {
		// Every text word starts a run at every input position holding the same word.
		for (const unit of ["word ", "nora vale "]) {
			const held = secrets({ texts: [unit.repeat(600)] });
			const text = unit.repeat(2400);
			let result: ReturnType<typeof redactText> | undefined;
			expect(
				fastestRun(() => {
					result = redactText(text, held, { excerpts: true });
				}),
			).toBeLessThan(150);
			expect(result).toEqual({ text: "[prompt hidden]", withheld: false, cut: false });
		}
	});

	test("each text word's longest input run equals the nested scan's", () => {
		// The scan the automaton replaced: every input position holding the word, extended.
		const scan = (text: string[], input: string[]) =>
			text.map((_, i) => {
				let best = 0;
				for (let j = 0; j < input.length; j++) {
					let k = 0;
					while (i + k < text.length && j + k < input.length && text[i + k] === input[j + k]) k++;
					best = Math.max(best, k);
				}
				return best;
			});
		let seed = 7;
		const pick = () => {
			seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
			return ["a", "b", "c"][seed % 3];
		};
		for (let trial = 0; trial < 500; trial++) {
			const input = Array.from({ length: trial % 23 }, pick);
			const text = Array.from({ length: (trial * 7) % 31 }, pick);
			expect(wordAutomaton(input).runs(text)).toEqual(scan(text, input));
		}
	});

	test("an ambiguous mapping withholds the field", () => {
		const stored = event({
			type: "upload.failed",
			provider: "toapis",
			http: { method: "GET", endpoint: toapisTask, status: 400, ms: 1 },
			sensitive: { texts: ["Sorgenfrei Gas"] },
			response: { body: JSON.stringify({ error: { message: "Sorgenfrei Gaß failed" } }) },
		});
		expect(stored.excerpt).toBeNull();
		expect(stored.detail.providerTextWithheld).toBe(true);
	});
});

describe("typed fields", () => {
	test("mime survives; unknown keys, values out of range and bad typed fields are dropped", () => {
		const result = redact(
			upload({
				model: "not-a-model",
				operation: "launch",
				ids: { job: "../etc", request },
				attempt: { n: 7, of: 6 },
				detail: { mime: "image/png", position: -1, secret: "x", reason: "nope", sent: false },
			}),
		);
		expect(result.event?.detail).toEqual({ mime: "image/png", sent: false });
		expect(result.event?.model).toBeNull();
		expect(result.event?.operation).toBeNull();
		expect(result.event?.ids.job).toBeNull();
		expect(result.event?.attempt).toBeNull();
		expect(result.rejected).toBe(7);
	});

	test("an unregistered type is dropped and counted", () => {
		expect(redact({ type: "upload.exploded" })).toEqual({ event: null, type: null, rejected: 1 });
	});

	test("an unknown method becomes OTHER and an unregistered endpoint drops http", () => {
		expect(
			event(upload({ http: { method: "PROPFIND", endpoint: toapisUpload, status: 500, ms: 1 } }))
				.http?.method,
		).toBe("OTHER");
		const result = redact(
			upload({ http: { method: "POST", endpoint: "https://evil.test/x", status: 500, ms: 1 } }),
		);
		expect(result.event?.http).toBeNull();
	});

	test("the summary comes from the template", () => {
		expect(event(upload()).summary).toBe(
			"Attempt 3 of 6 · HTTP 502 after 12.4 s · http-5xx · retry in 8.0 s",
		);
		expect(
			event({
				type: "upload.started",
				detail: { position: 1, files: 2, mime: "image/png", bytes: 18_204_331 },
			}).summary,
		).toBe("File in slot 1 · image/png · 18,204,331 bytes");
		// Only `sent: false` says the attempt was never sent; a stop between attempts names the file.
		const unnumbered = (detail: Record<string, string | number | boolean>) =>
			event(
				upload({
					type: "upload.failed",
					attempt: null,
					http: null,
					detail: { position: 2, files: 2, mime: "image/png", bytes: 5, ...detail },
				}),
			).summary;
		expect(unnumbered({ reason: "connect", sent: false })).toBe(
			"An attempt that was never sent · connect · upload stopped",
		);
		expect(unnumbered({ reason: "cap" })).toBe(
			"File in slot 2 · image/png · 5 bytes · cap · upload stopped",
		);
	});

	test("every registered type passes through", () => {
		for (const type of eventTypes.keys()) expect(redact({ type }).event?.type).toBe(type);
	});
});

describe("caps", () => {
	test("long text fields are cut, marked and never leave a fragment or split placeholder", () => {
		const message = `${"a ".repeat(252)}${filename} tail`;
		const stored = event(
			upload({ sensitive, response: { body: JSON.stringify({ success: false, message }) } }),
		);
		const text = String(stored.excerpt?.message);
		expect(Buffer.byteLength(text)).toBeLessThanOrEqual(512);
		expect(stored.truncated).toBe(true);
		expect(text).not.toContain("FILEMARKER");
		expect(text).toBe("a ".repeat(252));
	});

	test("truncation never cuts inside a placeholder", () => {
		expect(truncate("ab [URL hidden] cd", { bytes: 8 })).toEqual({ text: "ab ", cut: true });
		expect(truncate("é".repeat(3), { bytes: 5 })).toEqual({ text: "éé", cut: true });
	});

	test("an event stays within 4 KiB by dropping excerpt keys", () => {
		const detail = Array.from({ length: 5 }, () => ({
			loc: ["body"],
			msg: "m ".repeat(250),
			type: "t",
		}));
		const stored = event(
			upload({
				provider: "poyo",
				http: { method: "POST", endpoint: poyoUpload, status: 422, ms: 1 },
				response: {
					body: JSON.stringify({ detail, msg: "x ".repeat(250), message: "y ".repeat(250) }),
				},
			}),
		);
		expect(Buffer.byteLength(JSON.stringify(stored))).toBeLessThanOrEqual(4096);
		expect(stored.truncated).toBe(true);
	});

	test("the redactor is idempotent", () => {
		const text = inPlace(planted.join(" | "), sensitive);
		expect(inPlace(text, sensitive)).toBe(text);
		expect([...text.matchAll(placeholder)].length).toBeGreaterThan(5);
	});
});

describe("known values", () => {
	const message = (text: string, extra: Sensitive) =>
		event(
			upload({
				sensitive: extra,
				response: { body: JSON.stringify({ success: false, message: text }) },
			}),
		).excerpt?.message;

	test("a query value shorter than 8 characters is no search term; a longer one is", () => {
		const stored = event(
			upload({
				sensitive: { urls: ["https://cdn.example.test/p.png?v=1&f=a&dl=0&sig=SIGabc12345"] },
				response: {
					headers: { "x-request-id": "req-1a0", "cf-ray": "8f1a0b2c3d" },
					body: JSON.stringify({
						success: false,
						message: "attempt 1 of 2 failed at step 0, sig SIGabc12345",
						error: { code: "bad_request_1" },
					}),
				},
			}),
		);
		expect(stored.summary).toBe(
			"Attempt 3 of 6 · HTTP 502 after 12.4 s · http-5xx · retry in 8.0 s",
		);
		expect(stored.excerpt?.message).toBe("attempt 1 of 2 failed at step 0, sig [URL hidden]");
		expect(stored.ids.providerRequest).toEqual({ from: "x-request-id", id: "req-1a0" });
		expect(stored.providerCode).toBe("bad_request_1");
		const ray = event(
			upload({
				sensitive: { urls: ["https://cdn.example.test/p.png?v=1&f=a&dl=0"] },
				response: { headers: { "cf-ray": "8f1a0b2c3d" } },
			}),
		);
		expect(ray.ids.providerRequest).toEqual({ from: "cf-ray", id: "8f1a0b2c3d" });
	});

	test("a non-Latin host echoed alone is hidden in its Unicode and raw spellings", () => {
		const urls = ["https://ПРИМЕР.рф/u/obj.png"];
		expect(message("host пример.рф failed", { urls })).toBe("host [host hidden] failed");
		expect(message("host ПРИМЕР.рф failed", { urls })).toBe("host [host hidden] failed");
		expect(message("host xn--e1afmkfd.xn--p1ai failed", { urls })).toBe(
			"host [host hidden] failed",
		);
		expect(message("host пример.рф failed", { urls: ["пример.рф/u/obj.png"] })).toBe(
			"host [host hidden] failed",
		);
	});
});

// An upload response with an escape is withheld whole (SPEC-upload-activity §6), so the text
// pass that status and generation messages still take is checked here directly.
describe("control characters and percent-encoding", () => {
	const message = inPlace;

	test("a newline or an encoded NUL never splits a match", () => {
		expect(message(`see ${signed.slice(0, 30)}\n${signed.slice(30)}`)).not.toMatch(
			/cdn|private|bucket|obj|SIGMARKER/u,
		);
		expect(message(`sig ${signature.slice(0, 12)}\n${signature.slice(12)}`, sensitive)).toMatch(
			/^sig \[(?:URL|token) hidden\]$/u,
		);
		expect(message(`sig ${signature.slice(0, 12)}\t${signature.slice(12)}`, sensitive)).toMatch(
			/^sig \[(?:URL|token) hidden\]$/u,
		);
		expect(message("key sk-%00abcdefgh12345678")).toBe("key [token hidden]");
		expect(message("auth Bea%00rer BEARERMARKERxxxxxxxx")).toBe("auth Bearer [hidden]");
		expect(message("mail alice@ex%00ample.test")).toBe("mail [email hidden]");
		expect(message("mail alice@ex%0Aample.test")).toBe("mail [email hidden]");
		// Words a newline separates still read as words.
		expect(message("ok\nfine")).toBe("ok fine");
	});

	test("a literal or encoded control inside or between percent escapes never splits a match", () => {
		const urls = [signed];
		for (const text of [
			"host cdn%2\tEprivate.test failed",
			"host cdn%2%09Eprivate.test failed",
			"host cdn%25%0A2Eprivate.test failed",
			"host cdn%252\tEprivate.test failed",
			"host cdn%2E\t%70rivate.test failed",
			"host cdn%2E%00%70rivate.test failed",
		])
			expect(message(text, { urls })).toBe("host [host hidden] failed");
		const credential = "plainlettersecretvalue";
		expect(message("key plainletter%7\t3ecretvalue", { credential })).toBe("key [key hidden]");
		expect(message("key plainletter%7%0A3ecretvalue", { credential })).toBe("key [key hidden]");
	});

	test("an escape still decodable after the last pass withholds the field", () => {
		const credential = "plainlettersecretvalue";
		const once = encodeURIComponent("plainletter%7%0A3ecretvalue");
		for (const text of [once, encodeURIComponent(once)]) {
			const stored = event(
				upload({
					sensitive: { credential },
					response: { body: JSON.stringify({ success: false, message: `key ${text}` }) },
				}),
			);
			expect(stored.excerpt?.message).toBeUndefined();
			expect(stored.detail.providerTextWithheld).toBe(true);
			expect(JSON.stringify(stored)).not.toMatch(/plainletter|ecretvalue/u);
		}
	});

	test("a percent sign that is no escape, or escapes decoded within budget, keep the field", () => {
		expect(message("50% off, 100%% sure, 7%ZZ")).toBe("50% off, 100%% sure, 7%ZZ");
		// Encoded twice, then fully decoded by the second pass.
		expect(message("see a%2520b")).toBe("see a%2520b");
		expect(inPlace("see https%3A%2F%2Fexample.com%2Fa%2520b")).toBe("see [URL hidden]");
		expect(message("key %FF%FE stays")).toBe("key %FF%FE stays");
	});

	test("an invalid byte leaves the valid sequences around it decoded", () => {
		const hex = (value: string) =>
			[...new TextEncoder().encode(value)]
				.map((byte) => `%${byte.toString(16).padStart(2, "0")}`)
				.join("");
		const credential = "plainlettersecretvalue";
		expect(message(`key ${hex(credential)}%FF`, { credential })).toBe("key [key hidden]%FF");
		expect(message(`key %FF${hex(credential)}`, { credential })).toBe("key %FF[key hidden]");
		expect(message(`key %E2%82 ${hex(credential)}`, { credential })).toBe(
			"key %E2%82 [key hidden]",
		);
		// An overlong form is no character.
		expect(message(`key %C0%AF${hex(credential)}`, { credential })).toBe("key %C0%AF[key hidden]");
		expect(message(`name %C3%A9${hex(credential)}`, { credential })).toBe(
			"name %C3%A9[key hidden]",
		);
	});
});

describe("JSON Unicode escapes", () => {
	const message = inPlace;
	const escaped = (value: string) =>
		[...value].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");

	test("a file name quoted with Unicode escapes is hidden in every spelling", () => {
		const filenames = ["café-portrait.png"];
		for (const text of [
			'bad file "caf\\u00e9-portrait.png" here',
			'bad file "caf\\u00E9-portrait.png" here',
			'bad file "caf\\\\u00e9-portrait.png" here',
			`bad file "${escaped("café-portrait.png")}" here`,
		])
			expect(message(text, { filenames })).toBe('bad file "[file name hidden]" here');
		expect(
			message("bad file \\ud83d\\ude00-portrait.png", { filenames: ["😀-portrait.png"] }),
		).toBe("bad file [file name hidden]");
		expect(
			message("key \\u0041BCplainlettersecretvalue", { credential: "ABCplainlettersecretvalue" }),
		).toBe("key [key hidden]");
	});

	test("a backslash pair decodes as one backslash and never starts an escape", () => {
		// A literal backslash before é, with the provider escaping one or both characters.
		const filenames = ["odd\\é-shot.png"];
		for (const text of [
			"bad odd\\é-shot.png",
			"bad odd\\\\é-shot.png",
			"bad odd\\\\\\u00e9-shot.png",
			"bad odd\\u005c\\u00e9-shot.png",
		])
			expect(message(text, { filenames })).toBe("bad [file name hidden]");
		// Direct and re-escaped spellings in one field.
		expect(
			message('both "caf\\u00e9.png" and "caf\\\\u00e9.png"', { filenames: ["café.png"] }),
		).toBe('both "[file name hidden]" and "[file name hidden]"');
		// Escaped three times is past the two-pass budget.
		expect(message("bad caf\\\\\\\\u00e9.png", { filenames: ["café.png"] })).toBe("withheld");
	});

	test("a raw-byte body keeps no literal-backslash file name", () => {
		const name = "odd\\éSENTINEL.png";
		// The message holds the escaped spellings; é also arrives as raw UTF-8 bytes.
		const text = "bad odd\\\\\\u00e9SENTINEL.png and odd\\\\éSENTINEL.png";
		const body = new TextEncoder().encode(JSON.stringify({ success: false, message: text }));
		expect(body).toContain(0xc3);
		const stored = event(upload({ sensitive: { filenames: [name] }, response: { body } }));
		// SPEC-upload-activity §6: the `\\u` escape withholds the upload response whole.
		expect(stored.excerpt).toBeNull();
		expect(stored.detail.providerTextWithheld).toBe(true);
		expect(JSON.stringify(stored)).not.toMatch(/sentinel/iu);
		expect(message(text, { filenames: [name] })).toBe(
			"bad [file name hidden] and [file name hidden]",
		);
	});

	test("a literal backslash sequence survives decoding beside an encoded character", () => {
		// The name holds a literal backslash before n, t and another backslash.
		const name = "C:\\new\\tmp\\\\é.png";
		const accents = ["é", "%C3%A9", "%25C3%25A9", "\\u00e9", "\\u00E9"];
		const spellings = [
			...accents.map((accent) => name.replace("é", accent)),
			// The backslashes JSON-escaped once, with é in each spelling.
			...accents.map((accent) => name.replaceAll("\\", "\\\\").replace("é", accent)),
			// The backslashes percent-encoded, and only the quote left bare.
			name.replaceAll("\\", "%5C").replace("é", "%25C3%25A9"),
			name.replaceAll("\\", "%5C").replace("é", "\\u00e9"),
		];
		for (const spelling of spellings)
			expect(message(`bad ${spelling} here`, { filenames: [name] })).toBe(
				"bad [file name hidden] here",
			);
		// A backslash pair beside a quote that is not escaped, as no JSON encoder writes it.
		expect(message('bad a\\\\"b\\\\%25C3%25A9.png here', { filenames: ['a\\"b\\é.png'] })).toBe(
			"bad [file name hidden] here",
		);
		// Escaped twice, the literal \n still decodes on a third pass, so the field is withheld.
		for (const spelling of [
			name.replaceAll("\\", "\\\\\\\\").replace("é", "%C3%A9"),
			name.replaceAll("\\", "%255C").replace("é", "\\u00e9"),
		])
			expect(message(`bad ${spelling} here`, { filenames: [name] })).toBe("withheld");
		// Every spelling in one field, and two spellings of é within one occurrence.
		const two = "C:\\new\\é\\tmp\\é.png";
		expect(message(spellings.join(" | "), { filenames: [name] })).toBe(
			spellings.map(() => "[file name hidden]").join(" | "),
		);
		expect(message("bad C:\\new\\%C3%A9\\tmp\\\\u00e9.png", { filenames: [two] })).toBe(
			"bad [file name hidden]",
		);
	});

	test("a raw-byte body keeps no literal-backslash name beside an encoded character", () => {
		const name = "C:\\new\\tmp\\éSENTINEL.png";
		// JSON.stringify escapes each backslash once; é arrives as raw bytes and both encodings.
		const text = [
			"C:\\new\\tmp\\%C3%A9SENTINEL.png",
			"C:\\new\\tmp\\\\u00e9SENTINEL.png",
			"C:\\new\\tmp\\éSENTINEL.png",
		].join(" and ");
		const body = new TextEncoder().encode(JSON.stringify({ success: false, message: text }));
		expect(body).toContain(0xc3);
		const stored = event(upload({ sensitive: { filenames: [name] }, response: { body } }));
		// SPEC-upload-activity §6: the escapes withhold the upload response whole.
		expect(stored.excerpt).toBeNull();
		expect(stored.detail.providerTextWithheld).toBe(true);
		expect(JSON.stringify(stored)).not.toMatch(/sentinel/iu);
		expect(message(text, { filenames: [name] })).toBe(
			"[file name hidden] and [file name hidden] and [file name hidden]",
		);
	});

	test("a name whose own text reads as an escape is withheld beside a visible escape", () => {
		// The name holds the six characters \u0041 as written.
		const names = ["a\\u0041b é.png", "C:\\new\\u0041 é.png"];
		for (const name of names) {
			// Written as is, and with every escape inside the hidden name, it is hidden.
			expect(message(`bad ${name} here`, { filenames: [name] })).toBe(
				"bad [file name hidden] here",
			);
			// With é percent-encoded or JSON-escaped, no projection keeps \u0041 as written.
			for (const accent of ["%C3%A9", "%25C3%25A9", "\\u00e9", "\\u00E9"])
				expect(message(`bad ${name.replace("é", accent)} here`, { filenames: [name] })).toBe(
					"withheld",
				);
			expect(message(`bad ${name.replace(" ", "%20")} here`, { filenames: [name] })).toBe(
				"withheld",
			);
		}
		// A percent sign in the name counts too.
		expect(message("bad x%41y é.png at 100%25", { filenames: ["x%41y é.png"] })).toBe("withheld");
		// A field with no escape sequence is kept as written.
		expect(message("upload refused: file too large", { filenames: names })).toBe(
			"upload refused: file too large",
		);
	});

	test("a raw-byte body keeps no name whose own text reads as an escape", () => {
		const name = "C:\\u00e9\\é SENTINEL.png";
		const text = ["C:\\u00e9\\%C3%A9 SENTINEL.png", "C:\\u00e9\\é%20SENTINEL.png"].join(" and ");
		const body = new TextEncoder().encode(JSON.stringify({ success: false, message: text }));
		expect(body).toContain(0xc3);
		const stored = event(upload({ sensitive: { filenames: [name] }, response: { body } }));
		expect(stored.excerpt?.message).toBeUndefined();
		expect(stored.detail.providerTextWithheld).toBe(true);
		expect(JSON.stringify(stored)).not.toMatch(/sentinel/iu);
	});

	test("a number pattern over a name's escapes still withholds the field in both envelopes", () => {
		// The name holds the six characters \u0035 as written. With its `-` percent-encoded,
		// only the decoded spelling `555-010-9999` remains, a phone number in either envelope.
		const name = "\\u003555-010-9999 SAMPLE MARKER.png";
		const text = "refused \\u003555%2D010-9999 SAMPLE MARKER.png here";
		const envelopes = [
			{ provider: "toapis", endpoint: toapisUpload, body: { success: false, message: text } },
			{ provider: "poyo", endpoint: poyoUpload, body: { code: 422, msg: text } },
		] as const;
		for (const { provider, endpoint, body } of envelopes) {
			const bytes = new TextEncoder().encode(JSON.stringify(body));
			const stored = event(
				upload({
					provider,
					http: { method: "POST", endpoint, status: 422, ms: 1 },
					sensitive: { filenames: [name] },
					response: { body: bytes },
				}),
			);
			expect({ provider, withheld: stored.detail.providerTextWithheld }).toEqual({
				provider,
				withheld: true,
			});
			expect(JSON.stringify(stored)).not.toMatch(/sample|marker/iu);
		}
	});

	test("escapes inside a hidden known value keep the field; any other escape withholds it", () => {
		const url = "https://files.hosted.test/u/a%20b/upload-object.png";
		const extra = { urls: [url], filenames: ["C:\\new\\é.png"] };
		expect(inPlace(`fetch ${url} failed`, extra)).toBe("fetch [URL hidden] failed");
		// A link is a pattern, not a known value: a name glued after it could hide inside it.
		expect(inPlace("bad size, see https://docs.example.test/errors%23size for limits", extra)).toBe(
			"withheld",
		);
		expect(inPlace("bad size, see https://docs.example.test/errors for limits", extra)).toBe(
			"bad size, see [URL hidden] for limits",
		);
		expect(message("bad size 100%25", extra)).toBe("withheld");
	});

	test("a matching name glued after a provider-written link is withheld", () => {
		const filenames = ["www\\u002ex SAMPLE MARKER.png"];
		const stored = message(
			"refused https://x.test/%2577\\u0077%77%5c\\u0075\\u0030\\u0030%32e%2578 SAMPLE MARKER.png here",
			{ filenames },
		);
		expect(stored).toBe("withheld");
	});

	test("a name without a backslash or percent sign keeps its escapes hidden, not withheld", () => {
		const filenames = ["café portrait.png"];
		for (const text of [
			"bad caf%C3%A9%20portrait.png at 100%25",
			"bad caf\\u00e9 portrait.png\\n at 100%25",
		])
			expect(message(text, { filenames })).toBe(
				`bad [file name hidden]${text.includes("\\n") ? "\\n" : ""} at 100%25`,
			);
		expect(message("bad 100%25 \\u0041", { filenames })).toBe("bad 100%25 \\u0041");
	});

	test("a long backslash run decodes in linear time", () => {
		const held = secrets({});
		for (const text of [`${"\\".repeat(48_000)}u12`, `\\u12 ${"\\".repeat(48_000)}`]) {
			expect(fastestRun(() => redactText(text, held, { excerpts: false }))).toBeLessThan(50);
		}
	});

	test("text that is no escape keeps the field as written", () => {
		for (const text of [
			"see \\u12 and \\uZZZZ",
			"lone \\ud83d here",
			"path C:\\\\users\\\\x",
			"\\\\\\",
		])
			expect(message(text)).toBe(text);
	});

	test("mixed escapes decode within the budget and withhold past it", () => {
		const credential = "plainlettersecretvalue";
		expect(message("key plainletter%5Cu0073ecretvalue", { credential })).toBe("key [key hidden]");
		expect(message("key plainletter\\u002573ecretvalue", { credential })).toBe("key [key hidden]");
		for (const text of [
			"key plainletter%255Cu0073ecretvalue",
			"key plainletter\\u00255Cu0073ecretvalue",
		])
			expect(message(text, { credential })).toBe("withheld");
	});
});

describe("characters outside the Basic Multilingual Plane", () => {
	// Each is two UTF-16 code units; a run of them shifts any offset counted by code point.
	const prefixes = ["😀", "𠮷", "😀".repeat(8), "𠮷".repeat(6)];
	const name = "Portrait of Nora Vale standing beside the old harbor crane at sunset";
	const cases: { secret: string; marker: RegExp; sensitive?: Sensitive }[] = [
		{ secret: key, marker: /keymarker/iu, sensitive: { credential: key } },
		{ secret: "sk-TOKMARKER0123456789AB", marker: /tokmarker/iu },
		{ secret: "emailmarker@example.test", marker: /emailmarker/iu },
		{ secret: "files.hosted.test", marker: /files\.hosted/iu, sensitive: { urls: [hosted] } },
		{ secret: signed, marker: /sigmarker|cdn\.private/iu, sensitive: { urls: [signed] } },
		{ secret: `sig=${signature}`, marker: /sigmarker/iu, sensitive: { urls: [signed] } },
		{ secret: prompt, marker: /promptmarker|nora/iu, sensitive: { texts: [prompt] } },
		{ secret: "Nora Vale", marker: /nora/iu, sensitive: { texts: [name] } },
		{ secret: "sk-%00NULKEYMARKER12345678", marker: /nulkeymarker/iu },
	];

	test("an astral character before a secret never shifts its span off the secret", () => {
		const leaked: string[] = [];
		for (const { secret, marker, sensitive: values } of cases) {
			const held = secrets(values);
			for (const prefix of prefixes)
				for (const text of [
					`${prefix} ${secret}`,
					`${prefix} ${secret} ok`,
					`${prefix} failed: ${encodeURIComponent(secret)}`,
					encodeURIComponent(`${prefix} ${secret}`),
				]) {
					const result = redactText(text, held, { excerpts: true });
					if (result.withheld || marker.test(result.text)) leaked.push(text);
				}
		}
		expect(leaked).toEqual([]);
	});

	test("an astral letter is a word character for a short input's word boundary", () => {
		const held = secrets({ texts: ["Ilse"] });
		const text = (value: string) => redactText(value, held, { excerpts: true });
		expect(text("𠮷Ilse left")).toMatchObject({ text: "𠮷Ilse left" });
		expect(text("Ilse𠮷 left")).toMatchObject({ text: "Ilse𠮷 left" });
		expect(text("😀Ilse left")).toMatchObject({ text: "😀[prompt hidden] left" });
		expect(text("𠮷 Ilse left")).toMatchObject({ text: "𠮷 [prompt hidden] left" });
	});

	test("the astral characters themselves survive intact", () => {
		expect(redactText("😀 mail alice@example.test 𠮷", secrets(), { excerpts: true })).toEqual({
			text: "😀 mail [email hidden] 𠮷",
			withheld: false,
			cut: false,
		});
	});
});

describe("upload text with a link", () => {
	// SPEC-upload-activity §6: a provider may echo a signed upload link, so an upload response
	// whose text holds a link or an escape keeps no provider field, only the withheld marker.
	const secret = "LINKSECRET-7f3a9c";
	const link = `https://cdn.example.net/u/1?sig=${secret}`;
	const failure = (body: string) =>
		event(
			upload({
				http: { method: "POST", endpoint: toapisUpload, status: 400, ms: 90 },
				response: { headers: { "x-request-id": "req_01HLINK" }, body },
			}),
		);
	const message = (text: string) =>
		JSON.stringify({ success: false, code: "invalid_file", message: text });
	const cases: [string, string][] = [
		[
			"a signed URL in a JSON field",
			JSON.stringify({ success: false, message: `refused, token ${secret}`, url: link }),
		],
		["prose", message(`Stored at ${link} for you.`)],
		["parentheses", message(`Stored (${link}).`)],
		[
			"an unquoted HTML attribute",
			message(`<a href=https://x.example.com/a?t=${secret}>link</a>, t ${secret}`),
		],
		[
			"adjacent parenthesized links ending in !",
			message(`(https://a.example/x?sig=${secret})(https://b.example/y?sig=${secret}-2)!`),
		],
		["a scheme-relative link", message(`see //cdn.example.net/u/1?sig=${secret}`)],
		["a bare host with ?sig=", message(`stored on cdn.example.net?sig=${secret}`)],
		["a bare host with a port", message(`stored on cdn.example.net:8443/u?sig=${secret}`)],
		[
			"a nested URL",
			message(`https://redirect.example/?to=https%3A%2F%2Fcdn.example.net%2Fu%3Fsig%3D${secret}`),
		],
		["curly quotes", message(`Stored “${link}”.`)],
		["a percent-encoded link", message(encodeURIComponent(link))],
		["a re-encoded link", message(encodeURIComponent(encodeURIComponent(link)))],
		["a JSON-escaped link", message(link.replaceAll("/", "\\/"))],
		[
			"a \\u-escaped body",
			`{"success":false,"message":"https:\\u002F\\u002Fcdn.example.net\\u002Fu?sig=${secret}"}`,
		],
		["an HTML-escaped link", message(link.replaceAll("/", "&#x2F;"))],
		["an isolated surrogate in a fragment", message(`${link}#frag-\uD800-${secret}`)],
	];

	test.each(cases)("%s: the text is withheld and no part of the link is stored", (_, body) => {
		const stored = failure(body);
		expect(stored.detail.providerTextWithheld).toBe(true);
		expect(stored.excerpt?.message).toBeUndefined();
		const text = JSON.stringify(stored);
		for (const marker of [secret, "example", "sig="]) expect(text).not.toContain(marker);
		// The event itself stays with its status; no provider field or header request ID does.
		expect(stored.http?.status).toBe(400);
		expect(stored.ids.providerRequest).toBeNull();
		expect(stored.excerpt).toBeNull();
		expect(stored.providerCode).toBeNull();
	});

	describe("every provider-derived field is withheld with the text", () => {
		// The receipt's own URL is known; its signature is echoed apart in every free field.
		const sig = "sample-secret-42";
		const known = `https://cdn.example/u?sig=${sig}`;
		const spellings: [string, string][] = [
			["a percent-escaped host", `//%63dn.%65xample/u?sig=${sig}`],
			["a numeric HTML-escaped host", `//&#99;dn.&#x65;xample/u?sig=${sig}`],
			["a named HTML-escaped link", `cdn&period;example&sol;u&quest;sig=${sig}`],
		];
		const poyoFailure = (body: string, contentType: string, urls: string[]) =>
			redact({
				...upload({
					provider: "poyo",
					http: { method: "POST", endpoint: poyoUpload, status: 400, ms: 90 },
					response: {
						headers: { "x-request-id": sig, "content-type": contentType },
						contentType,
						body,
					},
				}),
				sensitive: { credential: key, urls },
			});
		const jsonBody = (link: string) =>
			JSON.stringify({
				success: false,
				code: 400,
				msg: `${link} then ${sig}`,
				error: { type: sig, code: "bad_file" },
				detail: [{ loc: ["body", sig], msg: "invalid", type: sig }],
			});

		test.each(spellings)("%s in JSON: only status and timings stay", (_, link) => {
			const result = poyoFailure(jsonBody(link), `application/${sig}`, [known]);
			const stored = result.event;
			if (!stored) throw new Error("dropped");
			expect(stored.detail.providerTextWithheld).toBe(true);
			expect(stored.excerpt).toBeNull();
			expect(stored.providerCode).toBeNull();
			// The x-request-id carries the receipt's signature, so it is rejected too.
			expect(stored.ids.providerRequest).toBeNull();
			expect(stored.http).toMatchObject({ status: 400, ms: 90 });
			expect(stored.attempt).toEqual({ n: 3, of: 6 });
			const text = JSON.stringify(stored);
			for (const marker of [sig, "cdn", "xample", "%63", "&#", "bad_file", "invalid"])
				expect(text).not.toContain(marker);
		});

		test.each(spellings)("%s in a non-JSON body: its content type is withheld", (_, link) => {
			const stored = poyoFailure(`<html>${link}</html>`, "text/html", []).event;
			if (!stored) throw new Error("dropped");
			expect(stored.detail.providerTextWithheld).toBe(true);
			expect(stored.excerpt).toBeNull();
			expect(stored.providerCode).toBeNull();
			expect(JSON.stringify(stored)).not.toContain("text/html");
		});
	});

	describe("header request IDs are withheld with the fields", () => {
		const withHeader = (id: string, body: string) =>
			redact({
				...upload({
					http: { method: "POST", endpoint: toapisUpload, status: 400, ms: 90 },
					response: { headers: { "x-request-id": id, "cf-ray": "8f0c1b2a3d4e5f60-FRA" }, body },
				}),
				// No receipt URL is known: the link is elsewhere in the body.
				sensitive: { credential: key },
			}).event;
		test.each([
			["an echoed signature from a link elsewhere in the body", "Zq81sigLONGECHO7741"],
			["a short signature that known-value checks skip", "k3Q9z"],
		])("%s", (_, sig) => {
			const body = JSON.stringify({
				error: { code: "invalid_image", message: "refused" },
				detail: `see https://cdn.example/u?sig=${sig}`,
			});
			const stored = withHeader(sig, body);
			expect(stored?.ids.providerRequest).toBeNull();
			expect(stored?.providerCode).toBeNull();
			expect(stored?.excerpt).toBeNull();
			expect(stored?.detail.providerTextWithheld).toBe(true);
			expect(JSON.stringify(stored)).not.toContain(sig);
			// The same ID beside a clean body passes the provider ID checks.
			const clean = withHeader(sig, JSON.stringify({ error: { code: "invalid_image" } }));
			expect(clean?.ids.providerRequest).toEqual({ from: "x-request-id", id: sig });
		});
	});

	describe("any escape that could hide a link withholds the response, with nothing decoded", () => {
		const sig = "ESCSECRET-42";
		// Five nested layers of percent and numeric HTML escapes, each escaping the one before:
		// `%2F`, `&#37;2F`, `&#38;#37;2F`, `%26#38;#37;2F`, `&#37;26#38;#37;2F`, all a `/`.
		const nested = "&#37;26#38;#37;2F";
		const cases: [string, string][] = [
			["a zero-padded numeric HTML escape", `cdn.example&#0000000000047;u?sig=${sig}`],
			["a zero-padded hex HTML escape", `cdn.example&#x00000000002F;u?sig=${sig}`],
			["five nested escape layers", `cdn.example${nested}u?sig=${sig}`],
			["an entity named after an inherited property", "Display //&constructor; literally"],
			["a named entity", `cdn.example&sol;u&quest;sig=${sig}`],
			["a percent escape", `cdn.example%2fu?sig=${sig}`],
			["a JSON \\u escape", `cdn.example\\u002fu?sig=${sig}`],
			["a \\x escape", `cdn.example\\x2fu?sig=${sig}`],
			["a JSON-escaped slash", `cdn.example\\/u?sig=${sig}`],
		];
		test.each(cases)("%s", (_, text) => {
			// The text is written into the body as is, after JSON quoting.
			const body = `{"success":false,"message":"${text}","error":{"code":"bad_file"}}`;
			const stored = failure(body);
			expect(stored.detail.providerTextWithheld).toBe(true);
			expect(stored.excerpt).toBeNull();
			expect(stored.providerCode).toBeNull();
			expect(stored.ids.providerRequest).toBeNull();
			for (const marker of [sig, "cdn", "constructor", "bad_file"])
				expect(JSON.stringify(stored)).not.toContain(marker);
		});
	});

	test("an earlier unsafe response for the same file withholds a clean one too", () => {
		const body = JSON.stringify({ error: { code: "ESCSECRET-42", message: "invalid" } });
		const stored = event(
			upload({
				http: { method: "POST", endpoint: toapisUpload, status: 400, ms: 90 },
				response: { headers: { "x-request-id": "req_01HLINK" }, body, withhold: true },
			}),
		);
		expect(stored.detail.providerTextWithheld).toBe(true);
		expect(stored.excerpt).toBeNull();
		expect(stored.providerCode).toBeNull();
		expect(stored.ids.providerRequest).toBeNull();
		expect(JSON.stringify(stored)).not.toContain("ESCSECRET");
	});

	test("a response without a link keeps its excerpt unchanged", () => {
		const body = JSON.stringify({
			code: "file_too_large",
			message: "Invalid file: unsupported type",
		});
		const stored = failure(body);
		// Kept as before: the shared pattern pass still reads `file:` as a link start.
		expect(stored.excerpt).toEqual({
			code: "file_too_large",
			message: "Invalid [URL hidden]: unsupported type",
		});
		expect(stored.providerCode).toBe("file_too_large");
		expect(stored.detail.providerTextWithheld).toBeUndefined();
		// Its clean header request ID stays.
		expect(stored.ids.providerRequest).toEqual({ from: "x-request-id", id: "req_01HLINK" });
		for (const text of [
			"Only image/png and image/jpeg, up to 10 MB.",
			"Retry in 2.5 s: busy",
			"e.g. a smaller file",
		])
			expect(failure(message(text)).excerpt?.message).toBe(text);
	});

	test("a 64 KiB body is classified in linear time", () => {
		const links = Array.from({ length: 1612 }, (_, n) => `(https://h${n}.ex/?s=${n})`).join("");
		const dense = message(links);
		expect(links.match(/https:/gu)?.length).toBe(1612);
		expect(Buffer.byteLength(dense)).toBeLessThanOrEqual(65_536);
		expect(failure(dense).detail.providerTextWithheld).toBe(true);
		expect(fastestRun(() => failure(dense))).toBeLessThan(500);
		// Near misses read every character: dotted runs without a slash, signs that start no
		// escape or query, and `/ /`.
		for (const unit of [
			"a.b ",
			"?a ",
			"?=",
			"&a b=",
			"/a ?",
			"%2g",
			"u0025",
			"& #",
			"&amp ",
			"&1x;",
			"a: /",
			"\\\\",
			"\\n",
			". .",
		]) {
			const text = unit.repeat(Math.ceil(65_536 / unit.length)).slice(0, 65_536);
			expect(unsafeUploadText(text)).toBe(false);
			expect(fastestRun(() => unsafeUploadText(text))).toBeLessThan(50);
		}
	});
});

describe("excerpt paths", () => {
	test("a literal key holding a dot or a star never matches a nested path", () => {
		const stored = event(
			upload({
				provider: "poyo",
				http: { method: "POST", endpoint: poyoUpload, status: 422, ms: 1 },
				response: {
					body: JSON.stringify({
						"error.code": "planted_code",
						"detail.*.msg": "planted text",
						detail: { "*": { msg: "planted star" } },
						error: { "type.x": "planted_type", code: "kept_code" },
					}),
				},
			}),
		);
		expect(stored.excerpt).toEqual({ "error.code": "kept_code" });
		expect(stored.providerCode).toBe("kept_code");
		expect(stored.truncated).toBe(true);
	});
});

describe("catalog", () => {
	test("every shipped and queueable model and operation is accepted", () => {
		const models: string[] = [
			"seedream-5.5",
			"doubao-seedream-5-5",
			"z-image",
			"seedance-2-5",
			"seedance-2-5-flash",
			"seedance-2-ext",
			"seedance-2.5-ext",
			"seedance-2-mini",
		];
		const operations: string[] = [
			"generate",
			"edit",
			"animate",
			"interpolate",
			"text-to-image",
			"reference-image-edit",
			"text-to-video",
			"first-frame-to-video",
			"first-and-last-frame-to-video",
			"video-edit",
			"video-reference-to-video",
			"multimodal-reference-to-video",
		];
		for (const entry of releasedOperations) {
			models.push(entry.modelId, entry.key.model);
			operations.push(entry.key.operation, entry.mode);
		}
		for (const row of queuedVideoChoices) {
			models.push(row.model);
			operations.push(...row.operations);
		}
		for (const model of models) expect(event(upload({ model })).model).toBe(model);
		for (const operation of operations)
			expect(event(upload({ operation })).operation).toBe(operation);
	});
});

describe("paths", () => {
	test("a path after a colon label is hidden; URLs and endpoints behave as before", () => {
		const message = (text: string) =>
			event(upload({ response: { body: JSON.stringify({ success: false, message: text }) } }))
				.excerpt?.message;
		expect(message("open:/home/creator/secret.png and dir:~/secret.png")).toBe(
			"open:[path hidden] and dir:[path hidden]",
		);
		expect(inPlace(`retry ${toapisUpload} or https://other.test/a/b`)).toBe(
			`retry ${toapisUpload} or [URL hidden]`,
		);
		expect(inPlace("see http://[::1]:8080/a/b now")).toBe("see [URL hidden] now");
	});
});
