import { expect, test } from "bun:test";
import { createUploadProgress } from "./upload-progress";

test("an entry follows one file's bytes, turns to confirming once its body is produced, and clears", () => {
	const progress = createUploadProgress();
	expect(progress.read("job")).toBeUndefined();
	const sink = progress.start("job", { position: 2, total: 300 });
	expect(progress.read("job")).toEqual({
		position: 2,
		sent: 0,
		total: 300,
		attempt: 1,
		wait: null,
		waitUntil: null,
		confirming: false,
	});
	sink.onSent?.(120);
	expect(progress.read("job")).toMatchObject({ sent: 120, confirming: false });
	sink.onSent?.(300);
	sink.onProduced?.();
	expect(progress.read("job")).toMatchObject({ sent: 300, total: 300, confirming: true });
	// The next file replaces the entry, and a stale sink no longer writes to it.
	progress.start("job", { position: 3, total: 50 });
	sink.onSent?.(10);
	sink.onProduced?.();
	expect(progress.read("job")).toMatchObject({
		position: 3,
		sent: 0,
		total: 50,
		confirming: false,
	});
	progress.clear("job");
	expect(progress.read("job")).toBeUndefined();
	sink.onSent?.(1);
	expect(progress.read("job")).toBeUndefined();
});

test("entries are per job, never past the total, and hold only numbers and phases", () => {
	const progress = createUploadProgress();
	const a = progress.start("a", { position: 1, total: 10 });
	progress.start("b", { position: 4, total: 20 });
	a.onSent?.(25);
	expect(progress.read("a")?.sent).toBe(10);
	expect(progress.read("b")?.sent).toBe(0);
	for (const value of Object.values(progress.read("a") ?? {}))
		expect(["number", "boolean"].includes(typeof value) || value === null).toBeTrue();
	// A read is a copy: changing it never reaches the map.
	const copy = progress.read("a");
	if (copy) Object.assign(copy, { sent: 0 });
	expect(progress.read("a")?.sent).toBe(10);
});
