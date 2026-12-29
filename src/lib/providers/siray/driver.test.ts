import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { Submission } from "../../core/driver";
import type { Json, JsonObject } from "../../core/json";
import { answer, connect, type Reply } from "../replies.fixture";
import { siray } from "./driver";
import replies from "./fixtures/replies.json";
import { signPut } from "./storage";

const { task } = replies;
const submission: Submission = { operation: "video.generate", model: "example", input: {} };

function status(reply: Reply) {
	return siray.status(connect(() => answer(reply)).context, "video.generate", task);
}

test.each([
	["image.generate", "https://api.siray.ai/v1/images/generations/async"],
	["video.generate", "https://api.siray.ai/v1/video/generations"],
])("sends %s and looks its task up at the documented addresses", async (operation, address) => {
	const submitted = connect(() => answer(replies.accepted.plain));
	await siray.submit(submitted.context, { ...submission, operation, input: { prompt: "A boat" } });
	expect(submitted.sent[0].url).toBe(address);
	expect(JSON.parse(String(submitted.sent[0].init.body))).toEqual({
		model: "example",
		prompt: "A boat",
	});

	const checked = connect(() => answer(replies.running));
	await siray.status(checked.context, operation, task);
	expect(checked.sent.map(({ url }) => url)).toEqual([`${address}/${task}`]);
});

test("refuses only when the status and every code agree", async () => {
	const attempt = (status: number, body: JsonObject) =>
		siray.submit(connect(() => answer({ source: "", status, body })).context, submission);
	const message = "No";
	expect(await attempt(400, { code: "InvalidParameter", message })).toEqual({
		outcome: "refused",
		message,
		code: "InvalidParameter",
		retryAfterMs: undefined,
	});
	const doubtful: [number, JsonObject][] = [
		[429, { code: "InternalServiceError", message }],
		[429, { error: { code: 500, message } }],
		[429, { error: { code: "500", message } }],
		[429, { code: 0, message }],
		[429, { code: 1001, message }],
		[200, { code: "failure", message, id: "req_1" }],
		[200, { id: "req_1", error: { code: 500, message } }],
		[200, { id: "req_1", fail_code: "TaskSubmitFailed" }],
		[503, { error: { code: "model_not_found", message }, fail_code: "TaskSubmitFailed" }],
		[503, { error: { code: "model_not_found", message }, code: 500 }],
		[400, { code: 500, message }],
		[500, { code: 400, message }],
		[200, { code: 200, message }],
		[200, { code: "InvalidParameter", message }],
	];
	for (const [status, body] of doubtful)
		expect((await attempt(status, body)).outcome, JSON.stringify(body)).toBe("unknown");
});

test("reads the progress of a task", async () => {
	const read = async (progress: Json) => {
		const data = { ...replies.running.body.data, progress };
		return (await status({ ...replies.running, body: { code: "success", data } })).progress;
	};
	expect(await read("50%")).toBe(50);
	expect(await read("33.5%")).toBe(33.5);
	for (const unusable of ["", "half", "50", "101%", "-1%", 50, null])
		expect(await read(unusable)).toBeUndefined();
});

test("saves a layered image and its layers, and each file once", async () => {
	const [whole, ...layers] = ["output", "background", "layer"].map(
		(name) => `https://api.siray.ai/redirect/example-${name}`,
	);
	const urls = (state: Awaited<ReturnType<typeof status>>) =>
		state.state === "finished" && state.files.map(({ url }) => url);
	expect(urls(await status(replies.layers))).toEqual([whole, ...layers]);
	const outputs_metadata = [...replies.layers.body.data.outputs_metadata, { size: "1024x1024" }];
	const data = { ...replies.layers.body.data, outputs: [whole, ...layers], outputs_metadata };
	const repeated = { ...replies.layers, body: { code: "success", data } };
	const state = await status(repeated);
	expect(urls(state)).toEqual([whole, ...layers]);
	expect(state).not.toHaveProperty("notice", expect.any(String));
});

test("asks again for a finished task that does not list its files yet", async () => {
	const { outputs: _, ...data } = replies.finished.body.data;
	const early = { ...replies.finished, body: { code: "success", data } };
	await expect(status(early)).rejects.toMatchObject({ reason: "unavailable" });
});

test("says nothing about a finished task, whose reason to fail is its result", async () => {
	expect(await status(replies.finished)).toMatchObject({ state: "finished", message: undefined });
});

test("gives the code of a failure without a reason", async () => {
	const data = { ...replies.failed.body.data, fail_reason: "" };
	expect(await status({ ...replies.failed, body: { code: "success", data } })).toMatchObject({
		state: "failed",
		message: "InputTextSensitiveContentDetected",
	});
});

test("reads the balance and nothing about the owner", async () => {
	const read = (reply: Reply) => siray.balance?.(connect(() => answer(reply)).context);
	expect(await read(replies.keyAccepted)).toEqual({ amount: 121.1, currency: "USD" });

	const { available_balance: _, ...owner } = replies.keyAccepted.body.data;
	const changes: [number, JsonObject][] = [
		[200, { data: owner }],
		[200, { code: 500 }],
		[500, {}],
		[403, { code: 403, message: "" }],
	];
	for (const [status, change] of changes) {
		const reply = { source: "", status, body: { ...replies.keyAccepted.body, ...change } };
		const error = await read(reply)?.catch((error) => error);
		expect(error).toBeInstanceOf(Error);
		expect(Bun.inspect(error)).not.toMatch(/alice|user-3f8a2c1d/);
	}
});

test("signs like the example of Amazon", () => {
	// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html, "PUT Object"
	const headers = {
		date: "Fri, 24 May 2013 00:00:00 GMT",
		"x-amz-content-sha256": "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
		"x-amz-date": "20130524T000000Z",
		"x-amz-storage-class": "REDUCED_REDUNDANCY",
	};
	expect(
		signPut(new URL("https://examplebucket.s3.amazonaws.com/test%24file.text"), headers, {
			id: "AKIAIOSFODNN7EXAMPLE",
			secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
			region: "us-east-1",
		}),
	).toBe(
		"AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class,Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd",
	);
});

describe("uploads", () => {
	const [place, stored] = replies.uploaded as [Reply, Reply];
	const grant = (place.body as { data: JsonObject }).data;
	const file = {
		name: "a boat(1).png",
		type: "image/png",
		size: 6,
		stream: () => new Blob(["A boat"]).stream(),
	};

	afterEach(() => {
		setSystemTime();
	});

	/** Uploads the file with a changed place or a changed answer of the storage. */
	function send(change: JsonObject = {}, reply = () => answer(stored)) {
		const body = { data: { ...grant, ...change } };
		const answers = [() => answer({ ...place, body }), reply];
		const { context, sent } = connect(() => (answers.shift() as typeof reply)());
		return { result: siray.upload?.(context, file), sent };
	}

	test("shows the key only to the provider, and signs for the storage", async () => {
		setSystemTime(new Date("2026-12-29T12:00:00Z"));
		const { result, sent } = send();
		expect(await result).toEqual({
			url: "https://files.example/uploads/example/a%20boat%281%29.png",
		});
		const [first, second] = sent;
		expect(sent).toHaveLength(2);
		expect(first.url).toBe("https://api-gateway.siray.ai/api/model-verse/sts-token");
		expect(first.init.method).toBe("POST");
		expect(new Headers(first.init.headers).get("Authorization")).toBe("API-KEY test-key");

		expect(second.url).toBe(
			"https://storage.example/example-bucket/uploads/example/a%20boat%281%29.png",
		);
		expect(second.init).toMatchObject({ method: "PUT", redirect: "error" });
		// The signature was computed apart from this code, with Python's hmac and hashlib.
		expect(Object.fromEntries(new Headers(second.init.headers).entries())).toEqual({
			accept: "application/json",
			authorization:
				"AWS4-HMAC-SHA256 Credential=example-id/20261229/cn-bj/s3/aws4_request,SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token,Signature=b253fb526532542cc7b65ebc5e6e266e7df6c5ea071a45058207e1421a2c482d", // gitleaks:allow, signed with the made-up secret
			"content-length": "6",
			"content-type": "image/png",
			"x-amz-content-sha256": "d29b73f004a063b7cef7928e7881c2c1270e23fb5136ea0eb48acf5ebbca15fb",
			"x-amz-date": "20261229T120000Z",
			"x-amz-security-token": "example-token",
		});
		expect(await new Response(second.init.body).text()).toBe("A boat");
	});

	test("states the length of what it streams", async () => {
		let headers: Headers | undefined;
		using server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(incoming) {
				if (incoming.method === "POST") return answer(place);
				headers = incoming.headers;
				await incoming.blob();
				return new Response();
			},
		});
		const { context } = connect(() => new Response());
		context.fetch = (url, init) => fetch(new URL(new URL(url).pathname, server.url), init);
		await siray.upload?.(context, file);
		expect(headers?.get("content-length")).toBe("6");
		expect(headers?.has("transfer-encoding")).toBe(false);
	});

	test("takes the region from the place, and a host without a scheme", async () => {
		const credentials = { ...(grant.credentials as JsonObject), region: "example-region" };
		const { result, sent } = send({ credentials, access_endpoint: "files.example" });
		expect((await result)?.url).toStartWith("https://files.example/uploads/");
		expect(new Headers(sent[1].init.headers).get("Authorization")).toContain(
			"/example-region/s3/aws4_request",
		);
	});

	test.each<[string, JsonObject]>([
		["no credentials", { credentials: null }],
		["a token that fits no header", { credentials: { security_token: "example-token\r\n" } }],
		["no bucket", { bucket_name: "" }],
		["a folder above the bucket", { upload_path: "../other" }],
		["no storage", { upload_endpoint: null }],
		["an insecure storage", { upload_endpoint: "http://storage.example" }],
		["a storage with credentials", { upload_endpoint: "https://a:b@storage.example" }],
		["no public address", { access_endpoint: null }],
		["an insecure public address", { access_endpoint: "http://files.example" }],
	])("sends no file to an unusable place: %s", async (_, { credentials, ...change }) => {
		const changed =
			credentials === undefined
				? change
				: { credentials: credentials && { ...Object(grant.credentials), ...Object(credentials) } };
		const { result, sent } = send(changed);
		const error = await result?.catch((error) => error);
		expect(error).toMatchObject({ reason: "unavailable" });
		expect(Bun.inspect(error)).not.toMatch(/example-(id|secret|token)/);
		expect(sent).toHaveLength(1);
	});

	test.each([
		[400, "unavailable"],
		[403, "unavailable"],
		[413, "refused"],
		[429, "throttled"],
		[503, "unavailable"],
	])("keeps the storage's own words out of an error: HTTP %d", async (status, reason) => {
		const words = "<Error><AWSAccessKeyId>example-id</AWSAccessKeyId></Error>";
		const { result } = send({}, () => new Response(words, { status }));
		const error = await result?.catch((error) => error);
		expect(error).toMatchObject({ reason });
		expect(Bun.inspect(error)).not.toMatch(/example-(id|secret|token)/);
	});

	test("sends nothing when the file cannot be read whole", async () => {
		const { context, sent } = connect(() => answer(place));
		const broken = new ReadableStream({ pull: () => Promise.reject(new Error("disk")) });
		for (const stream of [() => new Blob(["A bo"]).stream(), () => broken])
			await expect(siray.upload?.(context, { ...file, stream })).rejects.toMatchObject({
				reason: "unavailable",
			});
		expect(sent).toEqual([]);
	});
});
