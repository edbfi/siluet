import { expect, test } from "bun:test";
import { temporaryStorage } from "../../../tests/fixtures/storage";
import { createDiagnostics, maxEvents, type NewEvent, retentionMs } from "./diagnostics";
import { supportReport } from "./support-report";

const event = (message: string, more: Partial<NewEvent> = {}): NewEvent => ({
	level: "warning",
	type: "test",
	message,
	...more,
});

test("events are listed newest first, by level and provider, a page at a time", async () => {
	await using opened = await temporaryStorage();
	const diagnostics = createDiagnostics(opened.storage);
	for (let i = 0; i < 60; i++)
		diagnostics.record(
			event(`e${i}`, { level: i % 2 ? "error" : "info", provider: i < 5 ? "a" : "b" }),
		);
	const first = await diagnostics.list({});
	expect(first.events).toHaveLength(50);
	expect(first.events[0].message).toBe("e59");
	const rest = await diagnostics.list({ before: first.older ?? 0 });
	expect(rest.events.map(({ message }) => message)).toEqual(
		Array.from({ length: 10 }, (_, i) => `e${9 - i}`),
	);
	expect(rest.older).toBeNull();
	const errors = await diagnostics.list({ level: "warning", provider: "a" });
	expect(errors.events.map(({ message }) => message)).toEqual(["e3", "e1"]);
	await diagnostics.clear();
	expect((await diagnostics.list({})).events).toEqual([]);
});

test("a repeated problem is recorded once a minute", async () => {
	await using opened = await temporaryStorage();
	let now = 1_000_000;
	const diagnostics = createDiagnostics(opened.storage, () => now);
	const count = async () => (await diagnostics.list({})).events.length;
	diagnostics.record(event("down"));
	diagnostics.record(event("down"));
	diagnostics.record(event("down", { job: "j" }));
	expect(await count()).toBe(2);
	now += 60_000;
	diagnostics.record(event("down"));
	expect(await count()).toBe(3);
});

test("old and excess events are removed", async () => {
	await using opened = await temporaryStorage();
	let now = 1_000_000;
	const diagnostics = createDiagnostics(opened.storage, () => now);
	diagnostics.record(event("old"));
	await diagnostics.list({});
	now += retentionMs;
	const later = createDiagnostics(opened.storage, () => now);
	await later.prune();
	expect((await later.list({})).events).toEqual([]);
	later.record(event("new"));
	await Bun.sleep(1);
	expect((await later.list({})).events.map(({ message }) => message)).toEqual(["new"]);
	for (let i = 0; i < maxEvents + 101; i++) later.record(event(`e${i}`));
	await later.list({});
	await Bun.sleep(1);
	const [newest] = (await later.list({})).events;
	expect(await later.read(newest.id - maxEvents - 100)).toBeNull();
}, 30_000);

test("a report holds the facts a provider needs and nothing private", async () => {
	await using opened = await temporaryStorage();
	const diagnostics = createDiagnostics(opened.storage, () => Date.UTC(2026, 0, 2, 3, 4, 5));
	const provider = { id: "p", name: "Provider" };
	const exchange = { method: "POST", host: "api.example.com", path: "/v1/tasks", ms: 12 };
	diagnostics.recordExchange(provider, { ...exchange, status: 200 });
	diagnostics.recordExchange(provider, { ...exchange, failure: "connect", unsent: true });
	diagnostics.record(event("unrelated", { provider: "other" }));
	diagnostics.record(
		event("Provider refused the job.", {
			provider: "p",
			detail: {
				...{ method: "POST", endpoint: "api.example.com/v1/tasks" },
				status: 422,
				requestId: "req-7",
				code: "not allowed here!",
				text: "This is not allowed, see https://example.com/x?token=1",
			},
		}),
	);
	const [{ id }] = (await diagnostics.list({ provider: "p" })).events;
	const found = await diagnostics.read(id);
	if (!found) throw new Error("Expected the event.");
	expect(supportReport(found, "Provider", "1.0.0").split("\n").slice(2)).toEqual([
		"",
		"Provider: Provider",
		"Time (UTC): 2026-01-02 03:04:05",
		"Problem: Provider refused the job.",
		"Request: POST api.example.com/v1/tasks",
		"HTTP status: 422",
		"Request ID: req-7",
		"Provider's message: This is not allowed, see [link]",
		"",
		"Earlier events (UTC)",
		"2026-01-02 03:04:05  Provider did not complete a request (connect). Nothing was sent.",
		"",
	]);
});

test("recording after storage closes is harmless", async () => {
	const opened = await temporaryStorage();
	const diagnostics = createDiagnostics(opened.storage);
	await opened[Symbol.asyncDispose]();
	diagnostics.record(event("late"));
	await Bun.sleep(1);
});
