import type { Diagnostics, NewEvent } from "../diagnostics";
import type { Refreshed } from "./catalog";

/** The model list is built once a day. */
const refreshMs = 24 * 60 * 60_000;

const catalogEvents: Record<Refreshed["result"], { level: "info" | "warning"; message: string }> = {
	updated: { level: "info", message: "Siluet has a newer model list." },
	unchanged: { level: "info", message: "The model list is up to date." },
	"needs-update": { level: "warning", message: "The newest model list needs a newer Siluet." },
	failed: { level: "warning", message: "Siluet could not check for a newer model list." },
};

/** Check even while locked. The launcher carries the last check across restarts. */
export function scheduleCatalog(
	refresh: () => Promise<Refreshed>,
	{
		now,
		checkedAt,
		onCheck,
	}: {
		now: () => number;
		checkedAt: number;
		onCheck?: (at: number) => void;
	},
) {
	let diagnostics: Pick<Diagnostics, "record"> | undefined;
	let latest: NewEvent | undefined;
	let running: Promise<void> | undefined;
	let stopped = false;

	async function check() {
		const outcome = await refresh();
		if (stopped) return;
		onCheck?.(now());
		const text = outcome.result === "failed" ? outcome.reason : undefined;
		const event = {
			...catalogEvents[outcome.result],
			type: "catalog.refresh",
			detail: { text },
		};
		if (diagnostics) diagnostics.record(event);
		else latest = event;
		timer = schedule(refreshMs);
	}

	function schedule(ms: number) {
		return setTimeout(() => {
			running = check();
			// Closing waits for this same promise and reports any failure.
			running.catch(() => {});
		}, ms).unref();
	}
	let timer = schedule(Math.min(refreshMs, Math.max(0, checkedAt + refreshMs - now())));

	return {
		/** Record just the last check from before the database opened. */
		recordWith(log: Pick<Diagnostics, "record">) {
			diagnostics = log;
			if (latest) log.record(latest);
			latest = undefined;
		},
		close() {
			stopped = true;
			clearTimeout(timer);
			return running;
		},
	};
}
