import { expect, test } from "bun:test";
import { fastestRun } from "../../../../../tests/linear-time";
import { failed } from "./recorder.fixture";
import { type RecordInput, redactEvent } from "./redaction";
import { buildReport, relatedEvents } from "./report";

const poyo = "https://api.poyo.ai/api/generate/status/{task_id}";
const toapis = "https://toapis.com/v1/videos/generations/{task_id}";

// Status events are reserved. Exercise the registered task excerpts through the same
// event envelope as the other diagnostics fixtures.
function status(endpoint: string, body: unknown, extra: Partial<RecordInput> = {}) {
	const { event } = redactEvent(
		failed({
			provider: endpoint === poyo ? "poyo" : "toapis",
			http: { method: "GET", endpoint, status: 200, ms: 12 },
			response: { body: JSON.stringify(body) },
			...extra,
		}),
		{ now: 0, runtime: "runtime" },
	);
	if (!event) throw new Error("Missing event");
	return { id: 1, ...event };
}

test("a rejected alternate and invalid siblings protect every identifier and the copied report", () => {
	const body = {
		id: "task_PrimaryMarker",
		request_id: "AlternateMarker",
		error: {
			message: "Try again with ?ticket=PrimaryMarker&n=2 then #cap=AlternateMarker",
			code: "SiblingMarker",
			type: "service_error",
			reason: "AlternateMarker",
		},
		result: {
			type: "wrong",
			data: [
				{ url: "https://files.example/a?ticket=PrimaryMarker&n=2" },
				null,
				{},
				{},
				{},
				{},
				{
					url: "http://127.0.0.1/image?private=SiblingMarker",
					fallback_url: "https://name:pass@files.example/b#cap=AlternateMarker",
				},
			],
		},
	};
	const event = status(toapis, body, {
		ids: { providerTask: "task_PrimaryMarker" },
		response: {
			headers: { "x-request-id": "SiblingMarker", "x-trace-id": "safe_request" },
			body: new TextEncoder().encode(JSON.stringify(body)),
		},
	});
	const report = buildReport(event, event, relatedEvents(event, event, event, [], 0), {
		now: () => 0,
	});
	expect(JSON.stringify([event, report])).not.toMatch(/marker|ticket|cap=|files\.example/iu);
	expect(event.ids.providerTask).toBeNull();
	expect(report.text).toContain("Provider request ID (x-trace-id): safe_request");
	expect(report.text).toContain("Error code: service_error");
	expect(report.text).toContain("Try again with [URL hidden] then [URL hidden]");
});

test("whole suffixes, bare pairs and decoded values disappear before the excerpt is shortened", () => {
	const file_url =
		"https://media.example/out?track=QueryMarker&next=abc%2Bdefg#ref=FragMarker&n=Red+cloud";
	const files = [{ file_url, file_type: "wrong" }];
	for (const echo of [
		"?track=QueryMarker&next=abc%2Bdefg",
		"track=QueryMarker&next=abc+defg",
		"track=QueryMarker",
		"#ref=FragMarker&n=Red+cloud",
		"ref=FragMarker&n=Red cloud",
		"ref=FragMarker",
		"Red cloud",
		"abc+defg",
		"QUERYMARKER",
		"Frag\\u004darker",
		"Query%2500Marker",
		encodeURIComponent(encodeURIComponent("ref=FragMarker")),
	]) {
		const event = status(poyo, {
			message: `Retry ${echo} later`,
			data: { files, status: "failed", error_message: `${"x ".repeat(253)}track=QueryMarker` },
		});
		expect({ echo, message: event.excerpt?.message }).toEqual({
			echo,
			message: "Retry [URL hidden] later",
		});
		expect(event.excerpt?.["data.error_message"]).toBe("x ".repeat(253));
		expect(event.excerpt?.["data.status"]).toBe("failed");
		expect(event.truncated).toBe(true);
	}
});

test("short bare values withhold only ambiguous fields, even inside verified IDs", () => {
	const files = [{ file_url: "https://media.example/x?k=Q7&v=1&empty=#part=Zx" }];
	const event = status(
		poyo,
		{
			message: "Try ?k=Q7&v=1&empty= later",
			code: 500,
			error: { message: "One more attempt", code: "code_Zx", type: "busy" },
			data: { files, task_id: "task_q7", error_message: "token %51%37" },
		},
		{ ids: { providerTask: "task_Q7" } },
	);
	expect(event.detail.providerTextWithheld).toBe(true);
	expect(event.ids.providerTask).toBeNull();
	expect(event.summary).toContain("HTTP 200");
	expect(event.excerpt).toEqual({
		message: "Try [URL hidden] later",
		code: "500",
		"error.type": "busy",
		"error.message": "One more attempt",
	});
	const verified = status(
		poyo,
		{ data: { files, task_id: "task_Q7", status: "failed" } },
		{
			sensitive: { textHeld: false, verifiedIds: new Set(["task_Q7"]) },
		},
	);
	expect(verified.excerpt).toEqual({ "data.status": "failed" });
});

test("an unavailable or incomplete result read keeps local facts and no provider identifiers", () => {
	for (const body of [undefined, '{"result":', " ".repeat(65537), new Uint8Array(65537)]) {
		const event = status(toapis, null, {
			ids: { providerTask: "VerifiedMarker" },
			sensitive: { verifiedIds: new Set(["VerifiedMarker"]) },
			response: {
				headers: { "x-request-id": "HeaderMarker" },
				contentType: "text/TypeMarker",
				body,
			},
		});
		expect(event.http?.ms).toBe(12);
		expect(event.detail.providerTextWithheld).toBe(true);
		expect(JSON.stringify(event)).not.toMatch(/marker/iu);
	}
});

test("a dense result read cannot multiply the number of matches by the file count", () => {
	const files = Array.from({ length: 650 }, (_, i) => ({
		file_url: `https://h.example/x?key${i}=RepeatMarker`,
	}));
	const body = { data: { files }, message: "RepeatMarker ".repeat(1850) };
	expect(JSON.stringify(body).length).toBeLessThan(65536);
	expect(JSON.stringify(status(poyo, body))).not.toContain("RepeatMarker");
	expect(fastestRun(() => status(poyo, body))).toBeLessThan(500);
});

test("decoding a short value must not turn it into a replacement for individual characters", () => {
	const files = [{ file_url: "https://media.example/x?k=%51%37%39#%58%59%5A" }];
	const event = status(poyo, {
		message: "token Q79",
		data: { files, error_message: "token XYZ" },
		error: { message: "Rejected k=Q79" },
	});
	expect(event.detail.providerTextWithheld).toBe(true);
	expect(event.excerpt).toEqual({ "error.message": "Rejected [URL hidden]" });
});

test("rejecting a file before parsing its URL cannot expose either suffix", () => {
	const files = [
		{ file_url: "https://[bad/?opaque=Ledger%4Darker&bad=%xx#route?sig=AnchorMarker" },
		"https://cdn.example/?discard=InvalidMarker",
	];
	const event = status(poyo, {
		message: "See LedgerMarker and sig=AnchorMarker",
		data: { files, task_id: "InvalidMarker" },
	});
	expect(event.excerpt).toEqual({ message: "See [URL hidden] and [URL hidden]" });
});

test("known result links from the caller protect standalone echoes or fail closed when unavailable", () => {
	const body = { message: "PrivateMarker", code: "busy", data: { task_id: "safe_task" } };
	const link = "https://media.example/?sig=PrivateMarker";
	const event = status(poyo, body, { sensitive: { resultUrls: [link] } });
	expect(event.excerpt).toEqual({
		message: "[URL hidden]",
		code: "busy",
		"data.task_id": "safe_task",
	});
	const unavailable = status(poyo, body, { sensitive: { resultUrls: null } });
	expect(unavailable.excerpt).toBeNull();
	expect(unavailable.detail.providerTextWithheld).toBe(true);
});

test("a rejected, escaped URL and a repeated JSON key still protect the original values", () => {
	const url = "https://cdn.example/outputs?key=OriginalMarker#fragment=HiddenMarker";
	const body = `{"data":{"files":[{"file_url":"${url}","file_url":"https://cdn.example/b"},{"file_url":"${encodeURIComponent("https://cdn.example/?key=EncodedMarker")}"}]},"message":"key=OriginalMarker HiddenMarker EncodedMarker"}`;
	const event = status(poyo, null, { response: { body } });
	expect(event.excerpt?.message).toBe("[URL hidden] [URL hidden] [URL hidden]");
});

test("many overlapping signatures cannot exhaust the redactor's span storage", () => {
	const values = Array.from({ length: 60 }, (_, i) => `sig=${"A".repeat(8 + i)}`).join("&");
	const files = [{ file_url: `https://files.example/out?${values}` }];
	const event = status(poyo, { data: { files, status: "failed" }, message: "A".repeat(2000) });
	expect(event.excerpt).toEqual({ "data.status": "failed" });
	expect(event.detail.providerTextWithheld).toBe(true);
});

test("links embedded in provider text protect echoes in other fields and keep the surrounding detail", () => {
	const event = status(poyo, {
		message: "Could not read (https://files.example/out?k=SecretMarker).",
		data: { error_message: "bad k=SecretMarker", task_id: "SecretMarker" },
	});
	expect(event.excerpt).toEqual({
		message: "Could not read ([URL hidden]).",
		"data.error_message": "bad [URL hidden]",
	});
});

const encodedFile = (name: string) =>
	`https://cdn.example/${name}?sig=QueryMarker#ref=FragmentMarker`.replace(
		/./gu,
		(char) => `%${char.charCodeAt(0).toString(16)}`,
	);

const encodedLink = encodedFile("out");

for (const endpoint of [poyo, toapis]) {
	test(`encoded rejected ${endpoint === poyo ? "Poyo file" : "ToAPIs last frame"} protects bare echoes in reports and IDs`, () => {
		const links = [encodedLink, encodeURIComponent(encodedLink)];
		if (endpoint === poyo) links.push(encodedFile("a out"));
		for (const link of links) {
			const body = JSON.stringify({
				error: { message: "Retry QueryMarker then FragmentMarker", code: "QueryMarker" },
				request_id: "FragmentMarker",
				...(endpoint === poyo
					? { data: { files: [link] } }
					: {
							result: {
								data: [
									{ [link === encodedLink ? "last_frame_url" : "fallback_last_frame_url"]: link },
								],
							},
						}),
			});
			const event = status(endpoint, null, {
				ids: { providerTask: "task_FragmentMarker" },
				response: { body, headers: { "x-request-id": "QueryMarker" } },
			});
			const report = buildReport(event, event, relatedEvents(event, event, event, [], 0), {
				now: () => 0,
			});
			expect(JSON.stringify([event, report])).not.toContain("Marker");
			expect(report.text).toContain("Retry [URL hidden] then [URL hidden]");
		}
	});
}

test("a rejected last frame with no recognizable host is protected even under a discarded key", () => {
	const body = String.raw`{"result":{"data":[{"last_frame_\u0075rl":"bad?sig=OriginalMarker#frag=SecondMarker","last_frame_url":null}]},"error":{"message":"Retry OriginalMarker and SecondMarker"}}`;
	const event = status(toapis, null, { response: { body } });
	expect(event.excerpt).toEqual({ "error.message": "Retry [URL hidden] and [URL hidden]" });
});

test("a discarded file beyond the decoding budget withholds all provider fields", () => {
	const link = encodeURIComponent(encodeURIComponent(encodedLink));
	const body = `{"data":{"files":["${link}"]},"data":{},"message":"Retry QueryMarker"}`;
	const event = status(poyo, null, {
		response: { body, headers: { "x-request-id": "QueryMarker" } },
		ids: { providerTask: "task_FragmentMarker" },
	});
	expect(event.detail.providerTextWithheld).toBe(true);
	expect(event.excerpt).toBeNull();
	expect(event.ids.providerRequest).toBeNull();
	expect(event.ids.providerTask).toBeNull();
	expect(event.http?.status).toBe(200);
});

test("literal delimiters do not mask encoded pairs in rejected file fields", () => {
	const files = [{ file_url: "bad?sig%3DMixedMarker#ref%3DAnchorMarker" }];
	const event = status(poyo, {
		message: "Retry MixedMarker then AnchorMarker",
		data: { files },
	});
	expect(event.excerpt).toEqual({ message: "Retry [URL hidden] then [URL hidden]" });
});

test("a space in the path does not split a wrapped URL in a rejected file", () => {
	const file = encodeURIComponent("Could not read (https://files.example/a out?k=SecretMarker).");
	const body = JSON.stringify({ message: "Retry SecretMarker", data: { files: [file] } });
	const event = status(poyo, null, {
		response: { body, headers: { "x-request-id": "SecretMarker" } },
	});
	const report = buildReport(event, event, relatedEvents(event, event, event, [], 0), {
		now: () => 0,
	});
	expect(JSON.stringify([event.ids.providerRequest, report.text])).not.toContain("SecretMarker");
	expect(event.ids.providerRequest).toBeNull();
	expect(report.text).toContain("Retry [URL hidden]");
});

test("rejected wrapped URLs protect both suffixes across decoding, discarded keys and provider roles", () => {
	for (const [open, close] of [
		["(", ")"],
		["<", ">"],
		["[", "]"],
		["“", "”"],
		["'", "'"],
		['"', '"'],
	]) {
		const value = `Could not read ${open}https://files.example/a out?k=SecretMarker#ref=FragmentMarker${close} please retry`;
		for (const file of [
			value,
			encodeURIComponent(value),
			encodeURIComponent(encodeURIComponent(value)),
		]) {
			const body = `{"result":{"data":[{"last_frame_url":${JSON.stringify(file)},"last_frame_url":null}]},"error":{"message":"Retry SecretMarker and FragmentMarker","code":"FragmentMarker"}}`;
			const event = status(toapis, null, {
				response: { body, headers: { "x-request-id": "SecretMarker" } },
				ids: { providerTask: "task_FragmentMarker" },
			});
			expect(JSON.stringify(event)).not.toContain("Marker");
			expect(event.excerpt).toEqual({ "error.message": "Retry [URL hidden] and [URL hidden]" });
		}
	}
});

test("ambiguous URL boundaries in rejected files withhold provider fields but keep local facts", () => {
	for (const file of [
		"https://files.example/a out?k=SecretMarker.",
		"https://files.example/a out?k=SecretMarker>",
		"bad?k=SecretMarker).",
		"https://files.example/a out?k=SecretMarker later",
		"Could not read (https://files.example/a out?k=SecretMarker.",
		"Could not read https://files.example/a out?k=SecretMarker.",
		"Could not read [https://files.example/a out?k=SecretMarker).",
		"Could not read (https://files.example/a out?k=SecretMarker)continued).",
	]) {
		const body = JSON.stringify({
			error: { message: "Retry SecretMarker", type: "busy" },
			data: { files: [encodeURIComponent(file)] },
		});
		const event = status(poyo, null, {
			response: { body, headers: { "x-request-id": "SecretMarker", "cf-ray": "unrelated" } },
			ids: { providerTask: "task_other" },
		});
		expect(event.excerpt).toBeNull();
		expect(event.providerCode).toBeNull();
		expect(event.ids.providerTask).toBeNull();
		expect(event.ids.providerRequest).toBeNull();
		expect(event.detail.providerTextWithheld).toBeTrue();
		expect(event.http?.status).toBe(200);
	}
});

test("a link in another rejected field can protect an echo in a separate field", () => {
	const file = encodeURIComponent("Could not read (https://files.example/a out?k=SecretMarker).");
	const event = status(poyo, {
		message: "Retry SecretMarker",
		data: { files: [{ reason: file }], task_id: "SecretMarker" },
	});
	expect(event.excerpt).toEqual({ message: "Retry [URL hidden]" });
});

test("an earlier URL cannot hide a later wrapped signature", () => {
	const file = "https://docs.example/help (https://files.example/a out?k=SecretMarker).";
	const event = status(poyo, {
		message: "Retry SecretMarker",
		data: { files: [file], task_id: "SecretMarker" },
	});
	expect(JSON.stringify(event)).not.toContain("SecretMarker");
});
