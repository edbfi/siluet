import { describe, expect, test } from "bun:test";
import type { DiagnosticsState } from "#lib/server/services/diagnostics/recorder.ts";
import { actions, load } from "./+page.server";

function studio(
	state: DiagnosticsState,
	{ canClear = state !== "unavailable", cleared = true } = {},
) {
	const calls: string[] = [];
	const diagnostics = {
		ready: Promise.resolve(),
		state: () => state,
		canClear: () => canClear,
		logPage: async () => null,
		clear: async () => {
			calls.push("clear");
			return cleared;
		},
	};
	return {
		calls,
		diagnostics,
		event: {
			locals: { studio: { diagnostics } },
			url: new URL("http://localhost/settings/diagnostics"),
		} as never,
	};
}
/** A `fail()` result as its status and data. */
const unwrap = (result: unknown) => {
	const { status, data } = result as { status: number; data: object };
	return { status, ...data };
};

describe("Settings › Diagnostics", () => {
	test("load reports the store's state and whether Clear can run", async () => {
		expect(await load(studio("available").event)).toMatchObject({
			state: "available",
			status: { word: "Recording", tone: "success", note: null },
			canClear: true,
		});
		expect(await load(studio("paused").event)).toMatchObject({
			state: "paused",
			canClear: true,
			status: { word: "Paused", tone: "stale", note: expect.stringContaining("Writes are paused") },
		});
		expect(await load(studio("unavailable").event)).toMatchObject({
			state: "unavailable",
			canClear: false,
			status: {
				word: "Unavailable",
				tone: "neutral",
				note: expect.stringContaining("Diagnostics could not be opened"),
			},
		});
	});

	test("Clear runs once and says so", async () => {
		const available = studio("available");
		expect(await actions.clear(available.event)).toEqual({ message: "Diagnostics cleared." });
		expect(available.calls).toEqual(["clear"]);
	});

	test("Clear right after a restart waits for the store to open", async () => {
		const opening = studio("available");
		// Until the store opens, it cannot clear.
		let opened = false;
		Object.assign(opening.diagnostics, {
			ready: Bun.sleep(1).then(() => {
				opened = true;
			}),
			canClear: () => opened,
		});
		expect(await actions.clear(opening.event)).toEqual({ message: "Diagnostics cleared." });
		expect(opening.calls).toEqual(["clear"]);
	});

	test("Clear is refused while diagnostics are unavailable, and a failed Clear says so", async () => {
		const unavailable = studio("unavailable");
		expect(unwrap(await actions.clear(unavailable.event))).toMatchObject({ status: 409 });
		expect(unavailable.calls).toEqual([]);
		const failed = studio("available", { cleared: false });
		expect(unwrap(await actions.clear(failed.event))).toMatchObject({ status: 503 });
	});
});
