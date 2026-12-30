import { expect, test } from "bun:test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { first } from "../../../../tests/fixtures/jobs";
import { scriptedProvider, testStudio } from "../../../../tests/fixtures/studio";

test("a prompt file that could not be deleted is deleted at the next start", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await first(test.send({ prompt: "Leftover" }));
	await test.studio.settled();
	const path = join(test.directory, "requests", `${id}.json`);
	const text = await readFile(path);
	await test.studio.preferences.set("savePrompts", false);
	await test.studio.preferences.set("savePrompts", true);
	await writeFile(path, text);
	expect((await test.job(id)).input).toBeUndefined();
	await using restarted = await test.crash();
	expect(await readdir(join(restarted.directory, "requests"))).toEqual([]);
});
