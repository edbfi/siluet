import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { Submission } from "../core/driver";
import { drivers } from ".";
import { answer, connect, type Reply } from "./replies.fixture";

type Fixtures = {
	operation: string;
	task: string;
	accepted: Record<string, Reply>;
	refused: Record<string, Reply>;
	uncertain: Record<string, Reply>;
	expected: { files: { url: string; expiresAt: string | undefined }[]; charge: object };
	/**
	 * One reply when a single form takes the file. Several when the provider first names a place, and the
	 * last request holds nothing but the file.
	 */
	uploaded: Reply | Reply[];
} & Record<
	| "throttled"
	| "unauthorized"
	| "queued"
	| "running"
	| "finished"
	| "failed"
	| "missing"
	| "uploadRefused"
	| "keyAccepted",
	Reply
>;

/** Every provider in the list runs these tests with its own `fixtures/replies.json`. */
describe.each(drivers.map((driver) => [driver.id, driver] as const))("%s", (id, driver) => {
	const fixtures: Fixtures = require(`./${id}/fixtures/replies.json`);
	const { operation, task } = fixtures;
	const submission: Submission = { operation, model: "example", input: { prompt: "A boat" } };

	afterEach(() => {
		setSystemTime();
	});

	test.each(Object.keys(fixtures.accepted))("accepts a task: %s", async (name) => {
		const { context, sent } = connect(() => answer(fixtures.accepted[name]));
		expect(await driver.submit(context, submission)).toEqual({ outcome: "accepted", task });
		expect(sent).toHaveLength(1);
		expect(sent[0].init.method).toBe("POST");
		expect(sent[0].init.redirect).toBe("error");
		expect(new Headers(sent[0].init.headers).get("Authorization")).toBe("Bearer test-key");
	});

	test.each(Object.keys(fixtures.refused))("reports a refusal: %s", async (name) => {
		const { context } = connect(() => answer(fixtures.refused[name]));
		expect(await driver.submit(context, submission)).toMatchObject({
			outcome: "refused",
			message: expect.stringMatching(/\w/),
		});
	});

	test("says that a throttled submission may be repeated, and no other refusal", async () => {
		const submit = (reply: Reply) =>
			driver.submit(connect(() => answer(reply)).context, submission);
		const waits = (retryAfterMs: unknown) => ({ outcome: "refused", retryAfterMs });
		const { headers, ...unspecified } = fixtures.throttled;
		expect(await submit(fixtures.throttled)).toMatchObject(waits(7000));
		expect(await submit(unspecified)).toMatchObject(waits(expect.any(Number)));
		expect(await submit({ ...refusal, headers })).toMatchObject(waits(undefined));
	});

	test("reports throttling with the time to wait", async () => {
		const { context } = connect(() => answer(fixtures.throttled));
		await expect(driver.status(context, operation, task)).rejects.toMatchObject({
			reason: "throttled",
			retryAfterMs: 7000,
		});
	});

	test.each(Object.keys(fixtures.uncertain))("does not guess an outcome: %s", async (name) => {
		const { context, sent } = connect(() => answer(fixtures.uncertain[name]));
		expect((await driver.submit(context, submission)).outcome).toBe("unknown");
		expect(sent).toHaveLength(1);
	});

	const [acceptance] = Object.values(fixtures.accepted);
	const [refusal] = Object.values(fixtures.refused);
	test.each<[string, () => Response]>([
		[
			"no reply",
			() => {
				throw new Error("connection reset");
			},
		],
		["an empty reply", () => new Response("")],
		["a web page", () => new Response("<h1>Bad gateway</h1>", { status: 502 })],
		[
			"a web page instead of a refusal",
			() => new Response("<h1>Bad request</h1>", { status: 400 }),
		],
		["half a reply", () => new Response(JSON.stringify(acceptance.body).slice(0, -20))],
		["a task with an error status", () => answer({ ...acceptance, status: 500 })],
		[
			"a refusal that names a task",
			() => answer({ ...refusal, body: { ...Object(acceptance.body), ...Object(refusal.body) } }),
		],
		[
			"a rate limit with an unusable task ID",
			() => {
				const { throttled } = fixtures;
				const body = { ...Object(acceptance.body), ...Object(throttled.body) };
				return answer(withTask({ ...throttled, body }, ""));
			},
		],
		["a refusal with a server error", () => answer({ ...refusal, status: 502 })],
		["a task ID that fits no address", () => answer(withTask(acceptance, "../other?x=1"))],
	])("treats a lost submission as unknown: %s", async (_, reply) => {
		const { context, sent } = connect(reply);
		expect((await driver.submit(context, submission)).outcome).toBe("unknown");
		expect(sent).toHaveLength(1);
	});

	function withTask(reply: Reply, other: string): Reply {
		return { ...reply, body: JSON.parse(JSON.stringify(reply.body).replaceAll(task, other)) };
	}

	test("treats a connection cut during the reply as unknown", async () => {
		const text = JSON.stringify(acceptance.body);
		const received: string[] = [];
		using server = Bun.listen({
			hostname: "127.0.0.1",
			port: 0,
			socket: {
				data(socket, data) {
					received.push(data.toString());
					// All of the JSON arrives, but fewer bytes than announced.
					socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${text.length + 10}\r\n\r\n${text}`);
					socket.end();
				},
			},
		});
		const { context } = connect(() => new Response());
		context.fetch = (url, init) =>
			fetch(`http://127.0.0.1:${server.port}${new URL(url).pathname}`, init);
		expect((await driver.submit(context, submission)).outcome).toBe("unknown");
		expect(received.join("").match(/POST /g)).toHaveLength(1);
	});

	test("never takes a reserved field from the input", async () => {
		const { context, sent } = connect(() => answer(acceptance));
		const planted = Object.fromEntries(driver.reservedFields.map((name) => [name, "planted"]));
		const input = {
			...planted,
			prompt: "A boat",
			metadata: { ...planted, seed: 1, extra: [{ ...planted, steps: 2 }] },
		};
		await driver.submit(context, { ...submission, input });
		const body = String(sent[0].init.body);
		expect(body).not.toContain("planted");
		expect(body).toContain('"model":"example"');
		expect(body).toContain('"metadata":{"seed":1,"extra":[{"steps":2}]}');
		expect(input.metadata).toMatchObject(planted);
	});

	test("sends nothing for an operation it does not have", async () => {
		const { context, sent } = connect(() => answer(acceptance));
		for (const unknown of ["", "constructor", "../generate"])
			expect(await driver.submit(context, { ...submission, operation: unknown })).toMatchObject({
				outcome: "refused",
			});
		expect(sent).toEqual([]);
	});

	test("follows a task", async () => {
		const status = (reply: Reply) =>
			driver.status(connect(() => answer(reply)).context, operation, task);
		expect(await status(fixtures.queued)).toMatchObject({
			state: "queued",
			charge: { state: "pending" },
		});
		expect(await status(fixtures.running)).toMatchObject({
			state: "running",
			progress: expect.any(Number),
			charge: { state: "pending" },
		});
		expect(await status(fixtures.missing)).toEqual({ state: "missing" });
	});

	test("reports a failed task with its reason and that it was free", async () => {
		const { context } = connect(() => answer(fixtures.failed));
		expect(await driver.status(context, operation, task)).toMatchObject({
			state: "failed",
			message: expect.stringMatching(/\w/),
			charge: { state: "settled", amount: 0 },
		});
	});

	test("keeps the deadline of a result link after it has expired", async () => {
		const { context } = connect(() => answer(fixtures.finished));
		const check = async () => {
			const task = await driver.status(context, operation, fixtures.task);
			if (task.state !== "finished") throw new Error(`The task is ${task.state}.`);
			expect(task.charge).toMatchObject(fixtures.expected.charge);
			expect(
				task.files.map(({ url, expiresAt }) => ({ url, expiresAt: expiresAt?.toISOString() })),
			).toEqual(fixtures.expected.files);
		};
		await check();
		setSystemTime(new Date("2030-01-01"));
		await check();
	});

	test("takes only secure links from a result, and says when a file has none", async () => {
		const body = JSON.parse(JSON.stringify(fixtures.finished.body).replaceAll('"https:', '"http:'));
		const { context } = connect(() => answer({ ...fixtures.finished, body }));
		expect(await driver.status(context, operation, task)).toMatchObject({
			state: "finished",
			files: [],
			notice: expect.stringContaining("no secure link"),
		});
	});

	test.each<[string, () => Response]>([
		[
			"no reply",
			() => {
				throw new Error("connection reset");
			},
		],
		["a web page", () => new Response("<h1>Not found</h1>", { status: 404 })],
		["a server error", () => answer({ ...fixtures.finished, status: 500 })],
		["another task", () => answer(withTask(fixtures.finished, "another"))],
	])("draws no conclusion about a task from %s", async (_, reply) => {
		const { context } = connect(reply);
		await expect(driver.status(context, operation, task)).rejects.toMatchObject({
			reason: "unavailable",
		});
	});

	test("puts only a valid task ID in an address", async () => {
		const { context, sent } = connect(() => answer(fixtures.running));
		for (const invalid of ["", "..", "a/b", "a?b", "a%2Fb", "ä", "a".repeat(257)])
			await expect(driver.status(context, operation, invalid)).rejects.toMatchObject({
				reason: "refused",
			});
		expect(sent).toEqual([]);
	});

	test("checks a key", async () => {
		const check = (reply: () => Response) => driver.checkKey(connect(reply).context);
		await check(() => answer(fixtures.keyAccepted));
		for (const [reply, reason] of [
			[() => answer(fixtures.unauthorized), "unauthorized"],
			[() => answer(fixtures.throttled), "throttled"],
			[() => new Response("<h1>Hello</h1>"), "unavailable"],
		] as const)
			await expect(check(reply)).rejects.toMatchObject({ reason });
	});

	const { upload } = driver;
	if (!upload) return;
	const bytes = new Uint8Array(3242).map((_, index) => index);
	const file = {
		name: 'my "best"\r\nphoto.png',
		type: "image/png",
		size: bytes.length,
		stream: () => new Blob([bytes]).stream(),
	};

	const steps = [fixtures.uploaded].flat();

	test("uploads a file unchanged", async () => {
		let received: Blob | undefined;
		let served = 0;
		using server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(incoming) {
				const reply = steps[served++];
				if (!Array.isArray(fixtures.uploaded)) {
					const form = await incoming.formData();
					expect([...form.keys()]).toEqual(["file"]);
					received = form.get("file") as File;
				} else if (served === steps.length) received = await incoming.blob();
				else expect((await incoming.blob()).size).toBe(0);
				return answer(reply);
			},
		});
		const { context } = connect(() => new Response());
		context.fetch = (url, init) => fetch(new URL(new URL(url).pathname, server.url), init);
		const { url } = await upload(context, file);
		expect(served).toBe(steps.length);
		expect(url).toStartWith("https://");
		expect(received?.type).toBe("image/png");
		expect(new Uint8Array((await received?.arrayBuffer()) ?? [])).toEqual(bytes);
	});

	test("explains why an upload did not work", async () => {
		const attempt = (reply: Reply, changed = {}) =>
			upload(connect(() => answer(reply)).context, { ...file, ...changed });
		await expect(attempt(fixtures.uploadRefused)).rejects.toMatchObject({ reason: "refused" });
		await expect(attempt(fixtures.throttled)).rejects.toMatchObject({
			reason: "throttled",
			retryAfterMs: 7000,
		});
		await expect(attempt(fixtures.unauthorized)).rejects.toMatchObject({ reason: "unauthorized" });
		await expect(attempt(steps[0], { size: 1 })).rejects.toMatchObject({
			reason: "unavailable",
		});
		await expect(attempt(steps[0], { type: "text/html" })).rejects.toMatchObject({
			reason: "refused",
		});
	});
});
