import { expect, test } from "bun:test";
import { cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	finished,
	first,
	gallery,
	hour,
	image,
	serve,
	task,
} from "../../../../tests/fixtures/jobs";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { asRelease010 } from "../../../../tests/fixtures/release-010";
import {
	type ScriptedProvider,
	scriptedProvider,
	type TestStudio,
	testStudio,
} from "../../../../tests/fixtures/studio";
import { ProviderError } from "../../core/driver";
import { openStorage } from "../storage/storage";
import { recoverOwner } from "./recover";

const down = () => new Response("", { status: 500 });

/** The studio after recovery without its key file, which was stopped half way and run again. */
async function recovered(
	test: TestStudio,
	provider: ScriptedProvider,
	prepare?: (directory: string) => Promise<void>,
) {
	const directory = await createOwnerDirectory("siluet-recovered-");
	await cp(test.directory, directory, { recursive: true });
	const owned = await openStorage(directory);
	await owned.use((db) =>
		db.run(
			"INSERT INTO owner (singleton, username, password_hash, created_at) VALUES (1, 'ada', 'x', 0)",
		),
	);
	await owned.close();
	await prepare?.(directory);
	await rm(join(directory, "studio.key"));
	const stopped = await openStorage(directory, "recovery");
	const replaceKey = () => Promise.reject(new Error("Stopped."));
	await expect(recoverOwner({ ...stopped, replaceKey }, "hash")).rejects.toThrow("Stopped.");
	await stopped.close();
	const storage = await openStorage(directory, "recovery");
	await recoverOwner(storage, "hash");
	await storage.close();
	return testStudio(provider, { directory, at: test.clock.now });
}
const link = (url: string) => ({ url });
const connect = (test: TestStudio, provider: ScriptedProvider) =>
	test.studio.providerKeys.connect(provider.driver, "key-two");

test("results left unsaved when the key was lost are saved once the provider is connected again", async () => {
	const provider = scriptedProvider();
	await using before = await testStudio(provider);
	const saved = before.host("saved", serve(image));
	const id = await task(before, provider, finished([saved, before.host("b", down)]));
	expect(await before.job(id)).toMatchObject({ state: "not-saved", files: [{}] });
	const done = await task(before, provider, finished([saved]));

	await using test = await recovered(before, provider);
	await test.after(hour);
	const job = await test.job(id);
	expect(job).toMatchObject({
		state: "not-saved",
		paused: true,
		files: [{}],
		links: [],
		actions: ["save", "remove"],
	});
	expect(job.message).toBe(
		"Siluet cannot open the links to the files that are not saved, because its key file was replaced. Add your Acme key in Settings, then choose Save now to get new links.",
	);
	expect(await test.job(done)).toMatchObject({ state: "done", files: [{}] });
	const checks = provider.checks.length;
	await test.after(hour);
	expect(provider.checks).toHaveLength(checks);

	await connect(test, provider);
	provider.tasks.set(job.task ?? "", finished([saved, test.host("b", serve(image))]));
	await test.studio.jobs.act(id, "save");
	await test.studio.settled();
	const after = await test.job(id);
	expect(after).toMatchObject({ state: "done", files: [{}, {}], links: [{}, {}] });
	expect(after.message).toBeUndefined();
	expect(await gallery(test)).toHaveLength(3);
	expect(provider.submissions).toHaveLength(2);
});

test("new links are asked for until the provider answers, and given up when it has none", async () => {
	const provider = scriptedProvider();
	await using before = await testStudio(provider);
	const id = await task(before, provider, finished([before.host("a", down)]));
	await using test = await recovered(before, provider);
	await connect(test, provider);
	const answer = (state: Parameters<typeof provider.tasks.set>[1]) =>
		provider.tasks.set("task-1", state);

	answer(new ProviderError("unavailable", "Private words."));
	await test.after(hour);
	const waiting = await test.job(id);
	expect(waiting).toMatchObject({ state: "not-saved" });
	expect(waiting.message).toContain("Acme has not answered");
	expect(waiting.paused).toBeUndefined();

	answer(new ProviderError("throttled", "Private words.", hour));
	await test.after(5 * 60_000);
	const asked = provider.checks.length;
	await test.after(hour / 2);
	expect(provider.checks).toHaveLength(asked);
	expect((await test.job(id)).paused).toBeUndefined();
	// Asking has to wait, so the reason stays.
	await test.studio.jobs.act(id, "save");
	await test.studio.settled();
	expect((await test.job(id)).message).toBe(waiting.message);
	await test.after(hour);
	expect(provider.checks.length).toBeGreaterThan(asked);

	// Each answer that would stay the same leaves the next step to the owner, who can ask again.
	for (const [state, words] of [
		[new ProviderError("unauthorized", "Private words."), "did not accept your key"],
		[new ProviderError("refused", "Private words."), "gave no new links"],
		[{ state: "missing" }, "gave no new links"],
		// Nobody can tell which of the files these are.
		[finished([]), "gave no new links"],
		[finished(["https://files.example.com/a", "https://files.example.com/b"]), "gave no new links"],
	] as const) {
		answer(state);
		await test.studio.jobs.act(id, "save");
		await test.after(hour);
		const job = await test.job(id);
		expect(job).toMatchObject({ state: "not-saved", paused: true, actions: ["save", "remove"] });
		expect(job.message).toContain(words);
		expect(job.message).not.toContain("Private");
		const checks = provider.checks.length;
		await test.after(hour);
		expect(provider.checks).toHaveLength(checks);
	}
	// Once the provider may have deleted the file, silence is not waited out either.
	answer(new ProviderError("unavailable", "Private words."));
	await test.after(24 * hour);
	await test.studio.jobs.act(id, "save");
	await test.studio.settled();
	const late = await test.job(id);
	expect(late).toMatchObject({ state: "not-saved", paused: true });
	expect(late.message).toEndWith("Acme has not answered. Choose Save now to ask again.");
	expect(late.saveBy).toBeUndefined();

	// The owner corrects the key and asks again while the old key is still being tried.
	const { status } = provider.driver;
	const [trying, told] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
	provider.driver.status = async () => {
		provider.driver.status = status;
		trying.resolve();
		await told.promise;
		return { state: "missing" };
	};
	await test.studio.jobs.act(id, "save");
	await trying.promise;
	test.clock.now += 1000;
	answer(finished([test.host("a", serve(image))]));
	await test.studio.jobs.act(id, "save");
	told.resolve();
	await test.studio.settled();
	expect(await test.job(id)).toMatchObject({ state: "done", files: [{}] });
	expect(provider.submissions).toHaveLength(1);
});

test("files the provider deleted and files whose links are lost are told apart", async () => {
	const provider = scriptedProvider();
	await using before = await testStudio(provider);
	const gone = before.host("gone", () => new Response("", { status: 404 }));
	const id = await task(before, provider, finished([gone, before.host("b", down)]));
	await before.after(25 * hour);
	await using test = await recovered(before, provider);
	await test.after(hour);
	// Connected before the next try, new links also bring back a file that was given up.
	await using connected = await recovered(before, provider);
	await connect(connected, provider);
	const both = finished([test.host("a", serve(image)), test.host("b", serve(image))]);
	provider.tasks.set("task-1", both);
	await connected.after(hour);
	expect(await connected.job(id)).toMatchObject({ state: "done", files: [{}, {}] });

	const { message, paused } = await test.job(id);
	expect(paused).toBe(true);
	expect(message).toStartWith(
		"The provider deleted a file before Siluet could save it. Siluet cannot",
	);

	await connect(test, provider);
	await test.studio.jobs.act(id, "save");
	await test.studio.settled();
	expect(await test.job(id)).toMatchObject({ state: "done", files: [{}, {}] });
});

/** What the job's files hold, in the order the page shows them. */
const contents = async (test: TestStudio, id: string) =>
	Promise.all(
		(await test.job(id)).files.map(({ name }) =>
			readFile(join(test.directory, "gallery", name), "utf8"),
		),
	);

test("new links in another order save every file once, also after a restart half way", async () => {
	const provider = scriptedProvider();
	await using before = await testStudio(provider);
	const a = before.host("a", serve("A"));
	const id = await task(
		before,
		provider,
		finished([a, before.host("b", down), before.host("c", down)]),
	);
	await using test = await recovered(before, provider);
	await connect(test, provider);
	let isUp = false;
	const b = test.host("b", serve("B"));
	const c = test.host("c", () => (isUp ? new Response("C") : down()));
	provider.tasks.set("task-1", finished([c, a, b]));
	// The clock was set back since the job ended.
	test.clock.now -= hour;
	await test.studio.jobs.act(id, "save");
	await test.studio.settled();
	// The second link held the saved file, and the one that took its place does not answer yet.
	expect(await test.job(id)).toMatchObject({ state: "not-saved", links: [a, c, b].map(link) });
	expect(await contents(test, id)).toEqual(["A", "B"]);

	isUp = true;
	await using restarted = await test.crash();
	await restarted.after(hour);
	expect(await restarted.job(id)).toMatchObject({ state: "done", links: [a, c, b].map(link) });
	expect(await contents(restarted, id)).toEqual(["A", "C", "B"]);
	expect(await gallery(restarted)).toHaveLength(3);
	expect(provider.submissions).toHaveLength(1);
});

test("a job says that it cannot tell what is missing once a saved file was deleted or changed", async () => {
	const provider = scriptedProvider();
	await using before = await testStudio(provider);
	const id = await task(
		before,
		provider,
		finished([before.host("a", serve("A")), before.host("b", down)]),
	);
	const [saved] = (await before.job(id)).files;
	const change = (test: TestStudio) =>
		writeFile(join(test.directory, "gallery", saved?.name ?? ""), "Changed");
	const remove = (test: TestStudio) => test.studio.gallery.remove(saved?.id ?? "");
	for (const [touch, left] of [
		[change, ["Changed", "A"]],
		[remove, ["A"]],
	] as const) {
		await using test = await recovered(before, provider);
		await touch(test);
		await connect(test, provider);
		const links = [test.host("b", serve("B")), test.host("a", serve("A"))];
		provider.tasks.set("task-1", finished(links));
		await test.after(hour);
		const job = await test.job(id);
		expect(job).toMatchObject({
			state: "not-saved",
			paused: true,
			links: links.map(link),
			actions: ["save", "remove"],
		});
		expect(job.message).toStartWith("Siluet cannot tell whether every file of this job is saved");
		expect(await contents(test, id)).toEqual([...left]);

		// With the first file back, two files are the same and one is still missing.
		await writeFile(join(test.directory, "gallery", saved?.name ?? ""), "A");
		await test.studio.jobs.act(id, "save");
		await test.studio.settled();
		expect(await test.job(id)).toMatchObject({ state: "not-saved", message: job.message });
	}

	// The owner changes the first file while it is downloaded again to compare it.
	await using during = await recovered(before, provider);
	await connect(during, provider);
	const again = during.host("a", async () => {
		await change(during);
		return new Response("A");
	});
	provider.tasks.set("task-1", finished([during.host("b", serve("B")), again]));
	await during.after(hour);
	await during.after(hour);
	const unsure = await during.job(id);
	expect(unsure).toMatchObject({ state: "not-saved", paused: true });
	expect(unsure.message).toStartWith("Siluet cannot tell");

	// The provider deleted the file that is already saved, and lists the other one in its place.
	await using test = await recovered(before, provider);
	await connect(test, provider);
	const gone = test.host("a", () => new Response("", { status: 404 }));
	provider.tasks.set("task-1", finished([test.host("b", serve("B")), gone]));
	await test.after(hour);
	expect((await test.job(id)).message).toStartWith(
		"A file could not be downloaded. Siluet cannot tell",
	);
	await test.after(25 * hour);
	expect((await test.job(id)).message).toStartWith(
		"The provider deleted a file of this job. Siluet cannot tell",
	);
});

test("a job still running when the key was lost goes on once the provider is connected again", async () => {
	const provider = scriptedProvider();
	await using before = await testStudio(provider);
	const id = await first(before.send({ prompt: "Slow" }));
	await before.studio.settled();
	await using test = await recovered(before, provider);
	await test.after(hour);
	expect(await test.job(id)).toMatchObject({
		state: "running",
		message: "Siluet has no Acme key. Add one in Settings to follow this task.",
	});
	provider.tasks.set("task-1", finished([test.host("a", serve(image))]));
	await connect(test, provider);
	await test.after(30_000);
	expect(await test.job(id)).toMatchObject({ state: "done", files: [{}] });
	expect(provider.submissions).toHaveLength(1);
});

test("saved prompts are gone with the key, and a job that needs one is given up instead of sent", async () => {
	const provider = scriptedProvider();
	provider.driver.limits.submit = { count: 1, perMs: 1000 };
	await using before = await testStudio(provider, { savePrompts: true });
	const running = await first(before.send({ prompt: "Copper whale" }));
	await before.studio.settled();
	const waiting = await first(before.send({ prompt: "Velvet orchard" }));
	provider.tasks.set("task-1", { state: "running", message: "Drawing a whale" });
	await before.studio.jobs.act(running, "check");
	await before.studio.settled();
	expect((await before.job(running)).message).toBe("Drawing a whale");

	const next = scriptedProvider();
	await using test = await recovered(before, next);
	expect(await readdir(join(test.directory, "requests"))).toEqual([]);
	expect(await test.studio.savedPrompts()).toBe(0);
	await connect(test, next);
	next.tasks.set("task-1", { state: "failed", message: "Not allowed: copper whale" });
	await test.after(hour);
	expect(await test.job(waiting)).toMatchObject({
		state: "not-sent",
		message: "Siluet restarted before this was sent, and its prompt is no longer here.",
	});
	expect(next.submissions).toEqual([]);
	expect((await test.job(running)).message).toContain("may repeat your prompt");
	const { items } = await test.studio.jobs.list();
	expect(items.map(({ promptLine }) => promptLine)).toEqual([undefined, undefined]);

	// The owner's choice stands, and new prompts are sealed with the new key.
	const fresh = await first(test.send({ prompt: "Silver harbor" }));
	expect((await test.job(fresh)).promptLine).toBe("Silver harbor");
});

test("prompts that 0.1.0 saved survive a key that was lost before they were sealed", async () => {
	const provider = scriptedProvider();
	await using before = await testStudio(provider, { savePrompts: true });
	const kept = await first(before.send({ prompt: "Copper whale" }));
	const sealed = await first(before.send({ prompt: "Velvet orchard" }));
	await before.studio.settled();
	await using test = await recovered(before, provider, async (directory) => {
		const requests = join(directory, "requests");
		const old = await readFile(join(requests, `${sealed}.sealed`));
		await asRelease010(directory);
		// A conversion with the old key was stopped after this one.
		await writeFile(join(requests, `${sealed}.sealed`), old);
		await rm(join(requests, `${sealed}.json`));
	});
	expect(await readdir(join(test.directory, "requests"))).toEqual([`${kept}.sealed`]);
	expect((await test.job(kept)).input).toEqual({ prompt: "Copper whale" });
	expect((await test.job(sealed)).input).toBeUndefined();
	expect(await test.studio.savedPrompts()).toBe(1);
});
