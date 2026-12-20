import { expect, spyOn, test } from "bun:test";
import { happyWanPairCallbacks } from "./happywan-pair-callbacks";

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
