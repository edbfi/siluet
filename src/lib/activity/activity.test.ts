import { expect, test } from "bun:test";
import type { Activity, ActivityItem } from "../core/contract";
import type { JobState } from "../core/job";
import { isMoving, newResult, percent, stateTone, statusText } from "./activity";

const item = (state: JobState, more: Partial<ActivityItem> = {}): ActivityItem => ({
	job: "j",
	title: "Model",
	provider: "Provider",
	state,
	details: "1",
	...more,
});

test("an upload shows its bytes, a running job the provider's own figure", () => {
	const upload = { sent: 999, total: 1000 };
	expect(statusText(item("uploading", { upload, progress: 5 }))).toBe("Uploading 99%");
	expect(statusText(item("running", { upload, progress: 40.6 }))).toBe("Running 40%");
	expect(statusText(item("running"))).toBe("Running");
	expect(percent(item("running", { progress: 250 }))).toBe(100);
	expect(percent(item("uploading", { upload: { sent: 0, total: 0 } }))).toBeNull();
});

test("a paused job waits for the owner, whatever it was doing", () => {
	const paused = item("uploading", { paused: true, upload: { sent: 1, total: 2 } });
	expect([isMoving(paused), statusText(paused), stateTone(paused)]).toEqual([
		false,
		"Paused",
		"warning",
	]);
	const lost = item("not-saved", { paused: true });
	expect([isMoving(lost), statusText(lost)]).toEqual([false, "Not saved"]);
});

test("a job that waits for the owner is not moving and shows no figure", () => {
	for (const state of ["needs-input", "failed", "uncertain", "not-sent", "done"] as const) {
		expect(isMoving(item(state))).toBe(false);
		expect(statusText(item(state, { progress: 40 }))).not.toContain("%");
	}
});

test("only a newly saved result offers a job, until seen or removed", () => {
	const empty: Activity = {
		items: [],
		more: 0,
		charging: [],
		files: "",
		catalog: "",
		deletion: "",
	};
	const old = { ...empty, latest: { seq: 4, job: "old" } };
	const next = { ...empty, latest: { seq: 7, job: "new" } };
	expect(newResult(undefined, old)).toBeUndefined();
	expect(newResult(empty, old)).toBe("old");
	expect(newResult(old, next)).toBe("new");
	expect(newResult(next, next, "new")).toBe("new");
	expect(newResult(next, next)).toBeUndefined();
	expect(newResult(next, old, "new")).toBeUndefined();
	expect(newResult(next, { ...next, latest: { seq: 7, job: null } }, "new")).toBeUndefined();
});
