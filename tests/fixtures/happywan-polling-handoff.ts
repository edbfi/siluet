// Runs in its own process. The preload binding is permanent and replaces global fetch.
import { deepStrictEqual, ok, rejects } from "node:assert/strict";
import { mediaResponse } from "../../src/lib/server/services/gallery/download";
import { pollingPair } from "./happywan-polling";
import { bindPairPollPreload } from "./pair-poll-preload";

const sent: BunFetchRequestInit[] = [];
const installed = async (_: string, init: BunFetchRequestInit) => {
	sent.push(init);
	return new Response("fixture");
};
const marker = Symbol.for("siluet.fixture.fetch");
const install = (key: PropertyKey, value: unknown) =>
	Object.defineProperty(globalThis, key, { value, configurable: true });
process.env.SILUET_SERVER_HOST = "127.0.0.1";
install("fetch", installed);
install(marker, installed);
Object.defineProperty(globalThis, Symbol.for("siluet.fixture.pairPoll"), {
	value: Object.freeze(
		Object.assign(Object.create(null), { stamp: "archive", fetch: globalThis.fetch }),
	),
});

const shutdown = new AbortController();
const { enabled, callbacks, media } = pollingPair(shutdown.signal);
const actions = [
	() => callbacks.respond({ model: "happywan" }),
	() => callbacks.status("task_poll"),
	() =>
		mediaResponse(
			"https://93.184.216.34/result/video?task=task_poll",
			media,
			AbortSignal.timeout(2000),
		),
];
async function refused(reason: string) {
	const count = sent.length;
	ok(!enabled(), reason);
	for (const action of actions) await rejects(action(), reason);
	deepStrictEqual(sent.length, count, reason);
}

await refused("before the preload is bound");
ok(bindPairPollPreload("archive"));
ok(enabled());
for (const action of actions) await action();
deepStrictEqual(
	sent.map(({ proxy, credentials, headers }) => [
		proxy,
		credentials,
		new Headers(headers).has("authorization"),
	]),
	actions.map(() => [false, "omit", false]),
);
const [, , download] = sent;
await rejects(
	media.request(new URL("https://93.184.216.34/result/video?task=task_poll"), {
		...download,
		signal: AbortSignal.abort(),
	}),
	{ name: "AbortError" },
);
deepStrictEqual(sent.length, actions.length, "after its own signal aborts");
for (const key of ["fetch", marker]) {
	install(key, async () => new Response("replaced"));
	await refused(`after ${String(key)} is replaced`);
	install(key, installed);
}
process.env.SILUET_SERVER_HOST = "0.0.0.0";
await refused("on a non-loopback host");
process.env.SILUET_SERVER_HOST = "127.0.0.1";
ok(enabled());
shutdown.abort();
await refused("after shutdown");
