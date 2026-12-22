import assert from "node:assert/strict";
import type { CheckFetch } from "../../src/lib/server/providers/connection-check";
import { checkPoyoConnection } from "../../src/lib/server/providers/poyo/connection";
import { createPoyoImage } from "../../src/lib/server/providers/poyo/image";
import { readPoyoStatus } from "../../src/lib/server/providers/poyo/status";
import { createPoyoVideo } from "../../src/lib/server/providers/poyo/video";
import { mediaResponse } from "../../src/lib/server/services/gallery/download";
import { task } from "./poyo-video";
import { providerFixtureKeys } from "./provider-connections";
import { seedanceMedia } from "./seedance-media";
import { bindSeedancePreload } from "./seedance-preload";
import { seedanceRequest, withSeedanceRequest } from "./seedance-request";

const handoff = <T>(invoke: (read: CheckFetch) => Promise<T>) =>
	withSeedanceRequest(invoke, () => true);
const key = providerFixtureKeys.poyo;
const model = "seedance-1.0-pro";
const send = (read: CheckFetch, resolution: "720p" | "1080p" = "1080p") =>
	createPoyoVideo(read).submit(
		key,
		{
			model,
			input: { prompt: "Grass in the wind", duration: 5, resolution, enable_safety_checker: false },
		},
		undefined,
		"shared-single-video-v1",
	);
const connect = (read: CheckFetch) => checkPoyoConnection(read)(key);
const submit = (read: CheckFetch) => send(read);
const stamp = "fixture";
process.env.SILUET_SERVER_HOST = "127.0.0.1";
const pending = Promise.withResolvers<Response>();
let reply = () => pending.promise;
let calls = 0;
function installed() {
	calls++;
	return reply();
}
Object.defineProperty(globalThis, "fetch", { value: installed, configurable: true });
Object.defineProperty(globalThis, Symbol.for("siluet.fixture.fetch"), { value: installed });
Object.defineProperty(globalThis, Symbol.for("siluet.fixture.seedance"), {
	value: Object.freeze(Object.assign(Object.create(null), { stamp, fetch: installed })),
});

assert.equal(handoff(submit), null);
assert(bindSeedancePreload(stamp));
assert.equal(
	withSeedanceRequest(submit, function (this: { sent?: () => void } | undefined) {
		this?.sent?.();
		return false;
	}),
	null,
);
assert.equal(
	withSeedanceRequest(submit, () => {
		throw Error("closed");
	}),
	null,
);
let approvals = 0;
for (const when of ["before", "during", "non-boolean"]) {
	const controller = new AbortController();
	if (when === "before") controller.abort();
	const invoke = (read: CheckFetch) =>
		submit((url, init) => read(url, { ...init, signal: controller.signal }));
	assert.equal(
		withSeedanceRequest(invoke, () => {
			approvals++;
			if (when === "during") controller.abort();
			return when === "non-boolean" ? (1 as unknown as boolean) : true;
		}),
		null,
	);
}
assert.equal(approvals, 2);
let vetoes = 0;
const allow = () => {
	vetoes++;
	return true;
};
assert.equal(
	withSeedanceRequest((read) => send(read, "720p"), allow),
	null,
);
assert.equal(withSeedanceRequest(connect, allow), null);
assert.equal(vetoes, 0);
assert.equal(
	Reflect.apply(withSeedanceRequest, undefined, [
		() => {
			vetoes++;
			return Promise.resolve();
		},
	]),
	null,
);
assert.equal(vetoes, 0);
for (const change of [
	(headers: Headers) => headers.set("Authorization", "Bearer other"),
	(headers: Headers) => headers.delete("Authorization"),
	(headers: Headers) => headers.set("Accept", "text/plain"),
	(headers: Headers) => headers.set("Other", "extra"),
]) {
	const altered = (read: CheckFetch) =>
		submit((url, init) => {
			const headers = new Headers(init.headers);
			change(headers);
			return read(url, { ...init, headers });
		});
	assert.equal(withSeedanceRequest(altered, allow), null);
	assert.deepEqual(await altered(seedanceRequest), { kind: "unknown" });
}
assert.equal(vetoes, 0);
assert.equal(calls, 0);
assert.equal(
	handoff((read) => Reflect.apply(read, undefined, ["https://api.poyo.ai/api/user/balance"])),
	null,
);
assert.equal(
	handoff((read) => {
		void connect(read);
		return submit(read);
	}),
	null,
);
assert.equal(
	handoff(async (read) => {
		await Promise.resolve();
		return submit(read);
	}),
	null,
);
let later: CheckFetch = seedanceRequest;
assert.equal(
	handoff((read) => {
		later = read;
		throw Error("before");
	}),
	null,
);
await submit(later);
assert.equal(calls, 0);

const sent = withSeedanceRequest(
	(read) => {
		later = read;
		return submit(read);
	},
	() => {
		void submit(later);
		return true;
	},
);
assert(sent);
assert.equal(calls, 1);
const accepted = () => Response.json({ code: 200, data: { task_id: task } });
pending.resolve(accepted());
assert.deepEqual(await sent.reply, { kind: "accepted", taskId: task });
reply = () => {
	throw Error("lost");
};
assert.deepEqual(await handoff(submit)?.reply, { kind: "unknown" });
assert.equal(calls, 2);
const thrown = handoff((read) => {
	void submit(read);
	throw Error("after");
});
assert(thrown);
await assert.rejects(thrown.reply, /after/);
assert.equal(calls, 3);
const balance = handoff((read) => createPoyoImage(read).balance(key));
assert(balance);
await balance.reply;
assert.equal(calls, 4);
const status = handoff((read) =>
	readPoyoStatus(
		read,
		key,
		task,
		"video",
		{ kind: "seedance-pro-text-original", model, distinctOutput: () => true },
		model,
	),
);
assert(status);
await status.reply;
assert.equal(calls, 5);

await assert.rejects(
	seedanceRequest("https://api.poyo.ai/api/generate/submit", { method: "POST", body: "{}" }),
);
reply = async () => accepted();
assert.equal((await send(seedanceRequest, "720p")).kind, "accepted");
reply = async () => Response.json({ code: 200, data: { credits_amount: 0 } });
assert.equal((await connect(seedanceRequest)).outcome, "accepted");
assert.equal(calls, 7);

// The media path must still accept exactly what the downloader sends.
const shutdown = new AbortController();
const media = seedanceMedia(shutdown.signal);
const video = "https://93.184.216.34/result/video?signature=derived-private";
const download = (url = video) => mediaResponse(url, media, AbortSignal.timeout(2000));
reply = async () => new Response("clip");
await assert.rejects(download(`${video}-changed`));
await assert.rejects(media.resolve("example.com"));
assert.equal(calls, 7);
assert.equal(await (await download()).text(), "clip");
assert.equal(calls, 8);
let cancelled = 0;
for (const status of [302, 200]) {
	reply = async () => {
		if (status === 200) shutdown.abort();
		return new Response(
			new ReadableStream({
				cancel() {
					cancelled++;
				},
			}),
			{ status, headers: { Location: video } },
		);
	};
	await assert.rejects(download());
}
assert.equal(cancelled, 2);
await assert.rejects(download());
assert.equal(calls, 10);

assert.equal(
	withSeedanceRequest(submit, () => {
		Object.defineProperty(globalThis, "fetch", { value: fetch.bind(globalThis) });
		return true;
	}),
	null,
);
assert.equal(handoff(submit), null);
assert.equal(calls, 10);
