import "../runes.fixture.ts";
import { expect, mock, spyOn, test } from "bun:test";
import { get } from "svelte/store";
import { queueIntent } from "#lib/shared/activity/queue-intent.ts";

const { StudioComposer } = await import("./composer.svelte.ts");

function setup() {
	const updates: object[] = [];
	const composer = new StudioComposer(async (body) => {
		updates.push(body);
		return true;
	});
	composer.sync("A");
	const first = composer.review(["a", "a", "b"]);
	const provisional = {
		token: "before",
		deadline: Date.now() + 60_000,
		unresolved: [],
		provisional: true as const,
	};
	const flags = { acceptUploadCost: true, acceptUnknown: true };
	return { composer, updates, first, provisional, flags };
}
test("every edit after Review advances the same composer through undo and close", () => {
	const { composer, first, updates } = setup();
	expect(first.attachments).toEqual(["a", "a", "b"]);
	expect(updates).toHaveLength(0);
	composer.sync("B");
	composer.sync("A");
	composer.sync("A");
	const next = composer.review(first.attachments);
	expect(next).toEqual({ ...first, revision: first.revision + 2 });
	composer.close();
	expect(updates).toEqual(
		[1, 2, 2].map((n, i) => ({
			composer: first.composer,
			revision: first.revision + n,
			...(i === 2 && { close: true }),
		})),
	);
	expect(composer.review([]).composer).not.toBe(next.composer);
});
test("Retry confirms only newer edits and stops waiting if session renewal stalls", async () => {
	const notify = mock(() => new Promise<boolean>(() => {}));
	const composer = new StudioComposer(notify);
	const batch = composer.review([]);
	expect(await composer.confirmEdits(batch)).toBe(true);
	expect(notify).not.toHaveBeenCalled();

	composer.changed();
	const deadline = new AbortController();
	const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
	try {
		const confirmation = composer.confirmEdits(batch);
		expect(timeout).toHaveBeenCalledWith(5000);
		expect(notify).toHaveBeenLastCalledWith(
			{ composer: batch.composer, revision: composer.revision },
			deadline.signal,
		);
		deadline.abort();
		expect(await confirmation).toBe(false);
	} finally {
		timeout.mockRestore();
	}
});

test("one explicit final Review consumes the pending token and exactly the accepted flags once", async () => {
	const { composer, provisional, flags } = setup();
	composer.wait(provisional, flags, "Example");
	expect(get(queueIntent)?.name).toBe("Example");
	const reviewed = Promise.withResolvers<boolean>();
	const ready = composer.finish(() => reviewed.promise);
	expect(await composer.finish(async () => true)).toBeUndefined();
	reviewed.resolve(true);
	expect(await ready).toEqual({ ...flags, whenReady: "before" });
	expect(get(queueIntent)).toBeNull();
	expect(await composer.finish(async () => true)).toBeUndefined();
});
test("a refusal or a review-only intent never authorizes Queue", async () => {
	const { composer, provisional, flags } = setup();
	composer.wait(provisional, flags, "Example");
	expect(await composer.finish(async () => false)).toBeUndefined();
	composer.wait({ ...provisional, unresolved: ["price"] }, null, "Example");
	expect(get(queueIntent)).toBeNull();
	let reviews = 0;
	expect(
		await composer.finish(async () => {
			reviews++;
			return true;
		}),
	).toBeUndefined();
	expect(reviews).toBe(1);
	expect(composer.waiting).toBe(false);
});
test.each(["edit", "close", "cancel", "failure", "key", "expiry"])(
	"%s cancels even during the last Review",
	async (reason) => {
		const { composer, provisional, flags } = setup();
		composer.wait(provisional, flags, "Example");
		const reviewed = Promise.withResolvers<boolean>();
		const ready = composer.finish(() => reviewed.promise);
		if (reason === "edit") composer.sync("B");
		if (reason === "close") composer.close();
		if (reason === "cancel") get(queueIntent)?.cancel();
		if (reason === "failure") composer.cancel("Preparation failed.");
		if (reason === "key") composer.changed();
		if (reason === "expiry") composer.expire(provisional.deadline);
		reviewed.resolve(true);
		expect(await ready).toBeUndefined();
		expect(get(queueIntent)).toBeNull();
		expect(composer.waiting).toBe(false);
	},
);

test("preparation completion keeps revision, renewal cancels the intent, matching bytes restore the prediction", () => {
	const { composer, provisional, flags } = setup();
	composer.sync("A", { generation: "first", bytes: "original" });
	composer.claimed("job-1", composer.target({ position: 1, terms: { batch: "batch" } }));
	composer.wait(provisional, flags, "Example");
	const before = composer.revision;
	composer.sync("A", { generation: "second", bytes: "" });
	expect(composer.waiting).toBe(false);
	expect(composer.unchanged).toBe(false);
	expect(composer.revision).toBe(before + 1);
	composer.sync("A", { generation: "second", bytes: "original" });
	expect(composer.unchanged).toBe(true);
	expect(composer.revision).toBe(before + 1);
	expect(composer.nextPosition).toBe(2);
	composer.sync("A", { generation: "second", bytes: "different" });
	expect(composer.unchanged).toBe(false);
	composer.sync("B", { generation: "second", bytes: "original" });
	expect(composer.unchanged).toBe(false);
	composer.sync("A", { generation: "second", bytes: "original" });
	expect(composer.unchanged).toBe(true);
	composer.keyChanged();
	expect(composer.unchanged).toBe(false);
});

test("matching a ratio preserves pending Review and choosing the same value preserves only the batch", () => {
	const { composer, provisional, flags } = setup();
	const before = composer.revision;
	composer.wait(provisional, flags, "Example");
	composer.sync("16:9", { reviewKey: "A" });
	expect(composer.revision).toBe(before);
	expect(composer.waiting).toBe(true);
	composer.claimed("job-1", composer.target({ position: 1, terms: { batch: "batch" } }));
	composer.sync("16:9");
	expect(composer.waiting).toBe(false);
	expect(composer.previewRequest).toMatchObject({ preview: "batch", revision: before + 1 });
	composer.sync("9:16");
	expect(composer.previewRequest).toBeUndefined();
	composer.sync("16:9");
	expect(composer.previewRequest).toMatchObject({ preview: "batch", revision: before + 3 });
});

test("only an unchanged claim can preview, and late answers cannot follow edits, undo or close", () => {
	const { composer, first, updates } = setup();
	const batch = crypto.randomUUID();
	const claim = composer.target({ position: 1, terms: { batch } });
	composer.sync("B");
	composer.claimed("a", claim);
	expect(composer.previewRequest).toBeUndefined();
	composer.sync("A");
	const request = composer.previewRequest;
	expect(request).toEqual({
		composer: first.composer,
		revision: first.revision + 2,
		preview: batch,
	});
	if (!request) throw new Error();
	const preview = {
		position: 3,
		slots: [{ position: 1, copy: 1, transfer: "share" as const }],
		status: ["in-progress" as const],
	};
	composer.showPreview(request, preview);
	expect(composer.preview).toEqual(preview);
	expect(composer.waiting).toBe(false);
	expect(updates).toHaveLength(2);
	composer.sync("B");
	composer.sync("A");
	composer.showPreview(request, preview);
	expect(composer.preview).toBeUndefined();
	const undo = composer.previewRequest;
	if (!undo) throw new Error();
	composer.showPreview(undo, null);
	expect(composer.previewRequest).toBeUndefined();
	composer.close();
	composer.showPreview(undo, preview);
	expect(composer.preview).toBeUndefined();
});
