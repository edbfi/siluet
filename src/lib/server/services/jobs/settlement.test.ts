import { expect, test } from "bun:test";
import type { TaskBilling } from "../../providers/image-job";
import { displayedBilling, mergeBilling, taskSettlement } from "./settlement";

test("one coherent observation proves each distinct charge and an unaccounted POST keeps the total unknown", () => {
	const task = (taskId: string | null, billing: TaskBilling | null) => ({
		taskId,
		billing,
		skipped: null,
	});
	const settled = task("a", {
		status: "settled",
		usd: "0.0000000000000000001",
		credits: "50.07500000001",
	});
	const refund = task("b", { status: "refunded", usd: "0", credits: "0.0000" });
	expect(taskSettlement([task(null, null)], true)).toEqual({
		complete: false,
		credits: null,
		usd: null,
	});
	expect(taskSettlement([refund, task(null, null)], true)).toEqual({
		complete: false,
		credits: "0",
		usd: "0",
	});
	const jobs = [
		settled,
		refund,
		settled,
		task("c", { status: "settled", credits: "4.005", usd: "0.4" }),
	];
	expect(taskSettlement(jobs, true)).toEqual({
		complete: true,
		credits: "54.08000000001",
		usd: "0.4000000000000000001",
	});
	expect(taskSettlement([...jobs, task(null, null)], true).complete).toBe(false);
	expect(
		taskSettlement([...jobs, { ...task(null, null), skipped: "expired" }], true).complete,
	).toBe(true);
	expect(
		taskSettlement(
			[...jobs, task("a", { status: "settled", credits: "2", usd: "1" }), settled],
			true,
		),
	).toEqual({ complete: false, credits: "4.005", usd: "0.4" });
	const partial = mergeBilling(
		{ status: "settled", credits: "1", usd: null },
		{ status: "settled", credits: null, usd: "0" },
	);
	expect(taskSettlement([task("partial", partial)], true).complete).toBe(false);
});

test("conflicting amounts in partial video settlements stay unverified", () => {
	const credits = { status: "settled", credits: "5", usd: null } as const;
	const same = { ...credits, credits: "5.000" };
	const different = { ...credits, credits: "5.0000000000000000001", totalTokens: 200 };
	const both = { ...different, usd: "0.025" };
	expect(mergeBilling(credits, same)).toEqual(same);
	for (const later of [different, both]) {
		const conflict = { status: "conflicting", totalTokens: 200 } as const;
		expect(mergeBilling(credits, later)).toEqual(conflict);
		expect(mergeBilling(later, credits)).toEqual(conflict);
		expect(mergeBilling(conflict, same)).toEqual(conflict);
	}
	const usd = { ...credits, credits: null, usd: "0.025" };
	expect(mergeBilling(usd, { ...usd, usd: "0.026" })).toEqual({ status: "conflicting" });
	expect(displayedBilling(mergeBilling(credits, usd))).toEqual(usd);
	expect(displayedBilling(mergeBilling(usd, credits))).toEqual(credits);
});

test("an intervening unit cannot hide contradictory settlement evidence or prove a total", () => {
	const credits = { status: "settled", credits: "5", usd: null } as const;
	const usd = { ...credits, credits: null, usd: "0.025" };
	const full = { ...credits, usd: "0.0250" };
	const byTask = (...reads: TaskBilling[]) =>
		taskSettlement(
			reads.map((billing) => ({ taskId: "a", skipped: null, billing })),
			true,
		);
	const unknown = { complete: false, credits: null, usd: null } as const;
	const confirmed = { complete: true, credits: "5", usd: "0.025" };
	expect(byTask(credits, usd, { ...full, credits: "6" })).toEqual(unknown);
	expect(byTask(usd, credits, { ...full, usd: "0.026" })).toEqual(unknown);
	expect(byTask(credits, usd, credits, usd)).toEqual(unknown);
	expect(byTask(usd, credits, full)).toEqual(confirmed);
	expect(byTask(full, credits)).toEqual(confirmed);
	expect(byTask(full, credits, { ...full, usd: "0.026" })).toEqual(unknown);
});
