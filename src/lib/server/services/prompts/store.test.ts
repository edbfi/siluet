import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import {
	chmod,
	copyFile,
	link,
	mkdir,
	readdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { type Installation, openInstallation } from "../../db/installation";
import { mediaCleaning } from "../../db/media-cleaning";
import { readPromptStorageIn } from "../../db/prompt-storage";
import type { PromptConnection } from "../../db/prompt-store";
import { promptPrivacy } from "./privacy";
import type { PromptSnapshot } from "./snapshot";
import { createPromptStore, type PromptStoreOptions, promptLines } from "./store";

let directory: string;
let installation: Installation;
let lines: string[];
const folder = () => join(installation.directory, "prompts");
const listing = async () => (await readdir(folder()).catch(() => [])).sort();
const snapshot = (prompt: string): PromptSnapshot => ({
	studio: "image",
	prompt,
	draft: {
		v: 1,
		provider: "poyo",
		model: "m",
		operation: "text-to-image",
		options: {},
		text: { negative_prompt: `${prompt}-text` },
	},
});
const setting = () => installation.use((db) => readPromptStorageIn(db));
function store(options: PromptStoreOptions = {}) {
	return createPromptStore(installation, { log: (line) => lines.push(line), ...options });
}
/** Every byte under the data directory, as one buffer, to scan for a marker. */
async function bytesUnder(path: string): Promise<Buffer> {
	const parts: Buffer[] = [];
	for (const entry of await readdir(path, { withFileTypes: true })) {
		const child = join(path, entry.name);
		if (entry.isDirectory()) parts.push(await bytesUnder(child));
		else if (entry.isFile()) parts.push(await readFile(child));
	}
	return Buffer.concat(parts);
}

beforeEach(async () => {
	directory = await createOwnerDirectory();
	installation = await openInstallation(directory);
	lines = [];
});
afterEach(async () => {
	await installation.close().catch(() => {});
	await rm(directory, { recursive: true, force: true });
});

describe("saving", () => {
	test("a claim made while storing is on writes its prompt to prompts/<revision>.db", async () => {
		const prompts = store();
		await prompts.save("claim-1", await setting(), snapshot("marker-on"));
		expect(await listing()).toContain("0.db");
		expect(await prompts.status()).toMatchObject({ enabled: true, count: 1, state: "available" });
		await prompts.close();
		expect((await bytesUnder(folder())).includes("marker-on")).toBe(true);
		expect((await bytesUnder(folder())).includes("marker-on-text")).toBe(true);
		const studioFiles = (await readdir(installation.directory)).filter((name) =>
			name.startsWith("studio.db"),
		);
		const studio = Buffer.concat(
			await Promise.all(studioFiles.map((name) => readFile(join(installation.directory, name)))),
		);
		expect(studio.includes("marker-on")).toBe(false);
	});

	test("the store reopens a 52,000-code-point prompt at the byte limit and rejects one byte more", async () => {
		const prompt = "🌊".repeat(52_000);
		const claimed = await setting();
		const prompts = store();
		const base = snapshot("");
		await prompts.save("exact", claimed, { ...base, prompt });
		await prompts.save("over", claimed, { ...base, prompt: `${prompt}a` });
		await prompts.close();
		expect(lines).toEqual([promptLines.notSaved]);

		const reopened = store();
		expect(await reopened.previews(["exact", "over"])).toMatchObject({
			previews: { exact: `${"🌊".repeat(160)}…` },
		});
		expect((await reopened.fullPrompt("exact")).prompt).toBe(prompt);
		expect((await reopened.fullPrompt("over")).prompt).toBeNull();
		const privacy = promptPrivacy(installation, reopened);
		await privacy.set({ enabled: false, expectedRevision: 0, confirm: true });
		expect(await listing()).toEqual([]);
	});

	test("a claim made while storing is off queues nothing and creates no file", async () => {
		const prompts = store();
		const privacy = promptPrivacy(installation, prompts);
		expect(await privacy.set({ enabled: false, expectedRevision: 0, confirm: true })).toMatchObject(
			{ status: 200 },
		);
		await prompts.save("claim-off", await setting(), snapshot("marker-off"));
		expect(await listing()).toEqual([]);
		expect((await bytesUnder(installation.directory)).includes("marker-off")).toBe(false);
	});

	test("a failed write logs one fixed line and never throws", async () => {
		const prompts = store({
			wrap: (connection) => ({
				...connection,
				insert: () => Promise.reject(new Error("database or disk is full")),
			}),
		});
		await expect(prompts.save("c", await setting(), snapshot("full"))).resolves.toBeUndefined();
		expect(lines).toEqual([promptLines.notSaved]);
	});
});

describe("reading for Jobs", () => {
	test("previews only the listed claims, collapsing whitespace before cutting at 160 code points", async () => {
		const prompts = store();
		const claimed = await setting();
		const prefix = `A ${"😀".repeat(154)} B`;
		const exact = `\u00a0A\t\n${"😀".repeat(154)}\u2003B\0C\u3000`;
		const long = `${exact}${" ".repeat(20_000)}tail`;
		await prompts.save("exact", claimed, snapshot(exact));
		await prompts.save("long", claimed, snapshot(long));
		const edge = `${"😀".repeat(159)}\0`;
		await prompts.save("edge", claimed, snapshot(`${edge}\0X`));
		await prompts.save("null", claimed, { ...snapshot("private draft"), prompt: null });
		await prompts.save("other", claimed, snapshot("unlisted"));
		expect(await prompts.previews(["long", "exact", "edge", "null", "absent", "exact"])).toEqual({
			revision: 0,
			state: "available",
			previews: { exact: `${prefix}\0C`, long: `${prefix}\0C…`, edge: `${edge}…`, null: null },
			studios: { exact: "image", long: "image", edge: "image", null: "image" },
		});
		expect(await prompts.fullPrompt("long")).toEqual({
			revision: 0,
			state: "available",
			prompt: long,
		});
		expect(await prompts.fullPrompt("null")).toMatchObject({ prompt: null });
		await prompts.close();
		expect(await prompts.fullPrompt("long")).toMatchObject({ prompt: null });
		expect(await prompts.previews(["long"])).toMatchObject({ previews: {} });
	});

	test("previews preserve code points across an inconclusive prefix and long whitespace", async () => {
		const prompts = store();
		const claimed = await setting();
		const exact = "😀".repeat(160);
		const whitespace = "\u00a0\u2003\u3000".repeat(650);
		const boundary = "x".repeat(159);
		const cases = [
			["ordinary prefix", `${exact}x${whitespace}tail`, `${exact}…`],
			["trailing whitespace", `${exact}${whitespace}`, exact],
			["boundary whitespace", `${boundary}${whitespace}tail`, `${boundary} …`],
			["leading whitespace", `${whitespace}${exact}`, exact],
			["only whitespace", whitespace, ""],
			["NUL within preview", `${boundary}\0${whitespace}tail`, `${boundary}\0…`],
			["NUL beyond preview", `${exact}\0${whitespace}`, `${exact}…`],
		] as const;
		for (const [id, prompt] of cases) await prompts.save(id, claimed, snapshot(prompt));
		const view = await prompts.previews(cases.map(([id]) => id));
		expect(view.previews).toEqual(
			Object.fromEntries(cases.map(([id, , expected]) => [id, expected])),
		);
		await prompts.close();
	});

	test("a read queued behind a failed turn-off sees its committed revision and no prompt", async () => {
		const prompts = store({ unlink: () => Promise.reject(new Error("unlink failed")) });
		await prompts.save("saved", await setting(), snapshot("private"));
		const turnOff = promptPrivacy(installation, prompts).set({
			enabled: false,
			expectedRevision: 0,
			confirm: true,
		});
		const full = prompts.fullPrompt("saved");
		expect(await turnOff).toMatchObject({ status: 503 });
		expect(await full).toEqual({ revision: 1, state: "deleting", prompt: null });
		expect(await prompts.previews(["saved"])).toEqual({
			revision: 1,
			state: "deleting",
			previews: {},
			studios: {},
		});
		await prompts.close();
	});
});

describe("deletion", () => {
	test("Run again reads the revision after an accepted Privacy turn-off", async () => {
		const prompts = store();
		const privacy = promptPrivacy(installation, prompts);
		const release = Promise.withResolvers<void>();
		const previous = prompts.exclusive(() => release.promise);
		const deletion = privacy.set({ enabled: false, expectedRevision: 0, confirm: true });
		const revision = prompts.storage();
		release.resolve();
		await previous;
		expect((await deletion).status).toBe(200);
		expect(await revision).toMatchObject({ enabled: false, revision: 1 });
	});

	test("a write queued before a turn-off, and one saved after the dialog opened, are deleted", async () => {
		const prompts = store();
		const privacy = promptPrivacy(installation, prompts);
		await prompts.save("before-dialog", await setting(), snapshot("marker-a"));
		const opened = await prompts.status();
		expect(opened.count).toBe(1);
		await prompts.save("after-dialog", await setting(), snapshot("marker-b"));
		const claimed = await setting();
		// Queued, not awaited: it runs before the turn-off in the one slot.
		const queued = prompts.save("queued", claimed, snapshot("marker-c"));
		const outcome = await privacy.set({
			enabled: false,
			expectedRevision: opened.revision,
			confirm: true,
		});
		await queued;
		expect(outcome).toMatchObject({ status: 200, prompts: { enabled: false, revision: 1 } });
		expect(await listing()).toEqual([]);
		const bytes = await bytesUnder(installation.directory);
		for (const marker of ["marker-a", "marker-b", "marker-c"])
			expect(bytes.includes(marker)).toBe(false);
	});

	test("a claim that commits before a turn-off but writes after it stores nothing, even after turning on again", async () => {
		const prompts = store();
		const privacy = promptPrivacy(installation, prompts);
		const claimed = await setting();
		await privacy.set({ enabled: false, expectedRevision: 0, confirm: true });
		await prompts.save("late", claimed, snapshot("late-marker"));
		await privacy.set({ enabled: true, expectedRevision: 1, confirm: false });
		await prompts.save("late-again", claimed, snapshot("late-marker"));
		expect((await prompts.status()).count).toBe(0);
		expect((await bytesUnder(installation.directory)).includes("late-marker")).toBe(false);
	});

	test("off then on in one process leaves old prompts unreadable and writes to the new revision", async () => {
		const prompts = store();
		const privacy = promptPrivacy(installation, prompts);
		await prompts.save("old", await setting(), snapshot("old-marker"));
		await privacy.set({ enabled: false, expectedRevision: 0, confirm: true });
		expect(await privacy.set({ enabled: true, expectedRevision: 1, confirm: false })).toMatchObject(
			{
				status: 200,
				prompts: { enabled: true, revision: 2 },
			},
		);
		expect((await prompts.status()).count).toBe(0);
		await prompts.save("new", await setting(), snapshot("new-marker"));
		expect(await listing()).toContain("2.db");
		expect((await listing()).some((name) => name.startsWith("0."))).toBe(false);
		await prompts.close();
		const bytes = await bytesUnder(installation.directory);
		expect(bytes.includes("old-marker")).toBe(false);
		expect(bytes.includes("new-marker")).toBe(true);
	});

	test("an earlier revision's file put back is never opened, and startup or the next turn-on removes it", async () => {
		const first = store();
		await first.save("old", await setting(), snapshot("restored-marker"));
		await first.close();
		const kept = join(directory, "kept-0.db");
		await copyFile(join(folder(), "0.db"), kept);
		const second = store();
		await promptPrivacy(installation, second).set({
			enabled: false,
			expectedRevision: 0,
			confirm: true,
		});
		await promptPrivacy(installation, second).set({
			enabled: true,
			expectedRevision: 1,
			confirm: false,
		});
		// A host crash undid the unlink.
		await copyFile(kept, join(folder(), "0.db"));
		expect((await second.status()).count).toBe(0);
		await second.close();
		const third = store();
		await third.startup();
		expect(await listing()).toEqual([]);
		// The next turn-on removes it too.
		await copyFile(kept, join(folder(), "0.db"));
		const fourth = store();
		const fourthPrivacy = promptPrivacy(installation, fourth);
		await fourthPrivacy.set({ enabled: false, expectedRevision: 2, confirm: true });
		await copyFile(kept, join(folder(), "0.db"));
		await fourthPrivacy.set({ enabled: true, expectedRevision: 3, confirm: false });
		expect(await listing()).toEqual([]);
	});

	test("a failed close leaves storing off and the store deleting; a retry closes and deletes", async () => {
		let failClose = true;
		const prompts = store({
			wrap: (connection: PromptConnection) => ({
				...connection,
				close: () => (failClose ? Promise.reject(new Error("busy")) : connection.close()),
			}),
		});
		const privacy = promptPrivacy(installation, prompts);
		await prompts.save("c", await setting(), snapshot("close-marker"));
		expect(await privacy.set({ enabled: false, expectedRevision: 0, confirm: true })).toMatchObject(
			{
				status: 503,
				reason: "off",
				prompts: { enabled: false, revision: 1 },
			},
		);
		expect(lines).toEqual([promptLines.notClosed]);
		expect(await prompts.status()).toMatchObject({ enabled: false, state: "deleting" });
		// Turning on while the close still fails keeps storing off.
		expect(await privacy.set({ enabled: true, expectedRevision: 1, confirm: false })).toMatchObject(
			{
				status: 503,
				reason: "on",
				prompts: { enabled: false, revision: 1 },
			},
		);
		failClose = false;
		// Delete now: a confirmed turn-off while storing is already off.
		expect(await privacy.set({ enabled: false, expectedRevision: 1, confirm: true })).toMatchObject(
			{
				status: 200,
				prompts: { enabled: false, revision: 1 },
			},
		);
		expect(await listing()).toEqual([]);
		expect(await privacy.set({ enabled: true, expectedRevision: 1, confirm: false })).toMatchObject(
			{
				status: 200,
				prompts: { enabled: true, revision: 2 },
			},
		);
		await prompts.save("d", await setting(), snapshot("after-retry"));
		expect(await listing()).toContain("2.db");
	});

	test("a shutdown whose close fails hands its handle to the next runtime's store, which closes it before confirming deletion", async () => {
		let failClose = true;
		const first = store({
			wrap: (connection: PromptConnection) => ({
				...connection,
				close: () => (failClose ? Promise.reject(new Error("busy")) : connection.close()),
			}),
		});
		await first.save("c", await setting(), snapshot("reload-marker"));
		await first.close();
		expect(lines).toEqual([promptLines.notClosed]);
		// A dev reload: the next runtime's store, created after the failed shutdown.
		const next = store();
		const privacy = promptPrivacy(installation, next);
		expect(await privacy.set({ enabled: false, expectedRevision: 0, confirm: true })).toMatchObject(
			{ status: 503, reason: "off", prompts: { enabled: false, revision: 1 } },
		);
		expect(await next.status()).toMatchObject({ enabled: false, state: "deleting" });
		failClose = false;
		expect(await privacy.set({ enabled: false, expectedRevision: 1, confirm: true })).toMatchObject(
			{ status: 200 },
		);
		expect(await listing()).toEqual([]);
		// Closed once, the handle is no longer handed on.
		await next.close();
		failClose = true;
		const after = store();
		expect(
			await promptPrivacy(installation, after).set({
				enabled: false,
				expectedRevision: 1,
				confirm: true,
			}),
		).toMatchObject({ status: 200 });
	});

	test("an adopted handle stays registered when its store is dropped without closing it, so the next store must close it", async () => {
		let failClose = true;
		const first = store({
			wrap: (connection: PromptConnection) => ({
				...connection,
				close: () => (failClose ? Promise.reject(new Error("busy")) : connection.close()),
			}),
		});
		await first.save("c", await setting(), snapshot("dropped-marker"));
		await first.close();
		// A reload adopts the handle, then its startup fails and the store is never closed.
		store();
		const next = store();
		const privacy = promptPrivacy(installation, next);
		expect(await privacy.set({ enabled: false, expectedRevision: 0, confirm: true })).toMatchObject(
			{ status: 503, reason: "off" },
		);
		failClose = false;
		expect(await privacy.set({ enabled: false, expectedRevision: 1, confirm: true })).toMatchObject(
			{ status: 200 },
		);
		expect(await listing()).toEqual([]);
	});

	test("a close that fails after a refused open keeps its handle: turning off answers 503 until a retry closes it", async () => {
		const first = store();
		await first.save("c", await setting(), snapshot("refused-open-marker"));
		await first.close();
		// An extra table: the file opens, then fails its schema check.
		const client = await connect(join(folder(), "0.db"));
		await client.exec("CREATE TABLE extra (x)");
		await client.close();
		let opens = 0;
		let failClose = true;
		const prompts = store({
			wrap: (connection: PromptConnection) => {
				opens++;
				return {
					...connection,
					close: () => (failClose ? Promise.reject(new Error("busy")) : connection.close()),
				};
			},
		});
		const privacy = promptPrivacy(installation, prompts);
		expect(await prompts.status()).toMatchObject({ state: "unavailable", count: null });
		expect(lines).toEqual([promptLines.notClosed]);
		// No later operation opens a second connection while the first is unclosed.
		expect(await prompts.read("c").catch(() => "refused")).toBe("refused");
		await prompts.save("d", await setting(), snapshot("second-open"));
		expect(opens).toBe(1);
		expect(await privacy.set({ enabled: false, expectedRevision: 0, confirm: true })).toMatchObject(
			{ status: 503, reason: "off", prompts: { enabled: false, revision: 1 } },
		);
		expect(await prompts.status()).toMatchObject({ enabled: false, state: "deleting" });
		failClose = false;
		expect(await privacy.set({ enabled: false, expectedRevision: 1, confirm: true })).toMatchObject(
			{ status: 200 },
		);
		expect(await listing()).toEqual([]);
	});

	test("a hard-linked store file or sidecar is refused like another user's file, never opened", async () => {
		const first = store();
		await first.save("c", await setting(), snapshot("linked-marker"));
		await first.close();
		for (const name of ["0.db", "0.db-wal"]) {
			const alias = join(directory, `alias-${name}`);
			await link(join(folder(), name), alias);
			lines = [];
			const prompts = store();
			// Refused, not damage: the count is unknown and a save fails without opening the file.
			expect(await prompts.status()).toMatchObject({ state: "available", count: null });
			await prompts.save("d", await setting(), snapshot("not-through-alias"));
			expect(lines).toEqual([promptLines.notSaved]);
			expect((await readFile(alias)).includes("not-through-alias")).toBe(false);
			await prompts.close();
			await rm(alias);
		}
	});

	test("a symlink in prompts/ is neither unlinked nor followed, and leaves the store deleting", async () => {
		const prompts = store();
		const privacy = promptPrivacy(installation, prompts);
		await prompts.save("c", await setting(), snapshot("link-marker"));
		const outside = join(directory, "outside.txt");
		await writeFile(outside, "keep me");
		await symlink(outside, join(folder(), "link.db"));
		expect(await privacy.set({ enabled: false, expectedRevision: 0, confirm: true })).toMatchObject(
			{ status: 503, reason: "off" },
		);
		expect(await listing()).toEqual(["link.db"]);
		expect(await readFile(outside, "utf8")).toBe("keep me");
		expect(lines).toEqual([promptLines.notDeleted]);
		expect((await prompts.status()).state).toBe("deleting");
		// A persistent cause keeps storing off.
		expect(await privacy.set({ enabled: true, expectedRevision: 1, confirm: false })).toMatchObject(
			{ status: 503, reason: "on", prompts: { enabled: false } },
		);
	});

	test("a hard-linked file in prompts/ is never unlinked and leaves the store deleting", async () => {
		const first = store();
		await first.save("c", await setting(), snapshot("hard-link-marker"));
		await first.close();
		// The bytes would survive an unlink under this other name.
		const alias = join(directory, "alias.db");
		await link(join(folder(), "0.db"), alias);
		const prompts = store();
		const privacy = promptPrivacy(installation, prompts);
		expect(await privacy.set({ enabled: false, expectedRevision: 0, confirm: true })).toMatchObject(
			{ status: 503, reason: "off", view: { enabled: false, state: "deleting" } },
		);
		expect(await listing()).toContain("0.db");
		expect(lines).toEqual([promptLines.notDeleted]);
		expect((await prompts.status()).state).toBe("deleting");
		// Once the other name is gone, a retry finishes the deletion.
		await rm(alias);
		expect(await privacy.set({ enabled: false, expectedRevision: 1, confirm: true })).toMatchObject(
			{ status: 200 },
		);
		expect(await listing()).toEqual([]);
	});

	test("another user's file is never unlinked and leaves the store deleting", async () => {
		const prompts = store();
		await prompts.save("c", await setting(), snapshot("foreign"));
		await writeFile(join(folder(), "foreign.db"), "x");
		const real = fs.lstat as (path: string) => Promise<import("node:fs").Stats>;
		using _ = spyOn(fs, "lstat").mockImplementation((async (path: string) => {
			const info = await real(path);
			if (String(path).endsWith("foreign.db")) Object.assign(info, { uid: 4242 });
			return info;
		}) as unknown as typeof fs.lstat);
		const outcome = await promptPrivacy(installation, prompts).set({
			enabled: false,
			expectedRevision: 0,
			confirm: true,
		});
		expect(outcome).toMatchObject({ status: 503, reason: "off" });
		expect(await listing()).toEqual(["foreign.db"]);
	});

	test("setup opt-out with prompts/ absent counts as deleted", async () => {
		const prompts = store();
		const outcome = await promptPrivacy(installation, prompts).offer(
			{ enabled: true, expectedRevision: 0 },
			{ enabled: false, expectedRevision: 0, confirm: true },
		);
		expect(outcome).toMatchObject({
			status: 200,
			prompts: { enabled: false, revision: 1 },
			cleaning: { enabled: true, revision: 0 },
		});
		expect(await listing()).toEqual([]);
	});
});

describe("startup", () => {
	for (const [label, options] of [
		[
			"a partial unlink",
			(() => {
				let calls = 0;
				return {
					unlink: (path: string) =>
						++calls === 2 ? Promise.reject(new Error("EIO")) : fs.unlink(path),
				};
			})(),
		],
		[
			"an interruption after the unlinks but before the folder sync",
			{ sync: () => Promise.reject(new Error("interrupted")) },
		],
	] as const) {
		test(`${label} is finished before serving`, async () => {
			const prompts = store(options);
			await prompts.save("c", await setting(), snapshot("crash-marker"));
			await prompts.save("d", await setting(), snapshot("crash-marker-2"));
			await writeFile(join(folder(), "leftover"), "crash-marker");
			const outcome = await promptPrivacy(installation, prompts).set({
				enabled: false,
				expectedRevision: 0,
				confirm: true,
			});
			expect(outcome).toMatchObject({ status: 503, reason: "off" });
			await prompts.close();
			// The next process: startup with storing off finishes the deletion.
			const restarted = store();
			await restarted.startup();
			expect(await listing()).toEqual([]);
			expect(await restarted.status()).toMatchObject({
				enabled: false,
				state: "available",
				count: 0,
			});
			expect((await bytesUnder(installation.directory)).includes("crash-marker")).toBe(false);
		});
	}

	test("a deletion that still fails at startup serves with the store deleting", async () => {
		await promptPrivacy(installation, store()).set({
			enabled: false,
			expectedRevision: 0,
			confirm: true,
		});
		await mkdir(folder(), { mode: 0o700 });
		await symlink(directory, join(folder(), "loop"));
		const restarted = store();
		await restarted.startup();
		expect((await restarted.status()).state).toBe("deleting");
		expect(await listing()).toEqual(["loop"]);
	});

	test("a failed sweep shows remaining files, and Delete now removes the other revision's file", async () => {
		const first = store();
		const privacy = promptPrivacy(installation, first);
		await first.save("old", await setting(), snapshot("sweep-marker"));
		await first.close();
		await copyFile(join(folder(), "0.db"), join(directory, "kept.db"));
		await privacy.set({ enabled: false, expectedRevision: 0, confirm: true });
		await privacy.set({ enabled: true, expectedRevision: 1, confirm: false });
		await copyFile(join(directory, "kept.db"), join(folder(), "0.db"));
		let fail = true;
		const restarted = store({
			unlink: (path) => (fail ? Promise.reject(new Error("EIO")) : fs.unlink(path)),
		});
		await restarted.startup();
		expect(lines).toContain(promptLines.notDeleted);
		expect(await restarted.status()).toMatchObject({ enabled: true, remains: true, count: 0 });
		fail = false;
		expect(await promptPrivacy(installation, restarted).sweep(2)).toMatchObject({
			status: 200,
			prompts: { enabled: true, revision: 2 },
		});
		expect(await listing()).toEqual([]);
		expect((await restarted.status()).remains).toBe(false);
	});
});

describe("store errors", () => {
	test("a corrupt store is unavailable; turning off deletes it and turning on starts a fresh file", async () => {
		const prompts = store();
		await prompts.save("c", await setting(), snapshot("corrupt-marker"));
		await prompts.close();
		await writeFile(join(folder(), "0.db"), Buffer.alloc(8192, 7));
		await rm(join(folder(), "0.db-wal"), { force: true });
		const reopened = store();
		expect(await reopened.status()).toMatchObject({ state: "unavailable", count: null });
		await reopened.save("x", await setting(), snapshot("not-saved"));
		expect(lines).toContain(promptLines.notSaved);
		const privacy = promptPrivacy(installation, reopened);
		expect(await privacy.set({ enabled: false, expectedRevision: 0, confirm: true })).toMatchObject(
			{ status: 200 },
		);
		expect(await listing()).toEqual([]);
		await privacy.set({ enabled: true, expectedRevision: 1, confirm: false });
		await reopened.save("y", await setting(), snapshot("fresh"));
		expect(await reopened.status()).toMatchObject({ state: "available", count: 1 });
	});

	/** A database file with a header and no user object, as a creation interrupted before its
	 * schema transaction committed leaves it. */
	async function headerOnly() {
		await mkdir(folder(), { mode: 0o700 });
		const client = await connect(join(folder(), "0.db"));
		await client.exec("CREATE TABLE interrupted (x); DROP TABLE interrupted;");
		await client.close();
		await rm(join(folder(), "0.db-wal"), { force: true });
		expect((await fs.stat(join(folder(), "0.db"))).size).toBeGreaterThan(0);
	}
	const userObjects = async () => {
		const client = await connect(join(folder(), "0.db"));
		try {
			const statement = await client.prepare(
				"SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'",
			);
			return await statement.all();
		} finally {
			await client.close();
		}
	};

	test("a first creation that failed after the header write is never created, not damage: the first write creates the schema", async () => {
		await headerOnly();
		const prompts = store();
		await prompts.save("c", await setting(), snapshot("after-interrupted-create"));
		expect(lines).toEqual([]);
		expect(await prompts.status()).toMatchObject({ state: "available", count: 1 });
	});

	test("counting or reading a header-only store answers it absent and creates nothing", async () => {
		await headerOnly();
		const prompts = store();
		expect(await prompts.status()).toMatchObject({ state: "available", count: 0 });
		expect(await prompts.read("c")).toBeNull();
		await prompts.close();
		expect(await userObjects()).toEqual([]);
		expect(lines).toEqual([]);
	});

	test("a query that finds damage latches the store unavailable and drops its connection", async () => {
		let closes = 0;
		let damage = false;
		const prompts = store({
			wrap: (connection: PromptConnection) => ({
				...connection,
				count: () =>
					damage ? Promise.reject(new Error("Corrupt database: page 3")) : connection.count(),
				close: () => {
					closes++;
					return connection.close();
				},
			}),
		});
		await prompts.save("c", await setting(), snapshot("latched"));
		damage = true;
		expect(await prompts.status()).toMatchObject({ state: "unavailable", count: null });
		expect(closes).toBe(1);
		// Latched: a later save writes nothing and opens no new connection.
		damage = false;
		await prompts.save("d", await setting(), snapshot("after-damage"));
		expect(lines).toEqual([promptLines.notSaved]);
		expect(await prompts.status()).toMatchObject({ state: "unavailable", count: null });
		expect(closes).toBe(1);
		const privacy = promptPrivacy(installation, prompts);
		expect(await privacy.set({ enabled: false, expectedRevision: 0, confirm: true })).toMatchObject(
			{ status: 200 },
		);
		expect(await listing()).toEqual([]);
	});

	test("a permission error on open fails only that write, and the next one opens the store", async () => {
		const prompts = store();
		await mkdir(folder(), { mode: 0o700 });
		await chmod(folder(), 0o000);
		await prompts.save("a", await setting(), snapshot("denied"));
		expect(lines).toEqual([promptLines.notSaved]);
		// A count fails the same way: unknown, never unavailable.
		expect(await prompts.status()).toMatchObject({ count: null, state: "available" });
		await chmod(folder(), 0o700);
		await prompts.save("b", await setting(), snapshot("allowed"));
		expect(await prompts.status()).toMatchObject({ state: "available", count: 1 });
	});
});

describe("server rules", () => {
	test("a turn-off without confirmation is refused with 409 and changes nothing", async () => {
		const prompts = store();
		await prompts.save("c", await setting(), snapshot("kept"));
		const privacy = promptPrivacy(installation, prompts);
		expect(
			await privacy.set({ enabled: false, expectedRevision: 0, confirm: false }),
		).toMatchObject({
			status: 409,
			reason: "confirm",
			prompts: { enabled: true, revision: 0 },
		});
		expect(
			await privacy.offer(
				{ enabled: false, expectedRevision: 0 },
				{ enabled: false, expectedRevision: 0, confirm: false },
			),
		).toMatchObject({ status: 409, reason: "confirm" });
		expect(await mediaCleaning(installation).read()).toEqual({ enabled: true, revision: 0 });
		expect((await prompts.status()).count).toBe(1);
	});

	test("a stale revision is refused with 409", async () => {
		const privacy = promptPrivacy(installation, store());
		expect(await privacy.set({ enabled: false, expectedRevision: 7, confirm: true })).toMatchObject(
			{
				status: 409,
				reason: "stale",
				prompts: { enabled: true, revision: 0 },
			},
		);
		expect(
			await privacy.offer(
				{ enabled: true, expectedRevision: 3 },
				{ enabled: true, expectedRevision: 0, confirm: false },
			),
		).toMatchObject({ status: 409, reason: "stale" });
	});

	test("continuing the offer with Save prompts on keeps every saved prompt and its file", async () => {
		const prompts = store();
		await prompts.save("c", await setting(), snapshot("offer-kept"));
		await prompts.close();
		const before = await readFile(join(folder(), "0.db"));
		const again = store();
		expect(
			await promptPrivacy(installation, again).offer(
				{ enabled: false, expectedRevision: 0 },
				{ enabled: true, expectedRevision: 0, confirm: false },
			),
		).toMatchObject({
			status: 200,
			prompts: { enabled: true, revision: 0 },
			cleaning: { enabled: false, revision: 1 },
		});
		expect(await readFile(join(folder(), "0.db"))).toEqual(before);
		expect((await again.status()).count).toBe(1);
	});

	test("a successful offer that keeps saving on redirects without opening the store", async () => {
		const prompts = store();
		await prompts.save("c", await setting(), snapshot("offer-unopened"));
		await prompts.close();
		await chmod(join(folder(), "0.db"), 0o640);
		let opens = 0;
		const again = store({
			wrap: (connection) => {
				opens++;
				return connection;
			},
		});
		const outcome = await promptPrivacy(installation, again).offer(
			{ enabled: false, expectedRevision: 0 },
			{ enabled: true, expectedRevision: 0, confirm: false },
		);
		expect(outcome).toEqual({
			status: 200,
			prompts: { enabled: true, revision: 0 },
			cleaning: { enabled: false, revision: 1 },
		});
		expect(opens).toBe(0);
		expect((await fs.stat(join(folder(), "0.db"))).mode & 0o777).toBe(0o640);
	});

	test("a failed deletion on the offer answers both committed settings, and a retry with them completes", async () => {
		let fail = true;
		const prompts = store({
			unlink: (path: string) => (fail ? Promise.reject(new Error("EIO")) : fs.unlink(path)),
		});
		await prompts.save("c", await setting(), snapshot("offer-fail"));
		const privacy = promptPrivacy(installation, prompts);
		const failed = await privacy.offer(
			{ enabled: false, expectedRevision: 0 },
			{ enabled: false, expectedRevision: 0, confirm: true },
		);
		expect(failed).toMatchObject({
			status: 503,
			reason: "off",
			prompts: { enabled: false, revision: 1 },
			cleaning: { enabled: false, revision: 1 },
		});
		fail = false;
		expect(
			await privacy.offer(
				{ enabled: false, expectedRevision: failed.cleaning.revision },
				{ enabled: false, expectedRevision: failed.prompts.revision, confirm: true },
			),
		).toMatchObject({
			status: 200,
			prompts: { enabled: false, revision: 1 },
			cleaning: { enabled: false, revision: 1 },
		});
		expect(await listing()).toEqual([]);
	});

	test("turning on from off on the offer while the deletion fails commits the cleaning setting alone", async () => {
		const prompts = store({ unlink: () => Promise.reject(new Error("EIO")) });
		const privacy = promptPrivacy(installation, prompts);
		await prompts.save("c", await setting(), snapshot("x"));
		await privacy.set({ enabled: false, expectedRevision: 0, confirm: true });
		expect(
			await privacy.offer(
				{ enabled: false, expectedRevision: 0 },
				{ enabled: true, expectedRevision: 1, confirm: false },
			),
		).toMatchObject({
			status: 503,
			reason: "on",
			prompts: { enabled: false, revision: 1 },
			cleaning: { enabled: false, revision: 1 },
		});
	});
});
