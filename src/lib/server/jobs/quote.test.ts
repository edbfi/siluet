import { expect, test } from "bun:test";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { finished, first, hour, image, needsMask } from "../../../../tests/fixtures/jobs";
import { databaseText } from "../../../../tests/fixtures/storage";
import { attachmentId, scriptedProvider, testStudio } from "../../../../tests/fixtures/studio";
import { ProviderError } from "../../core/driver";
import type { JsonObject } from "../../core/json";
import { withheld } from "./quote";

test("prompts stay out of the database, whether they are saved or not", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	const prompts = [
		"amber lighthouse at dusk",
		"velvet orchard in the rain",
		"copper whale over a town",
	];
	provider.answers.push(
		() => ({ outcome: "refused", message: `Not allowed: "${prompts[0]}"`, code: "policy" }),
		() => ({ outcome: "refused", message: `Rejected near "VELVET orchard, in the rain"` }),
	);
	const requests = () => readdir(join(test.directory, "requests"));
	const saved = await first(test.send({ prompt: prompts[0] ?? "", size: "16:9" }));
	await test.studio.settled();
	expect(await test.job(saved)).toMatchObject({
		input: { prompt: prompts[0] },
		options: [{ label: "Size", value: "16:9" }],
		message: 'Not allowed: "[withheld]"',
	});

	// Turned off while a job still waits: it goes on from memory, and every file is deleted.
	provider.driver.limits.submit = { count: 1, perMs: 1000 };
	const waiting = await first(test.send({ prompt: prompts[1] ?? "" }));
	expect(await requests()).toHaveLength(2);
	await test.studio.preferences.set("savePrompts", false);
	expect(await requests()).toEqual([]);
	expect((await test.job(saved)).input).toBeUndefined();
	await test.after(1000);
	expect(provider.submissions.at(-1)?.input.prompt).toBe(prompts[1] as string);
	expect((await test.job(waiting)).message).toContain("may repeat your prompt");

	const unsaved = await first(test.send({ prompt: prompts[2] ?? "" }));
	expect((await test.job(unsaved)).input).toBeUndefined();
	const next = scriptedProvider();
	{
		// Only memory held it, so after a restart nothing can be sent.
		await using restarted = await test.crash(next);
		await restarted.after(hour);
		expect((await restarted.job(unsaved)).state).toBe("not-sent");
		expect(next.submissions).toEqual([]);
	}
	await test.after(1000);
	expect(await requests()).toEqual([]);
	const stored = await databaseText(test.storage);
	expect(stored.includes("16:9")).toBe(true);
	for (const word of prompts.flatMap((prompt) => prompt.split(" ")).filter((w) => w.length > 5))
		expect([word, stored.includes(word)]).toEqual([word, false]);
});

test("an error code that repeats the prompt is not stored", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	provider.answers.push(
		() => ({ outcome: "refused", message: "Not allowed: red fox", code: "red_fox" }),
		() => ({ outcome: "refused", message: "Not allowed: blue owl", code: "policy" }),
	);
	const ids: string[] = [];
	for (const prompt of ["Red fox", "Blue owl"]) {
		ids.push(await first(test.send({ prompt })));
		await test.studio.settled();
	}
	const messages = await Promise.all(ids.map(async (id) => (await test.job(id)).message));
	expect(messages[0]).not.toMatch(/fox/i);
	expect(messages[1]).toContain("(policy)");
	expect(JSON.stringify(await test.studio.diagnostics.list({}))).not.toMatch(/fox|owl/i);
});

test("a reply is held to the setting that applies when it arrives", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	const leaving = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<void>();
	provider.answers.push(async () => {
		leaving.resolve();
		await answered.promise;
		return { outcome: "refused", message: "Blocked name: Siobhan." };
	});
	const id = await first(test.send({ prompt: "Portrait of Siobhan in a garden" }));
	await leaving.promise;
	await test.studio.preferences.set("savePrompts", false);
	answered.resolve();
	await test.studio.settled();
	expect((await test.job(id)).message).toContain("may repeat your prompt");
	expect(await readdir(join(test.directory, "requests"))).toEqual([]);
	expect((await databaseText(test.storage)).includes("Siobhan")).toBe(false);
});

test("a reply that arrives while saving prompts is being turned off is held to the new setting", async () => {
	const provider = scriptedProvider();
	provider.driver.limits.submit = { count: 1, perMs: 1000 };
	await using test = await testStudio(provider, { savePrompts: true });
	const leaving = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<void>();
	provider.answers.push(async () => {
		leaving.resolve();
		await answered.promise;
		return { outcome: "refused", message: "Blocked name: Siobhan." };
	});
	const id = await first(test.send({ prompt: "Portrait of Siobhan in a garden" }));
	await leaving.promise;
	const waiting = await first(test.send({ prompt: "Next" }));
	// The setting reads this prompt before it changes, and a pipe makes it wait for that.
	const path = join(test.directory, "requests", `${waiting}.sealed`);
	const sealed = await readFile(path);
	await rm(path);
	expect(Bun.spawnSync(["mkfifo", path]).success).toBe(true);
	const changed = test.studio.preferences.set("savePrompts", false);
	await Bun.sleep(20);
	answered.resolve();
	await Bun.sleep(50);
	await writeFile(path, sealed);
	await changed;
	await test.studio.settled();
	expect((await test.job(id)).message).toContain("may repeat your prompt");
	expect(await readdir(join(test.directory, "requests"))).toEqual([]);
	expect((await databaseText(test.storage)).includes("Siobhan")).toBe(false);
});

test("words from the prompt of an earlier job are held back from the jobs that build on it", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const name = "t".repeat(400);
	provider.answers.push(() => ({ outcome: "accepted", task: name }));
	const parent = await first(test.send({ prompt: "Portrait of Siobhan in heavy rain" }));
	await test.studio.settled();
	provider.tasks.set(name, needsMask(name));
	await test.after(2000);
	const refuse = () => ({ outcome: "refused" as const, message: "Blocked: Siobhan in heavy rain" });
	provider.answers.push(refuse, refuse);
	const mask = attachmentId();
	await test.attach(mask, image);
	const jobs = [
		// One names the task by hand, the other continues it.
		await first(test.send({ task_id: name })),
		await first(
			test.send({ task_id: name, mask_url: mask }, { operation: "mask", continues: parent }),
		),
	];
	await test.studio.settled();
	for (const id of jobs) expect((await test.job(id)).message).toContain("may repeat your prompt");
	expect((await databaseText(test.storage)).includes("Siobhan")).toBe(false);
});

/** Each place where a provider's words about a job are stored, for a prompt that names Siobhan. */
const told: {
	name: string;
	tell: (provider: ReturnType<typeof scriptedProvider>) => void;
	shown: string;
	stored?: string;
	uploads?: true;
}[] = [
	{
		name: "a refusal",
		tell: ({ answers }) =>
			answers.push(() => ({ outcome: "refused", message: "Blocked name: Siobhan." })),
		shown: "Blocked name: Siobhan.",
		stored: `Acme refused the request. ${withheld}`,
	},
	{
		name: "a failure",
		tell: ({ tasks }) => tasks.set("task-1", { state: "failed", message: "Blocked: Siobhan" }),
		shown: "Blocked: Siobhan",
		stored: `Acme reported a failure. ${withheld}`,
	},
	{
		name: "a task under way",
		tell: ({ tasks }) => tasks.set("task-1", { state: "running", message: "Drawing Siobhan" }),
		shown: "Drawing Siobhan",
	},
	{
		name: "a task that needs input",
		tell: ({ tasks }) => tasks.set("task-1", { ...needsMask("task-1"), message: "Mask Siobhan" }),
		shown: "Mask Siobhan",
		stored: "Needs a mask",
	},
	{
		name: "a result",
		tell: ({ tasks }) =>
			tasks.set("task-1", { ...finished([], { notice: "One failed." }), message: "No Siobhan" }),
		shown: "Acme returned no file. One failed. No Siobhan",
		stored: "Acme returned no file. One failed.",
	},
	{
		name: "a file that was not taken",
		tell: (provider) => {
			provider.onUpload = async () => {
				throw new ProviderError("refused", "Not Siobhan");
			};
		},
		shown: "Acme did not take a file: Not Siobhan",
		stored: "Acme did not take a file.",
		uploads: true,
	},
];
test.each(told)(
	"while prompts are saved, pages show the blocked word of $name and the database never holds it",
	async ({ tell, shown, stored, uploads }) => {
		const provider = scriptedProvider();
		await using test = await testStudio(provider, { savePrompts: true });
		tell(provider);
		const input: JsonObject = { prompt: "Portrait of Siobhan" };
		if (uploads) {
			const mask = attachmentId();
			await test.attach(mask, image);
			input.mask_url = mask;
		}
		const id = await first(test.send(input));
		await test.studio.settled();
		await test.after(2000);
		expect((await test.job(id)).message).toBe(shown);
		expect((await test.studio.jobs.list()).items[0]?.message).toBe(shown);
		expect(JSON.stringify(await test.studio.jobs.activity())).not.toContain("Siobhan");
		expect(JSON.stringify(await test.studio.diagnostics.list({}))).not.toContain("Siobhan");
		{
			await using restarted = await test.crash();
			expect((await restarted.job(id)).message).toBe(shown);
		}

		await test.studio.preferences.set("savePrompts", false);
		expect((await test.job(id)).message).toBe(stored);
		expect(await readdir(join(test.directory, "requests"))).toEqual([]);
		expect((await databaseText(test.storage)).includes("Siobhan")).toBe(false);
	},
);

test("a message goes with the first prompt it may quote, also that of an earlier job", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider, { savePrompts: true });
	const parent = await first(test.send({ prompt: "Portrait of Siobhan" }));
	await test.studio.settled();
	provider.tasks.set("task-1", needsMask("task-1"));
	await test.after(2000);
	provider.answers.push(
		() => ({ outcome: "refused", message: "Blocked: Siobhan" }),
		() => ({ outcome: "accepted", task: "task-2" }),
		() => ({ outcome: "refused", message: "Blocked: Aoife" }),
	);
	const byHand = await first(test.send({ task_id: "task-1" }));
	await test.studio.settled();
	const mask = attachmentId();
	await test.attach(mask, image);
	const child = await first(
		test.send({ task_id: "task-1", mask_url: mask }, { operation: "mask", continues: parent }),
	);
	await test.studio.settled();
	provider.tasks.set("task-2", { state: "failed", message: "Still no Siobhan" });
	await test.after(2000);
	const other = await first(test.send({ prompt: "Portrait of Aoife" }));
	await test.studio.settled();
	const messages = () =>
		Promise.all([byHand, child, other].map(async (id) => (await test.job(id)).message));
	expect(await messages()).toEqual(["Blocked: Siobhan", "Still no Siobhan", "Blocked: Aoife"]);

	const { deletion } = await test.studio.jobs.activity();
	await test.studio.jobs.act(parent, "remove");
	expect((await test.studio.jobs.activity()).deletion).not.toBe(deletion);
	expect(await messages()).toEqual([
		`Acme refused the request. ${withheld}`,
		`Acme reported a failure. ${withheld}`,
		"Blocked: Aoife",
	]);
	const left = await readdir(join(test.directory, "requests"));
	expect(left.filter((name) => name.endsWith(".message"))).toEqual([`${other}.message`]);
	// Their own prompts stay.
	expect((await test.job(byHand)).input).toEqual({ task_id: "task-1" });
	expect(await databaseText(test.storage)).not.toMatch(/Siobhan|Aoife/);
});

test("what Siluet says about the files stays when the prompt is gone", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await first(test.send({ prompt: "Four images" }));
	await test.studio.settled();
	await using restarted = await test.crash();
	const notice = "Images that failed: 1.";
	let isDown = true;
	const file = test.host(
		"a",
		() => new Response(isDown ? "" : image, { status: isDown ? 500 : 200 }),
	);
	provider.tasks.set("task-1", finished([file], { notice }));
	await restarted.after(2000);
	expect(await restarted.job(id)).toMatchObject({
		state: "not-saved",
		message: `A file could not be downloaded. ${notice}`,
	});
	isDown = false;
	await restarted.after(5 * 60_000);
	expect(await restarted.job(id)).toMatchObject({ state: "done", message: notice });
});

test("a message is withheld when the prompt is gone and cannot be compared", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await first(test.send({ prompt: "Gone after a restart" }));
	await test.studio.settled();
	await using restarted = await test.crash();
	provider.tasks.set("task-1", { state: "failed", message: "Something about it" });
	await restarted.after(2000);
	const { message } = await restarted.job(id);
	expect(message).toContain("may repeat your prompt");
	expect(message).not.toContain("Something");
});
