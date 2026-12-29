import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { temporaryStorage } from "../../../tests/fixtures/storage";
import { publish, scriptedProvider, testStudio } from "../../../tests/fixtures/studio";
import type { EnhanceInput } from "../core/enhancer";
import { createEnhancer } from "./enhancer";
import type { Network } from "./net/network";
import { createPreferences } from "./preferences";

const settings = {
	base: "https://text.example.com/api/v1",
	model: "editor/one",
	key: "private-token",
	early: false,
	revision: 0,
};
const input = (): EnhanceInput => ({
	requestId: crypto.randomUUID(),
	revision: 1,
	action: "format",
	output: "image",
	prompt: "A private drawing of a sailboat.",
	instructions: "",
	images: 0,
	videos: 0,
	audio: 0,
});

function answer(content: string, reason = "stop") {
	return Response.json({ choices: [{ finish_reason: reason, message: { content } }] });
}
const resolve = async () => "93.184.216.34";

test("the sealed connection binds the key to one base and guards changes from other tabs", async () => {
	await using opened = await temporaryStorage();
	const { storage } = opened;
	const sent: string[] = [];
	const enhancer = createEnhancer(storage, {
		network: {
			resolve,
			request: async (_, init) => {
				sent.push(new Headers(init.headers).get("authorization") ?? "");
				return answer("Updated drawing", "eos");
			},
		},
	});
	expect(await enhancer.read()).toEqual({ revision: 0, base: "", model: "", early: false });
	for (const base of [
		"http://text.example.com",
		"https://127.0.0.1",
		"https://localhost",
		"https://user@text.example.com",
		`${settings.base}?x=y`,
		`${settings.base}#private`,
		`${settings.base}/chat/completions/`,
	])
		expect(await enhancer.save({ ...settings, base })).toBeString();
	expect(await enhancer.save({ ...settings, key: "" })).toBeString();
	expect(await enhancer.save({ ...settings, base: `${settings.base}/` })).toBeNull();
	const row = await storage.use((db) =>
		db.get<{ sealed: string }>(sql`SELECT sealed FROM enhancer`),
	);
	expect(row?.sealed).toBeString();
	for (const value of [settings.key, settings.model, settings.base])
		expect(row?.sealed).not.toContain(value);
	const current = await enhancer.read();
	expect(current).toEqual({
		revision: 1,
		base: settings.base,
		model: settings.model,
		early: false,
	});
	expect(await enhancer.save({ ...current, base: `${settings.base}/other`, key: "" })).toBeString();
	expect(await enhancer.save({ ...current, early: true, key: "" })).toBeNull();
	expect(await enhancer.disconnect(current.revision)).toBeString();
	expect(await enhancer.save({ ...current, key: "another" })).toBeString();
	expect(await enhancer.request(input())).toMatchObject({ changed: true });
	expect(sent).toEqual([]);
	expect(await enhancer.request({ ...input(), revision: 2 })).toEqual({
		prompt: "Updated drawing",
	});
	expect(sent).toEqual(["Bearer private-token"]);
	expect(await enhancer.disconnect(2)).toBeNull();
	expect(await enhancer.read()).toEqual({ revision: 3, base: "", model: "", early: false });
	expect(await enhancer.request({ ...input(), revision: 3 })).toHaveProperty("error");
	expect(sent).toHaveLength(1);
});

test("one explicit action spends at most once across a race, lost reply and restart", async () => {
	await using opened = await testStudio(scriptedProvider());
	const { enhancer } = opened.studio;
	const request = input();
	let calls = 0;
	using _endpoint = publish("/api/v1/chat/completions", () => {
		calls++;
		return new Response(request.prompt, { status: 500, headers: { "x-request-id": settings.key } });
	});
	expect(await enhancer.save(settings)).toBeNull();
	const results = await Promise.all([enhancer.request(request), enhancer.request(request)]);
	for (const result of results) expect(result).toHaveProperty("error");
	expect(calls).toBe(1);
	const { events } = await opened.studio.diagnostics.list({});
	const failure = events.find((event) => event.type === "enhancer.request");
	expect(failure?.detail).toEqual({ status: 500, ms: expect.any(Number) });
	for (const value of [settings.key, settings.model, "text.example.com", request.prompt])
		expect(JSON.stringify(failure)).not.toContain(value);
	await using reopened = await opened.crash();
	expect(await reopened.studio.enhancer.request(request)).toHaveProperty("error");
	expect(calls).toBe(1);
});

test("formatting uses only the configured text endpoint and suggestions need the owner's opt-in", async () => {
	await using opened = await temporaryStorage();
	const { storage } = opened;
	const sent: { url: URL; init: BunFetchRequestInit }[] = [];
	const network: Network = {
		resolve,
		request: async (url, init) => {
			sent.push({ url, init });
			return answer("A drawing of a sailboat.");
		},
	};
	const enhancer = createEnhancer(storage, { network });
	await enhancer.save(settings);
	const suggestion = { ...input(), action: "suggest" as const };
	expect(await enhancer.request(suggestion)).toHaveProperty("error");
	expect(await enhancer.request({ ...input(), instructions: "Hidden text." })).toHaveProperty(
		"error",
	);
	expect(sent).toHaveLength(0);
	const request = input();
	expect(await enhancer.request(request)).toEqual({ prompt: "A drawing of a sailboat." });
	const { url, init } = sent[0];
	expect(url.href).toBe("https://93.184.216.34/api/v1/chat/completions");
	expect(new Headers(init.headers).get("host")).toBe("text.example.com");
	expect(init).toMatchObject({
		method: "POST",
		redirect: "manual",
		tls: { serverName: "text.example.com" },
	});
	const body = JSON.parse(String(init.body));
	expect(body).toEqual({ model: settings.model, stream: false, messages: expect.any(Array) });
	expect(init.body).toContain(request.prompt);
	expect(init.body).not.toContain(request.requestId);
	expect(init.body).not.toContain(settings.key);
	await createPreferences(storage).set("creativeSuggestions", true);
	await enhancer.request(suggestion);
	expect(sent).toHaveLength(2);
	expect(await storage.use((db) => db.all(sql`SELECT * FROM enhancement ORDER BY rowid`))).toEqual([
		{ id: request.requestId },
		{ id: suggestion.requestId },
	]);
});

test("cancelling while waiting for an answer stops the request and preserves its receipt", async () => {
	await using opened = await temporaryStorage();
	const waiting = Promise.withResolvers<AbortSignal>();
	const network: Network = {
		resolve,
		request: async (_, { signal }) => {
			if (!signal) throw new Error("Missing signal.");
			waiting.resolve(signal);
			return new Promise((_, reject) => {
				signal.addEventListener("abort", () => reject(signal.reason));
			});
		},
	};
	const enhancer = createEnhancer(opened.storage, { network });
	await enhancer.save(settings);
	const stop = new AbortController();
	const request = input();
	const result = enhancer.request(request, stop.signal);
	const signal = await waiting.promise;
	stop.abort();
	expect(await result).toHaveProperty("error");
	expect(signal.aborted).toBe(true);
	expect(await enhancer.request(request)).toHaveProperty("error");
});

test("unusable replies and provider failures return only local errors and never retry", async () => {
	await using opened = await temporaryStorage();
	const replies = [
		() => answer("truncated", "length"),
		() => answer("partial", "error"),
		() => answer(settings.key),
		() => answer(""),
		() => new Response(settings.key, { status: 401 }),
		() => new Response(settings.key, { status: 429 }),
		() => Response.redirect("https://other.example.com"),
		() => answer("x".repeat(513 * 1024)),
		() => {
			throw new Error(settings.key);
		},
	];
	let attempts = 0;
	const network: Network = { resolve, request: async () => replies[attempts++]() };
	const enhancer = createEnhancer(opened.storage, { network });
	await enhancer.save(settings);
	for (let i = 0; i < replies.length; i++) {
		const result = await enhancer.request(input());
		expect(result).toHaveProperty("error");
		expect(JSON.stringify(result)).not.toContain(settings.key);
		expect(attempts).toBe(i + 1);
	}
	const local = createEnhancer(opened.storage, {
		network: { ...network, resolve: async () => "127.0.0.1" },
	});
	expect(await local.request(input())).toHaveProperty("error");
	expect(attempts).toBe(replies.length);
});

test("a rate-limited request does not spend its ID", async () => {
	await using opened = await temporaryStorage();
	let time = 100_000;
	const network: Network = { resolve, request: async () => answer("Another drawing.") };
	const enhancer = createEnhancer(opened.storage, { network, now: () => time });
	await enhancer.save(settings);
	for (let i = 0; i < 12; i++) expect(await enhancer.request(input())).toHaveProperty("prompt");
	const denied = input();
	expect(await enhancer.request(denied)).toHaveProperty("error");
	time += 60_000;
	expect(await enhancer.request(denied)).toHaveProperty("prompt");
});
