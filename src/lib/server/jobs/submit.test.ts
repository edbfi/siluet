import { expect, test } from "bun:test";
import { first, hour } from "../../../../tests/fixtures/jobs";
import { scriptedProvider, testStudio } from "../../../../tests/fixtures/studio";

test("a refusal ends the job with the provider's reason, and only a rate limit sends it again", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	provider.answers.push(
		() => ({ outcome: "refused", message: "The size is not supported.", code: "bad_size" }),
		() => ({ outcome: "refused", message: "Slow down.", retryAfterMs: 7000 }),
	);
	const refused = await first(test.send({ prompt: "One" }));
	await test.studio.settled();
	const throttled = await first(test.send({ prompt: "Two" }));
	await test.studio.settled();
	expect(await test.job(refused)).toMatchObject({
		state: "failed",
		message: "The size is not supported.",
		actions: ["remove"],
	});
	expect((await test.job(throttled)).state).toBe("waiting");
	// The hold covers everything sent to this provider.
	await test.send({ prompt: "Three" });
	await test.after(6999);
	expect(provider.submissions).toHaveLength(2);
	await test.after(1);
	expect(provider.submissions).toHaveLength(4);
	await test.after(hour);
	expect(provider.submissions).toHaveLength(4);
	expect((await test.job(throttled)).state).toBe("running");
});

test("a lost reply is never sent again, by itself or after a restart", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	provider.answers.push(
		() => ({ outcome: "unknown", message: "No complete reply arrived." }),
		() => {
			throw new Error("The driver failed.");
		},
	);
	const ids = [
		await first(test.send({ prompt: "One" })),
		await first(test.send({ prompt: "Two" })),
	];
	await test.studio.settled();
	await test.after(48 * hour);
	for (const id of ids) {
		expect(await test.job(id)).toMatchObject({ state: "uncertain", actions: ["remove"] });
		await expect(test.studio.jobs.act(id, "resume")).rejects.toThrow("no longer possible");
	}
	await using restarted = await test.crash();
	await restarted.after(48 * hour);
	expect((await restarted.job(ids[0] ?? "")).state).toBe("uncertain");
	expect(provider.submissions).toHaveLength(2);
});

test("a request that provably never left is sent once the provider can be reached", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const viaNetwork = async (context: Parameters<(typeof provider.answers)[0]>[0]) => {
		try {
			await context.fetch("https://acme.example.com/generate", { method: "POST", body: "{}" });
			return { outcome: "accepted", task: "task" } as const;
		} catch {
			return { outcome: "unknown", message: "No reply." } as const;
		}
	};
	provider.answers.push(viaNetwork, viaNetwork);
	test.outside.online = false;
	const id = await first(test.send({ prompt: "Offline" }));
	await test.studio.settled();
	expect(await test.job(id)).toMatchObject({ state: "waiting", actions: ["cancel"] });
	expect((await test.job(id)).message).toContain("Nothing was sent");
	test.outside.online = true;
	await test.after(4000);
	expect((await test.job(id)).state).toBe("running");
	expect(provider.submissions).toHaveLength(2);
});

test("a driver cannot send a submission twice", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	let received = 0;
	const url = test.host("generate", () => {
		received++;
		return new Response("", { status: 500 });
	});
	provider.answers.push(async ({ fetch }) => {
		await fetch(url, { method: "POST" });
		await fetch(url, { method: "POST" });
		return { outcome: "accepted", task: "twice" };
	});
	const id = await first(test.send({ prompt: "Once" }));
	await test.studio.settled();
	expect(received).toBe(1);
	expect((await test.job(id)).state).toBe("uncertain");
});

test("an uncertain job is found by its reference, where the model has a field for one", async () => {
	const provider = scriptedProvider({ find: true });
	await using test = await testStudio(provider);
	const lost = () => ({ outcome: "unknown", message: "" }) as const;
	provider.answers.push(lost, lost);
	const id = await first(test.send({ prompt: "Find me" }, { operation: "referenced" }));
	await test.studio.settled();
	const other = await first(test.send({ prompt: "No field" }));
	await test.studio.settled();
	expect(provider.submissions[0]?.reference).toEqual({ field: "client_id", value: id });
	expect(provider.submissions[1]?.reference).toBeUndefined();
	await test.after(2000);
	expect((await test.job(id)).state).toBe("uncertain");
	provider.found = "task-found";
	await test.after(2000);
	expect(await test.job(id)).toMatchObject({ state: "running", task: "task-found" });
	expect((await test.job(other)).state).toBe("uncertain");
	expect(provider.submissions).toHaveLength(2);
});

test("a crash at any step around a submission never sends it twice", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	// Accepted by Siluet, and nothing has left yet.
	test.outside.online = false;
	provider.answers.push(async ({ fetch }) => {
		await fetch("https://acme.example.com/", {}).catch(() => {});
		return { outcome: "unknown", message: "" };
	});
	const id = await first(test.send({ prompt: "Kept" }));
	await test.studio.settled();
	const before = scriptedProvider();
	{
		await using restarted = await test.crash(before);
		await restarted.after(4000);
		expect((await restarted.job(id)).state).toBe("running");
		expect(before.submissions).toHaveLength(1);
	}

	// While the request is on its way.
	const leaving = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<void>();
	provider.answers.push(async () => {
		leaving.resolve();
		await answered.promise;
		return { outcome: "accepted", task: "task-late" };
	});
	test.clock.now += 4000;
	const settled = test.studio.settled();
	await leaving.promise;
	const during = scriptedProvider();
	{
		await using restarted = await test.crash(during);
		await restarted.after(hour);
		expect((await restarted.job(id)).state).toBe("uncertain");
		expect(during.submissions).toEqual([]);
	}

	// Once the answer is recorded.
	answered.resolve();
	await settled;
	const after = scriptedProvider();
	{
		await using restarted = await test.crash(after);
		await restarted.after(2000);
		expect(await restarted.job(id)).toMatchObject({ state: "running", task: "task-late" });
		expect(after.submissions).toEqual([]);
		expect(after.checks).toEqual(["task-late"]);
	}
});

test("a restart still counts the requests that were just sent", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	await test.send({ prompt: "Batch" }, { jobs: 5 });
	await test.studio.settled();
	expect(provider.submissions).toHaveLength(3);
	const next = scriptedProvider();
	await using restarted = await test.crash(next);
	await restarted.studio.settled();
	expect(next.submissions).toEqual([]);
	await restarted.after(1000);
	expect(next.submissions).toHaveLength(2);
});

test("a reply that cannot be recorded yet holds up nothing else, and is recorded later", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	const failed = Promise.withResolvers<void>();
	let isBroken = true;
	const reply = { outcome: "refused" as const, message: "" };
	Object.defineProperty(reply, "message", {
		get() {
			if (!isBroken) return "Not allowed.";
			failed.resolve();
			throw new Error("The disk does not answer.");
		},
	});
	provider.answers.push(() => reply);
	const id = await first(test.send({ prompt: "Kept safe" }));
	await failed.promise;
	await test.studio.preferences.set("savePrompts", false);
	expect((await test.job(id)).state).toBe("submitting");
	isBroken = false;
	await test.studio.settled();
	expect(await test.job(id)).toMatchObject({ state: "failed", message: "Not allowed." });
	expect(provider.submissions).toHaveLength(1);
});

test("a job whose preparation used up the time goes back, and is sent once there is time again", async () => {
	const provider = scriptedProvider();
	provider.driver.limits.submit = { count: 1, perMs: hour };
	// Asked first by the worker, and again right before the request leaves.
	const answers = [true, false];
	await using test = await testStudio(provider, { maySubmit: () => answers.shift() ?? false });
	const id = await first(test.send({ prompt: "Late" }));
	await test.studio.settled();
	expect(answers).toEqual([]);
	expect(provider.submissions).toEqual([]);
	expect((await test.job(id)).state).toBe("waiting");
	answers.push(true, true);
	test.studio.wake();
	await test.studio.settled();
	// It did not use up the provider's limit either.
	expect(provider.submissions).toHaveLength(1);
	expect((await test.job(id)).state).toBe("running");
});
