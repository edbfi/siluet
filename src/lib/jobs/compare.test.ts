import { expect, test } from "bun:test";
import { counterpart, previewJobs } from "./compare.ts";

/** Newest first, as Recent jobs shows them. */
const result = (
	id: string,
	job: string,
	send: string,
	promptLine?: string,
	type = "image/png",
) => ({
	job: { job, batch: { id: send, position: 1, jobs: 1 }, promptLine },
	item: { id, name: id, type },
});
type Result = ReturnType<typeof result>;
const pick = (results: Result[], id: string) => {
	const current = results.find(({ item }) => item.id === id);
	return current && counterpart(results, current)?.item.id;
};

test("a full new batch keeps both sides of a comparison without holding on to deleted files", () => {
	const batch = Array.from({ length: 20 }, () => ({ files: [] }));
	const job = (id: string) => ({ files: [result(id, id, id).item] });
	const held = [job("selected"), job("pinned")];
	const recent = [...batch, ...held];
	expect(previewJobs(recent)).toHaveLength(12);
	expect(previewJobs(recent, "selected", "pinned")).toEqual([...batch.slice(0, 12), ...held]);
	expect(previewJobs(recent, "selected", "deleted")).toEqual([
		...batch.slice(0, 12),
		...held.slice(0, 1),
	]);
});

test("Compare prefers the same job, then the same Send, then the same prompt, then the nearest", () => {
	const current = result("current", "1", "s1", "Harbor");
	const near = result("near", "2", "s2", "Forest");
	const prompt = result("prompt", "3", "s3", "Harbor");
	const send = result("send", "4", "s1", "Harbor");
	const clip = result("clip", "1", "s1", "Harbor", "video/webm");
	const own = result("own", "1", "s1", "Harbor");
	expect(pick([current, near, prompt, send, clip, own], "current")).toBe("own");
	expect(pick([current, near, prompt, send, clip], "current")).toBe("send");
	expect(pick([current, near, prompt, clip], "current")).toBe("prompt");
	expect(pick([current, near, clip], "current")).toBe("near");
	expect(pick([current, clip], "current")).toBeUndefined();
});

test("jobs without a saved prompt are not alike, and the older of two neighbors is chosen", () => {
	const results = ["a", "b", "c", "d"].map((id) => result(id, id, id));
	expect(pick(results, "b")).toBe("c");
	expect(pick(results, "d")).toBe("c");
	const named = result("named", "5", "s5", "Harbor");
	const [a = named, b = named] = results;
	expect(pick([a, named, b], "a")).toBe("named");
});
