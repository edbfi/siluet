import { expect, test } from "bun:test";
import {
	copyFile,
	cp,
	mkdir,
	readdir,
	readFile,
	rm,
	rmdir,
	symlink,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import {
	databaseBytes,
	finished,
	first,
	hour,
	image,
	needsMask,
	serve,
	task,
} from "../../../../tests/fixtures/jobs";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { asRelease010 } from "../../../../tests/fixtures/release-010";
import { temporaryStorage } from "../../../../tests/fixtures/storage";
import {
	attachmentId,
	scriptedProvider,
	type TestStudio,
	testStudio,
} from "../../../../tests/fixtures/studio";
import type { TaskState } from "../../core/driver";
import { openStorage } from "../storage/storage";
import { createRequests } from "./requests";

const saving = { savePrompts: true };
const filesOf = async ({ directory }: TestStudio) =>
	(await readdir(join(directory, "requests"))).sort();
const pathOf = ({ directory }: TestStudio, id: string) =>
	join(directory, "requests", `${id}.sealed`);
const linesOf = async ({ studio }: TestStudio) =>
	(await studio.jobs.list()).items.map(({ promptLine }) => promptLine);

test("a prompt file that could not be deleted is deleted at the next start", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, saving);
	const id = await first(test.send({ prompt: "Leftover" }));
	await test.studio.settled();
	const sealed = await readFile(pathOf(test, id));
	await test.studio.preferences.set("savePrompts", false);
	await test.studio.preferences.set("savePrompts", true);
	await writeFile(pathOf(test, id), sealed);
	expect((await test.job(id)).input).toBeUndefined();
	expect(await linesOf(test)).toEqual([undefined]);
	await using restarted = await test.crash();
	expect(await filesOf(restarted)).toEqual([]);
});

test("a deletion that leaves a file behind fails, and can be repeated", async () => {
	await using test = await testStudio(scriptedProvider(), saving);
	await test.send({ prompt: "Stubborn" });
	// A folder is not deleted as a file is.
	const stuck = join(test.directory, "requests", "stuck.sealed");
	await mkdir(stuck);
	await expect(test.studio.preferences.set("savePrompts", false)).rejects.toThrow("not be deleted");
	expect(await filesOf(test)).toEqual(["stuck.sealed"]);
	// Privacy goes on offering to delete it.
	expect(await test.studio.savedPrompts()).toBe(1);
	expect(await linesOf(test)).toEqual([undefined]);
	await rmdir(stuck);
	await test.studio.preferences.set("savePrompts", false);
	expect(await filesOf(test)).toEqual([]);
});

test("a job that is cancelled while its prompt is deleted leaves nothing in memory", async () => {
	await using opened = await temporaryStorage();
	const { storage } = opened;
	let afterRead = async () => {};
	const requests = await createRequests({
		...storage,
		use: async (work) => {
			const result = await storage.use(work);
			await afterRead();
			return result;
		},
	});
	await requests.savePrompts(true);
	await requests.publish(new Map([["one", { prompt: "Velvet orchard" }]]), (kept) =>
		storage.use((db) =>
			db.run(sql`INSERT INTO job (id, send, position, batch_jobs, provider, operation, model, title,
				output, options, estimate, catalog_built_at, key_revision, request_kept, state, created_at)
				VALUES ('one', 's', 1, 1, 'p', 'o', 'm', 't', 'image', '[]', '{}', '', 1, ${Number(kept)},
					'waiting', 0)`),
		),
	);
	// Once the open jobs are known, and before their prompts are read.
	afterRead = async () => {
		afterRead = async () => {};
		await storage.use((db) => db.run(sql`UPDATE job SET state='not-sent', ended_at=1`));
		requests.forget("one");
	};
	await requests.savePrompts(false);
	expect(await requests.read({ id: "one", requestKept: 0 })).toBeNull();
});

test("lists name a job by its saved prompt, and nothing else tells it", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const unsaved = await task(test, provider, finished([test.host("a", serve(image))]));
	await test.studio.preferences.set("savePrompts", true);
	const saved = await first(test.send({ prompt: "\n Amber lighthouse \nat dusk" }));
	await test.studio.settled();
	expect(await linesOf(test)).toEqual(["Amber lighthouse", undefined]);
	expect((await test.job(saved)).promptLine).toBe("Amber lighthouse");
	expect(JSON.stringify(await test.studio.jobs.list())).not.toContain("at dusk");
	const activity = JSON.stringify(await test.studio.jobs.activity());
	expect(activity).toContain(saved);
	expect(activity).not.toMatch(/lighthouse/i);

	provider.tasks.set("task-2", finished([test.host("b", serve(image))]));
	await test.after(2000);
	const { items } = await test.studio.gallery.list();
	expect(items.map(({ job, promptLine }) => [job, promptLine])).toEqual([
		[saved, "Amber lighthouse"],
		[unsaved, undefined],
	]);
	expect(JSON.stringify(await test.studio.diagnostics.list({}))).not.toMatch(/lighthouse/i);
	expect((await databaseBytes(test)).toString("latin1")).not.toMatch(/lighthouse/i);

	// Open pages learn that they show something that is gone, although no job is under way.
	const before = (await test.studio.jobs.activity()).deletion;
	await test.studio.jobs.act(unsaved, "remove");
	const { deletion } = await test.studio.jobs.activity();
	expect(deletion).toBe(before);
	expect((await test.studio.gallery.list()).deletion).toBe(deletion);
	await test.studio.preferences.set("savePrompts", false);
	expect((await test.studio.jobs.activity()).deletion).not.toBe(deletion);
	expect(await linesOf(test)).toEqual([undefined]);
	expect(JSON.stringify(await test.studio.gallery.list())).not.toContain("lighthouse");
});

test("a damaged or moved prompt file is like one that was never saved, and is not sent", async () => {
	const provider = scriptedProvider();
	provider.driver.limits.submit = { count: 1, perMs: 1000 };
	await using test = await testStudio(provider, saving);
	const running = await first(test.send({ prompt: "Copper whale" }));
	await test.studio.settled();
	const [moved = "", damaged = ""] = await Promise.all(
		["Velvet orchard", "Silver harbor"].map((prompt) => first(test.send({ prompt }))),
	);
	await copyFile(pathOf(test, running), pathOf(test, moved));
	await writeFile(pathOf(test, damaged), "damaged");
	await writeFile(pathOf(test, running), "");
	expect(await linesOf(test)).toEqual([undefined, undefined, undefined]);
	for (const id of [running, moved, damaged]) expect((await test.job(id)).input).toBeUndefined();

	provider.tasks.set("task-1", { state: "failed", message: "Not allowed: copper whale" });
	await test.after(5000);
	for (const id of [moved, damaged])
		expect(await test.job(id)).toMatchObject({
			state: "not-sent",
			message: "This was not sent, because its saved prompt cannot be read.",
		});
	expect(provider.submissions).toHaveLength(1);
	expect((await test.job(running)).message).toContain("may repeat your prompt");

	// Removing a job deletes its file too, so pages that still show its prompt are told.
	const { deletion } = await test.studio.jobs.activity();
	await test.studio.jobs.act(moved, "remove");
	expect((await test.studio.jobs.activity()).deletion).not.toBe(deletion);
	expect(await filesOf(test)).not.toContain(`${moved}.sealed`);
});

test("a lost, damaged or outdated message leaves the stored text, and never costs a prompt", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, saving);
	const refuse = () => ({ outcome: "refused" as const, message: "Blocked: Siobhan" });
	provider.answers.push(refuse, refuse, refuse, refuse);
	const ids: string[] = [];
	for (let count = 0; count < 4; count++) {
		ids.push(await first(test.send({ prompt: `Portrait of Siobhan ${count}` })));
		await test.after(1000);
	}
	const [whole = "", lost = "", damaged = "", moved = ""] = ids;
	const messageOf = (id: string) => join(test.directory, "requests", `${id}.message`);
	await rm(messageOf(lost));
	await writeFile(messageOf(damaged), "damaged");
	await copyFile(messageOf(whole), messageOf(moved));
	const read = async (studio: TestStudio) =>
		Promise.all(ids.map(async (id) => (await studio.job(id)).message));
	const stored = expect.stringContaining("may repeat your prompt");
	expect(await read(test)).toEqual(["Blocked: Siobhan", stored, stored, stored]);

	// A stop can leave half a message, or one whose text was never stored.
	await writeFile(`${messageOf(lost)}.partial`, "half");
	{
		await using restarted = await test.crash();
		expect(await read(restarted)).toEqual(["Blocked: Siobhan", stored, stored, stored]);
		const files = ids.map((id) => `${id}.sealed`);
		expect(await filesOf(restarted)).toEqual([...files, `${whole}.message`].sort());
		expect((await linesOf(restarted)).toReversed()).toEqual(
			ids.map((_, count) => `Portrait of Siobhan ${count}`),
		);
	}
	// Without its prompt it goes as well.
	await rm(pathOf(test, whole));
	{
		await using restarted = await test.crash();
		expect(await filesOf(restarted)).not.toContain(`${whole}.message`);
	}

	const id = await first(test.send({ prompt: "Portrait of Aoife" }));
	await test.studio.settled();
	const task = (await test.job(id)).task ?? "";
	provider.tasks.set(task, { state: "running", message: "Drawing Aoife" });
	await test.after(2000);
	expect((await test.job(id)).message).toBe("Drawing Aoife");
	provider.tasks.set(task, new Error("No answer."));
	await test.after(hour);
	expect((await test.job(id)).message).toContain("has not answered");
	provider.tasks.set(task, { state: "running" });
	await test.after(hour);
	expect((await test.job(id)).message).toBeUndefined();
});

test("an answer that comes too late for its job shows nothing", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, saving);
	const parent = await first(test.send({ prompt: "Portrait of Siobhan" }));
	await test.studio.settled();
	provider.tasks.set("task-1", needsMask("task-1"));
	await test.after(2000);
	const asked = Promise.withResolvers<void>();
	const late = Promise.withResolvers<TaskState>();
	const { status } = provider.driver;
	provider.driver.status = () => {
		provider.driver.status = status;
		asked.resolve();
		return late.promise;
	};
	await test.studio.jobs.act(parent, "check");
	await asked.promise;
	const mask = attachmentId();
	await test.attach(mask, image);
	await test.send({ task_id: "task-1", mask_url: mask }, { operation: "mask", continues: parent });
	while ((await test.job(parent)).state !== "continued") await Bun.sleep(5);
	test.clock.now += 1000;
	late.resolve({ ...finished([test.host("a", serve(image))]), message: "Ready Siobhan" });
	await test.studio.settled();
	const { state, message } = await test.job(parent);
	expect([state, message]).toEqual(["continued", undefined]);
});

test("a message that cannot be written is left out, and its job goes on", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, saving);
	const id = await first(test.send({ prompt: "Portrait of Siobhan" }));
	await test.studio.settled();
	await mkdir(join(test.directory, "requests", `${id}.message.partial`));
	provider.tasks.set("task-1", { state: "failed", message: "Blocked: Siobhan" });
	await test.after(2000);
	expect(await test.job(id)).toMatchObject({
		state: "failed",
		message: expect.stringContaining("may repeat your prompt"),
		promptLine: "Portrait of Siobhan",
	});
});

test("a paused job whose prompt file is damaged is given up at the next start", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, saving);
	provider.driver.limits.submit = { count: 1, perMs: hour };
	await test.send({ prompt: "First" });
	await test.studio.settled();
	const id = await first(test.send({ prompt: "Velvet orchard" }));
	await test.studio.providerKeys.connect(provider.driver, "key-two");
	await test.after(hour);
	expect(await test.job(id)).toMatchObject({ state: "waiting", paused: true });
	await writeFile(pathOf(test, id), "damaged");
	await using restarted = await test.crash();
	expect(await restarted.job(id)).toMatchObject({ state: "not-sent", actions: ["remove"] });
});

test("a job whose prompt cannot be read for a while waits, and is sent once it can be", async () => {
	const provider = scriptedProvider();
	provider.driver.limits.submit = { count: 1, perMs: 1000 };
	await using test = await testStudio(provider, saving);
	await test.send({ prompt: "First" });
	await test.studio.settled();
	const id = await first(test.send({ prompt: "Velvet orchard" }));
	// A link to itself is there and cannot be opened, whoever asks.
	const path = pathOf(test, id);
	const sealed = await readFile(path);
	await rm(path);
	await symlink(path, path);
	const next = scriptedProvider();
	await using restarted = await test.crash(next);
	await restarted.after(5000);
	expect(await restarted.job(id)).toMatchObject({ state: "waiting" });
	expect(await linesOf(restarted)).toEqual([undefined, "First"]);
	expect(next.submissions).toEqual([]);

	await rm(pathOf(restarted, id));
	await writeFile(pathOf(restarted, id), sealed);
	await restarted.after(60_000);
	expect(next.submissions.map(({ input }) => input.prompt)).toEqual(["Velvet orchard"]);
});

/** The studio as 0.1.0 would have left it, opened by this version. */
async function upgraded(test: TestStudio, provider = scriptedProvider(), choice?: boolean) {
	const directory = await createOwnerDirectory("siluet-upgraded-");
	await cp(test.directory, directory, { recursive: true });
	const storage = await openStorage(directory);
	await storage.use((db) => db.run(sql`DELETE FROM setting WHERE name='savePrompts'`));
	if (choice !== undefined)
		await storage.use((db) =>
			db.run(sql`INSERT INTO setting VALUES ('savePrompts', ${String(choice)})`),
		);
	await storage.close();
	await asRelease010(directory);
	return testStudio(provider, { directory, at: test.clock.now });
}

test("a 0.1.0 studio keeps its saved prompts and saves no others until the owner says so", async () => {
	const provider = scriptedProvider();
	provider.driver.limits.submit = { count: 1, perMs: 1000 };
	await using before = await testStudio(provider, saving);
	const sent = await first(before.send({ prompt: "Amber lighthouse" }));
	await before.studio.settled();
	const waiting = await first(before.send({ prompt: "Velvet orchard" }));

	const next = scriptedProvider();
	await using test = await upgraded(before, next);
	expect((await test.studio.preferences.read()).savePrompts).toBe(false);
	expect(await test.studio.savedPrompts()).toBe(2);
	expect(await linesOf(test)).toEqual(["Velvet orchard", "Amber lighthouse"]);
	expect((await test.job(sent)).input).toEqual({ prompt: "Amber lighthouse" });
	expect(await filesOf(test)).toEqual([`${sent}.sealed`, `${waiting}.sealed`].sort());
	// What had not left yet is still sent, once.
	await test.after(hour);
	expect(next.submissions.map(({ input }) => input.prompt)).toEqual(["Velvet orchard"]);

	const fresh = await first(test.send({ prompt: "Copper whale" }));
	expect((await test.job(fresh)).promptLine).toBeUndefined();
	expect(await test.studio.savedPrompts()).toBe(2);

	// Saving is off already. Turning it off again deletes what is left.
	await test.studio.preferences.set("savePrompts", false);
	expect(await test.studio.savedPrompts()).toBe(0);
	expect(await filesOf(test)).toEqual([]);
	expect(await linesOf(test)).toEqual([undefined, undefined, undefined]);
});

test("a choice that was made in 0.1.0 stays as it is", async () => {
	const provider = scriptedProvider();
	await using before = await testStudio(provider, saving);
	for (const choice of [true, false]) {
		await using test = await upgraded(before, scriptedProvider(), choice);
		expect((await test.studio.preferences.read()).savePrompts).toBe(choice);
	}
});
