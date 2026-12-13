import { afterEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { storeLimits } from "../../db/diagnostic-store";
import { measuring } from "../../db/diagnostic-store.fixture";
import { consoleLines, createDiagnostics } from "./recorder";
import { maximum } from "./recorder.fixture";

let directory: string;
afterEach(() => rm(directory, { recursive: true, force: true }));

describe("size", () => {
	test("50,000 maximum-size events stay within 16 MiB, oldest first, and pause while a checkpoint is blocked", async () => {
		const fault = measuring();
		directory = await createOwnerDirectory();
		const folder = join(directory, "diagnostics");
		const clock = {
			t: Date.UTC(2026, 11, 9),
			now() {
				return this.t;
			},
		};
		const lines: string[] = [];
		const diagnostics = await createDiagnostics(directory, {
			clock,
			interval: null,
			log: (line) => lines.push(line),
			wrap: fault.wrap,
		});
		const sample = await (async () => {
			diagnostics.record(maximum());
			await diagnostics.flush();
			return (await diagnostics.page({ limit: 1 }))[0];
		})();
		expect(Buffer.byteLength(JSON.stringify(sample))).toBeGreaterThan(3800);
		const begun = performance.now();
		let last = "";
		for (let written = 1; written < 50_000; written += storeLimits.insertBatch) {
			for (let i = 0; i < storeLimits.insertBatch; i++) {
				const input = maximum();
				last = input.ids?.job ?? "";
				diagnostics.record(input);
			}
			clock.t += 250;
			await diagnostics.flush();
			expect(diagnostics.state()).toBe("available");
		}
		const seconds = ((performance.now() - begun) / 1000).toFixed(1);
		const page = await diagnostics.page({ limit: 5000 });
		expect(page[0].ids.job).toBe(last);
		expect(page.at(-1)?.id).toBeGreaterThan(40_000);
		expect(fault.state.peak).toBeLessThanOrEqual(storeLimits.total);

		// Another connection blocks the checkpoint: the batch commits, then writes pause.
		const blocker = await connect(join(folder, "diagnostics.db"));
		await blocker.exec("BEGIN");
		await blocker.all("SELECT count(*) FROM event");
		const inserts = () => fault.state.steps.filter((step) => step === "insert").length;
		for (let i = 0; i < 16; i++) diagnostics.record(maximum());
		clock.t += 250;
		await diagnostics.flush();
		expect(diagnostics.state()).toBe("paused");
		expect(lines).toEqual([consoleLines.paused]);
		const paused = inserts();
		for (let i = 0; i < 16; i++) diagnostics.record(maximum());
		clock.t += 60_000;
		await diagnostics.flush();
		expect(diagnostics.state()).toBe("paused");
		expect(inserts()).toBe(paused);
		await blocker.exec("COMMIT");
		await blocker.close();
		clock.t += 60_000;
		await diagnostics.flush();
		expect(diagnostics.state()).toBe("available");
		expect(inserts()).toBe(paused + 16);
		expect(lines).toEqual([consoleLines.paused, consoleLines.resumed]);
		await diagnostics.close();
		console.info(`50,000 events in ${seconds} s; peak ${fault.state.peak} bytes`);
		expect(fault.state.peak).toBeLessThanOrEqual(storeLimits.total);
	}, 300_000);
});
