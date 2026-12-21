import { expect, spyOn, test } from "bun:test";
import { mediaResponse } from "../../src/lib/server/services/gallery/download";
import { happyWanPairCallbacks, happyWanPairMedia } from "./happywan-pair-callbacks";

test("pair callbacks forward only the body and task ID through the installed preload", async () => {
	const marker = Symbol.for("siluet.fixture.fetch");
	const prior = Reflect.get(globalThis, marker);
	using read = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
	const { respond, status } = happyWanPairCallbacks;
	const body = { model: "happywan", return_last_frame: true };
	try {
		for (const missingOrStale of [undefined, () => {}]) {
			Reflect.set(globalThis, marker, missingOrStale);
			await expect(respond(body)).rejects.toThrow();
			await expect(status("task_pair")).rejects.toThrow();
		}
		Reflect.set(globalThis, marker, globalThis.fetch);
		await expect(status("../other")).rejects.toThrow();
		expect(read).not.toHaveBeenCalled();
		await respond(body);
		await status("task_pair");
		const route = "https://api.toapis.com/v1/videos/generations";
		const common = {
			signal: expect.any(AbortSignal),
			credentials: "omit",
			redirect: "error",
		} as const;
		expect(read.mock.calls).toEqual([
			[
				route,
				{
					...common,
					method: "POST",
					headers: { Accept: "application/json", "Content-Type": "application/json" },
					body: JSON.stringify(body),
				},
			],
			[`${route}/task_pair`, { ...common, method: "GET", headers: { Accept: "application/json" } }],
		]);
	} finally {
		if (prior === undefined) Reflect.deleteProperty(globalThis, marker);
		else Reflect.set(globalThis, marker, prior);
	}
});

test("pair Save allows only pinned primary GETs with one task and no credentials", async () => {
	const marker = Symbol.for("siluet.fixture.fetch");
	const prior = Reflect.get(globalThis, marker);
	using read = spyOn(globalThis, "fetch").mockResolvedValue(new Response("fixture"));
	const base = "https://93.184.216.34/result/";
	const signal = new AbortController().signal;
	const get = (source: string) => mediaResponse(source, happyWanPairMedia, signal);
	const video = `${base}video?task=task_pair`;
	const frame = `${base}image?task=task_pair`;
	try {
		Reflect.deleteProperty(globalThis, marker);
		await expect(get(video)).rejects.toThrow();
		Reflect.set(globalThis, marker, globalThis.fetch);
		for (const source of [
			"https://example.org/result/video?task=task_pair",
			"https://93.184.216.35/result/video?task=task_pair",
			`${base}alternate?task=task_pair`,
			`${base}video`,
			`${frame}&task=other`,
			`${video}#fragment`,
			`${base}image?task=../other`,
		])
			await expect(get(source)).rejects.toThrow();
		expect(read).not.toHaveBeenCalled();
		await get(video);
		await get(frame);
		expect(read.mock.calls.map(([url]) => url)).toEqual([video, frame]);
		for (const [, init] of read.mock.calls) {
			expect(init).toMatchObject({
				method: "GET",
				credentials: "omit",
				redirect: "manual",
				proxy: false,
			});
			expect(init?.signal).toBe(signal);
			expect(init?.body).toBeUndefined();
			expect(new Headers(init?.headers).get("authorization")).toBeNull();
			expect(new Headers(init?.headers).get("cookie")).toBeNull();
		}
		const [, init] = read.mock.calls[0];
		const headers = new Headers(init?.headers);
		headers.set("authorization", "Bearer fixture");
		for (const edit of [
			{ method: "POST" },
			{ headers },
			{ body: "payload" },
			{ proxy: "http://localhost" },
			{ credentials: "include" as const },
			{ headers: { host: "other.example", "accept-encoding": "identity" } },
			{ headers: { host: "93.184.216.34", "accept-encoding": "gzip" } },
		])
			await expect(
				happyWanPairMedia.request(new URL(video), { ...init, ...edit }),
			).rejects.toThrow();
		expect(read).toHaveBeenCalledTimes(2);
	} finally {
		if (prior === undefined) Reflect.deleteProperty(globalThis, marker);
		else Reflect.set(globalThis, marker, prior);
	}
});
