// G15: a composer's shape field follows reference 1 or the starting frame, and the creator's
// choice wins, through the follower both composers share.
import "../runes.fixture.ts";
import { afterEach, expect, test } from "bun:test";
import type { Shape } from "#lib/shared/media-catalog/ratio-match.ts";

const { followed } = await import("./ratio-follower.fixture.svelte.ts");

const values = ["1:1", "2:3", "3:2", "4:3", "3:4", "21:9"];
const closest = (shape: Shape) => {
	const ratio = shape.width / shape.height;
	const value = values.reduce((best, next) => {
		const gap = (v: string) => {
			const [p, q] = v.split(":").map(Number);
			return Math.abs(Math.log(ratio / (p / q)));
		};
		return gap(next) < gap(best) ? next : best;
	});
	return { value, matched: true };
};
const file = (name: string, shape: Shape | null, failed = false) => ({
	kind: "file" as const,
	file: name,
	shape,
	failed,
});
const landscape = { width: 3000, height: 2000 };
const portrait = { width: 2000, height: 3000 };

let made: { cleanup: () => void }[] = [];
afterEach(() => {
	for (const each of made) each.cleanup();
	made = [];
});
const follow = async (options: Parameters<typeof followed>[0]) => {
	const it = await followed(options);
	made.push(it);
	return it;
};

test("a known shape matches a field that is not chosen, and announces the change", async () => {
	const it = await follow({ preselect: "1:1", target: closest });
	await it.input(file("a", null));
	expect([it.state.value, it.state.source]).toEqual(["1:1", "default"]);
	await it.input(file("a", landscape));
	expect([it.state.value, it.state.source]).toEqual(["3:2", "matched"]);
	expect(it.state.status).toBe(
		"Size 3:2, the closest this model offers to reference 1 (3000 × 2000).",
	);
	// A known shape whose closest value is the preselect still makes the field matched, unannounced.
	const square = await follow({ preselect: "1:1", target: closest });
	await square.input(file("b", { width: 50, height: 50 }));
	expect([square.state.value, square.state.source, square.state.status]).toEqual([
		"1:1",
		"matched",
		"",
	]);
});

test("a matched value stays while its file stages again or expires, and returns to the preselect otherwise", async () => {
	const it = await follow({ preselect: "1:1", target: closest });
	await it.input(file("a", landscape));
	// Unavailable, suspended or expired: the same file has no shape for a while.
	await it.input(file("a", null));
	await it.input(file("a", null, true));
	expect([it.state.value, it.state.source]).toEqual(["3:2", "matched"]);
	await it.input(file("a", landscape));
	// A replacement staging keeps it; the replacement failing reverts.
	await it.input(file("b", null));
	expect(it.state.value).toBe("3:2");
	await it.input(file("b", null, true));
	expect([it.state.value, it.state.source]).toEqual(["1:1", "default"]);
	// Another file at position 1 matches again; removing it, or a link first, reverts.
	await it.input(file("c", portrait));
	expect(it.state.value).toBe("2:3");
	await it.input({ kind: "empty" });
	expect([it.state.value, it.state.source]).toEqual(["1:1", "default"]);
	await it.input(file("c", portrait));
	await it.input({ kind: "link" });
	expect([it.state.value, it.state.source]).toEqual(["1:1", "default"]);
});

test("the creator's choice sticks, and a new shape offers Match, which clears the offer", async () => {
	const it = await follow({ preselect: "1:1", target: closest });
	await it.input(file("a", landscape));
	it.follower.pick();
	it.state.value = "1:1";
	expect(it.state.source).toBe("chosen");
	// The file the creator chose against offers nothing.
	expect(it.follower.notice).toBeNull();
	await it.input(file("b", portrait));
	expect(it.state.value).toBe("1:1");
	expect(it.follower.notice).toEqual({
		text: "You chose 1:1. Reference 1 is 2000 × 3000 (2:3).",
		button: "Use 2:3, closest to 2000 × 3000",
	});
	it.follower.match();
	expect([it.state.value, it.state.source]).toEqual(["2:3", "matched"]);
	expect(it.follower.notice).toBeNull();
	expect(it.state.status).toBe(
		"Size 2:3, the closest this model offers to reference 1 (2000 × 3000).",
	);
	// A link never reverts a chosen value, and offers nothing.
	it.follower.pick();
	it.state.value = "21:9";
	await it.input({ kind: "link" });
	expect([it.state.value, it.state.source, it.follower.notice]).toEqual(["21:9", "chosen", null]);
});

test("the same shape in a new file offers Match again", async () => {
	const it = await follow({ preselect: "1:1", target: closest });
	await it.input(file("a", landscape));
	it.follower.pick();
	it.state.value = "1:1";
	await it.input(file("b", portrait));
	await it.input(file("c", landscape));
	expect(it.follower.notice?.button).toBe("Use 3:2, closest to 3000 × 2000");
});

test("Match is hidden when the chosen value is already the match", async () => {
	const it = await follow({ preselect: "1:1", target: closest });
	it.follower.pick();
	it.state.value = "3:2";
	await it.input(file("a", landscape));
	expect(it.follower.notice).toBeNull();
});

test("a follow row's Match names its follow value: auto, or Model default where size is left out", async () => {
	const auto = await follow({
		preselect: "auto",
		target: () => ({ value: "auto", matched: true }),
		follows: (value) => value === "auto",
	});
	auto.follower.pick();
	auto.state.value = "1:1";
	await auto.input(file("a", portrait));
	expect(auto.follower.notice?.button).toBe("Use auto, which follows reference 1");
	const omit = await follow({
		preselect: undefined,
		target: () => ({ value: undefined, matched: true }),
		follows: (value) => value === undefined,
	});
	omit.follower.pick();
	omit.state.value = "1:1";
	await omit.input(file("a", portrait));
	expect(omit.follower.notice?.button).toBe("Use Model default, which follows reference 1");
	omit.follower.match();
	expect(omit.state.value).toBeUndefined();
	expect(omit.state.source).toBe("matched");
	expect(omit.state.status).toBe("Size left out: the model default follows reference 1.");
});

test("where matching is skipped the value returns to the verified ratio and the source stays", async () => {
	const it = await follow({ preselect: "1:1", target: () => ({ value: "1:1", matched: false }) });
	it.state.value = "3:2";
	await it.input(file("a", landscape));
	expect([it.state.value, it.state.source]).toEqual(["1:1", "default"]);
	// Another choice that leaves the skipped tier matches again.
	const leaving = await follow({ preselect: "1:1", target: closest });
	await leaving.input(file("a", landscape));
	leaving.state.source = "default";
	expect(leaving.follower.matching).toEqual({ shape: landscape });
	leaving.follower.rematched();
	expect(leaving.state.source as string).toBe("matched");
	leaving.follower.pick();
	expect(leaving.follower.matching).toBeNull();
});

test("a field the creator did not choose follows other choices while its shape is unknown", async () => {
	// Back to verified needs no shape: a link, or a file staging, failed or unavailable.
	const it = await follow({ preselect: "1:1", target: closest });
	await it.input({ kind: "link" });
	expect(it.follower.matching).toEqual({ shape: null });
	await it.input(file("a", null));
	expect(it.follower.matching).toEqual({ shape: null });
	it.follower.pick();
	expect(it.follower.matching).toBeNull();
});

test("a re-match after another choice is announced as a match; a skipped one is not", async () => {
	const it = await follow({ preselect: "1:1", target: closest });
	await it.input(file("a", landscape));
	// The composer has set the re-matched value; the follower words it.
	it.state.value = "4:3";
	expect(it.follower.rematched()).toBe(
		"Size 4:3, the closest this model offers to reference 1 (3000 × 2000).",
	);
	const skipped = await follow({
		preselect: "1:1",
		target: () => ({ value: "1:1", matched: false }),
	});
	await skipped.input(file("a", landscape));
	expect(skipped.follower.rematched()).toBeNull();
	// An unknown shape has nothing to announce as a match.
	const unknown = await follow({ preselect: "1:1", target: closest });
	await unknown.input({ kind: "link" });
	expect(unknown.follower.rematched()).toBeNull();
});

test("a new file whose match leaves the value unchanged clears the last file's announcement", async () => {
	const it = await follow({ preselect: "1:1", target: closest });
	await it.input(file("a", landscape));
	expect(it.state.status).toBe(
		"Size 3:2, the closest this model offers to reference 1 (3000 × 2000).",
	);
	await it.input(file("b", { width: 3300, height: 2200 }));
	expect([it.state.value, it.state.status]).toEqual(["3:2", ""]);
	// The same file staging again keeps whatever the status says.
	it.state.status = "Something else.";
	await it.input(file("b", null));
	await it.input(file("b", { width: 3300, height: 2200 }));
	expect(it.state.status).toBe("Something else.");
});
