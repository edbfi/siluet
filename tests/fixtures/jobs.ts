import { expect } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import type { Charge, TaskState } from "../../src/lib/core/driver";
import { type ScriptedProvider, type TestStudio, testStart } from "./studio";

export const hour = 3_600_000;
export const image = await sharp({
	create: { width: 40, height: 30, channels: 3, background: "teal" },
})
	.png()
	.toBuffer();
export const finished = (
	urls: string[],
	more: { charge?: Charge; notice?: string } = {},
): TaskState => ({
	state: "finished",
	files: urls.map((url) => ({ url, expiresAt: new Date(testStart + 24 * hour) })),
	charge: { state: "settled", amount: 4, currency: "credits" },
	...more,
});
export const serve = (bytes: Uint8Array | string) => () => new Response(bytes as BodyInit);
export const gallery = async ({ directory }: TestStudio) =>
	(await readdir(join(directory, "gallery"))).sort();
export const first = async (work: Promise<{ jobs: string[] }>) => (await work).jobs[0] ?? "";
/** Everything in the database's files, as it is on the disk. */
export async function databaseBytes({ directory }: TestStudio) {
	const names = (await readdir(directory)).filter((name) => name.startsWith("studio.db"));
	expect(names.length).toBeGreaterThan(0);
	return Buffer.concat(await Promise.all(names.map((name) => readFile(join(directory, name)))));
}

/** Send a job and let its task reach this state. */
export const task = async (test: TestStudio, provider: ScriptedProvider, state: TaskState) => {
	const id = await first(test.send({ prompt: "Result" }));
	await test.studio.settled();
	provider.tasks.set((await test.job(id)).task ?? "", state);
	await test.after(2000);
	return id;
};

export const needsMask = (id: string): TaskState => ({
	state: "needs-input",
	label: "Needs a mask",
	operation: "mask",
	input: { task_id: id },
	charge: { state: "pending" },
});
