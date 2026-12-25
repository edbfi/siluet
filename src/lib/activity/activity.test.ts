import { expect, test } from "bun:test";
import type { JobState } from "../core/job";
import { type ActivityItem, isMoving, percent, statusText } from "./activity";

const item = (state: JobState, more: Partial<ActivityItem> = {}): ActivityItem => ({
	job: "j",
	title: "Model",
	provider: "Provider",
	state,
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

test("a job that waits for the owner is not moving and shows no figure", () => {
	for (const state of ["needs-input", "failed", "uncertain", "not-sent", "done"] as const) {
		expect(isMoving(item(state))).toBe(false);
		expect(statusText(item(state, { progress: 40 }))).not.toContain("%");
	}
});
