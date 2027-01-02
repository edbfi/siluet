import { expect, test } from "bun:test";
import type { Refreshed } from "./catalog";
import { scheduleCatalog } from "./schedule";

test("closing waits for an ongoing catalog check and discards its late answer", async () => {
	const started = Promise.withResolvers<void>();
	const reply = Promise.withResolvers<Refreshed>();
	const events: string[] = [];
	const checks = scheduleCatalog(
		() => {
			started.resolve();
			return reply.promise;
		},
		{ now: () => 86_400_000, checkedAt: 0, onCheck: () => events.push("checked") },
	);
	checks.recordWith({ record: () => events.push("recorded") });
	await started.promise;
	const closing = Promise.resolve(checks.close()).then(() => events.push("closed"));
	await Promise.resolve();
	expect(events).toEqual([]);
	reply.resolve({ result: "updated" });
	await closing;
	expect(events).toEqual(["closed"]);
});
