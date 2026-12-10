import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { isRedirect } from "@sveltejs/kit";
import { type Installation, openInstallation } from "#lib/server/db/installation.ts";
import { mediaCleaning } from "#lib/server/db/media-cleaning.ts";
import { readPromptStorageIn } from "#lib/server/db/prompt-storage.ts";
import { promptPrivacy } from "#lib/server/services/prompts/privacy.ts";
import { createPromptStore, type PromptStoreOptions } from "#lib/server/services/prompts/store.ts";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { actions, load } from "./+page.server";
import { GET } from "./state/+server";

let directory: string;
let installation: Installation;
let retired: number[];
let store: ReturnType<typeof createPromptStore>;

function open(options: PromptStoreOptions = {}) {
	store = createPromptStore(installation, { log: () => {}, ...options });
}
function event(fields: Record<string, string | undefined>, query = "") {
	const body = new FormData();
	for (const [name, value] of Object.entries(fields))
		if (value !== undefined) body.set(name, value);
	return {
		request: new Request(`http://127.0.0.1/settings/privacy${query}`, { method: "POST", body }),
		url: new URL(`http://127.0.0.1/settings/privacy${query}`),
		locals: {
			owner: "owner",
			studio: {
				cleaning: mediaCleaning(installation),
				stages: {
					retireAll: async (revision: number) => {
						retired.push(revision);
					},
				},
				prompts: { status: store.status, privacy: promptPrivacy(installation, store) },
			},
		},
	} as never;
}
/** A `fail()` result as its status and data, or a success as 200. */
function unwrap(result: unknown): Record<string, unknown> {
	if (result && typeof result === "object" && "status" in result && "data" in result) {
		const { status, data } = result as { status: number; data: object };
		return { status, ...data };
	}
	return { status: 200, ...(result as object) };
}
async function run<T>(work: () => Promise<T>) {
	try {
		return { result: await work() };
	} catch (thrown) {
		if (isRedirect(thrown)) return { redirect: thrown.location };
		throw thrown;
	}
}
const saveOne = async (marker: string) =>
	store.save(crypto.randomUUID(), await installation.use((db) => readPromptStorageIn(db)), {
		studio: "image",
		prompt: marker,
		draft: { v: 1, provider: "poyo", model: "m", operation: "o", options: {}, text: {} },
	});
const files = () => readdir(join(directory, "prompts")).catch(() => [] as string[]);

beforeEach(async () => {
	directory = await createOwnerDirectory();
	installation = await openInstallation(directory);
	retired = [];
	open();
});
afterEach(async () => {
	await store.close();
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

describe("Settings › Privacy server rules", () => {
	test("load and the state endpoint report the prompt setting, count and state", async () => {
		await saveOne("load-marker");
		expect(await load(event({}, "?offer"))).toMatchObject({
			enabled: true,
			revision: 0,
			offer: true,
			prompts: { enabled: true, revision: 0, count: 1, state: "available", remains: false },
		});
		const response = await GET(event({}) as never);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual({
			enabled: true,
			revision: 0,
			prompts: { enabled: true, revision: 0, count: 1, state: "available" },
		});
	});

	test("?/cleaning saves Remove metadata before upload as the default action did", async () => {
		expect(unwrap(await actions.cleaning(event({ expectedRevision: "0" })))).toEqual({
			status: 200,
			enabled: false,
			revision: 1,
			message: "Saved.",
		});
		expect(retired).toEqual([1]);
		expect(unwrap(await actions.cleaning(event({ expectedRevision: "0", enabled: "on" })))).toEqual(
			{ status: 409, enabled: false, revision: 1, message: "Changed in another tab" },
		);
	});

	test("a turn-off without confirm=delete is refused with 409 and changes nothing on ?/prompts or ?/offer", async () => {
		await saveOne("kept-marker");
		for (const confirm of [{}, { confirm: "yes" }, { confirm: "" }]) {
			expect(
				unwrap(await actions.prompts(event({ promptsRevision: "0", ...confirm }))),
			).toMatchObject({ status: 409, prompts: { enabled: true, revision: 0, count: 1 } });
			const offered = await run(() =>
				actions.offer(event({ cleaningRevision: "0", promptsRevision: "0", ...confirm }, "?offer")),
			);
			expect(unwrap(offered.result)).toMatchObject({ status: 409 });
		}
		expect(await mediaCleaning(installation).read()).toEqual({ enabled: true, revision: 0 });
		expect((await store.status()).count).toBe(1);
		expect(retired).toEqual([]);
	});

	test("a stale revision is refused with 409", async () => {
		expect(
			unwrap(await actions.prompts(event({ promptsRevision: "4", confirm: "delete" }))),
		).toMatchObject({ status: 409, message: "Changed in another tab" });
		const offered = await run(() =>
			actions.offer(event({ cleaningRevision: "9", promptsRevision: "0", prompts: "on" })),
		);
		expect(unwrap(offered.result)).toMatchObject({ status: 409 });
	});

	test("a confirmed turn-off deletes, and turning on again answers the new state", async () => {
		await saveOne("deleted-marker");
		expect(
			unwrap(await actions.prompts(event({ promptsRevision: "0", confirm: "delete" }))),
		).toEqual({
			status: 200,
			prompts: { enabled: false, revision: 1, count: 0, state: "available", remains: false },
			message: "Saved.",
		});
		expect(await files()).toEqual([]);
		expect(
			unwrap(await actions.prompts(event({ promptsRevision: "1", prompts: "on" }))),
		).toMatchObject({ status: 200, prompts: { enabled: true, revision: 2, count: 0 } });
	});

	test("a failed deletion answers 503 with the committed setting; turning on then stays off", async () => {
		await store.close();
		let fail = true;
		open({ unlink: (path) => (fail ? Promise.reject(new Error("EIO")) : rm(path)) });
		await saveOne("failing-marker");
		expect(
			unwrap(await actions.prompts(event({ promptsRevision: "0", confirm: "delete" }))),
		).toEqual({
			status: 503,
			prompts: { enabled: false, revision: 1, count: null, state: "deleting", remains: false },
			message: "Storing is off, but Siluet couldn't delete the saved prompts. Try again.",
		});
		expect(
			unwrap(await actions.prompts(event({ promptsRevision: "1", prompts: "on" }))),
		).toMatchObject({
			status: 503,
			prompts: { enabled: false, revision: 1, state: "deleting" },
			message: "Siluet couldn't delete the saved prompts, so Save prompts stays off. Try again.",
		});
		fail = false;
		// Delete now.
		expect(
			unwrap(await actions.prompts(event({ promptsRevision: "1", confirm: "delete" }))),
		).toMatchObject({ status: 200, prompts: { enabled: false, state: "available", count: 0 } });
	});

	test("continuing the offer with Save prompts on keeps every saved prompt and its file", async () => {
		await saveOne("offer-kept");
		await store.close();
		const before = await readFile(join(directory, "prompts", "0.db"));
		open();
		const offered = await run(() =>
			actions.offer(event({ cleaningRevision: "0", promptsRevision: "0", prompts: "on" })),
		);
		expect(offered).toEqual({ redirect: "/" });
		expect(retired).toEqual([1]);
		expect(await readFile(join(directory, "prompts", "0.db"))).toEqual(before);
		expect((await store.status()).count).toBe(1);
	});

	test("opting out during setup with prompts/ absent counts as deleted and redirects", async () => {
		expect(await files()).toEqual([]);
		const offered = await run(() =>
			actions.offer(
				event({ cleaning: "on", cleaningRevision: "0", promptsRevision: "0", confirm: "delete" }),
			),
		);
		expect(offered).toEqual({ redirect: "/" });
		expect(retired).toEqual([]);
		expect(await installation.use((db) => readPromptStorageIn(db))).toEqual({
			enabled: false,
			revision: 1,
		});
	});

	test("a failed deletion on the offer retires stages, answers both committed settings, and a retry redirects", async () => {
		await store.close();
		let fail = true;
		open({ unlink: (path) => (fail ? Promise.reject(new Error("EIO")) : rm(path)) });
		await saveOne("offer-failing");
		const failed = await run(() =>
			actions.offer(event({ cleaningRevision: "0", promptsRevision: "0", confirm: "delete" })),
		);
		const answer = unwrap(failed.result) as {
			status: number;
			cleaning: { revision: number };
			prompts: { revision: number };
		};
		expect(answer).toMatchObject({
			status: 503,
			cleaning: { enabled: false, revision: 1 },
			prompts: { enabled: false, revision: 1, state: "deleting" },
			message: "Storing is off, but Siluet couldn't delete the saved prompts. Try again.",
		});
		expect(retired).toEqual([1]);
		fail = false;
		const retried = await run(() =>
			actions.offer(
				event({
					cleaningRevision: String(answer.cleaning.revision),
					promptsRevision: String(answer.prompts.revision),
					confirm: "delete",
				}),
			),
		);
		expect(retried).toEqual({ redirect: "/" });
		expect(await files()).toEqual([]);
	});

	test("turning on from off on the offer while the deletion fails commits Remove metadata alone", async () => {
		await store.close();
		open({ unlink: () => Promise.reject(new Error("EIO")) });
		await saveOne("offer-on-failing");
		await actions.prompts(event({ promptsRevision: "0", confirm: "delete" }));
		const offered = await run(() =>
			actions.offer(event({ cleaningRevision: "0", promptsRevision: "1", prompts: "on" })),
		);
		expect(unwrap(offered.result)).toMatchObject({
			status: 503,
			cleaning: { enabled: false, revision: 1 },
			prompts: { enabled: false, revision: 1, state: "deleting" },
			message: "Siluet couldn't delete the saved prompts, so Save prompts stays off. Try again.",
		});
		expect(retired).toEqual([1]);
	});
});
