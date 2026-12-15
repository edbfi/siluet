import { expect, test } from "bun:test";
import { klingSeriesSave, klingSetKey } from "../../../shared/gallery/kling-image-set";
import { slotLabel } from "../../../shared/image-studio/references";
import { createDraftBatches, type DraftScope } from "./draft-batches";
import type { ResolvedDraft } from "./draft-identity";

const scope = { owner: "owner", session: "session", composer: "studio", revision: 1 };
const text: ResolvedDraft = {
	provider: "toapis",
	credentialRevision: 7,
	model: "model",
	route: "POST /submit",
	operation: "text",
	contract: "contract",
	prompt: "prompt",
	options: {},
	cleaning: { enabled: true, revision: 1 },
	slots: [],
};
const link = { kind: "url", role: "guide", url: "https://example.net/?signed=secret" } as const;
const links = { ...text, slots: [link] };

function fixture(limit = 8) {
	let now = 100;
	const batches = createDraftBatches(limit, () => now);
	function review(draft: ResolvedDraft, at: DraftScope = scope) {
		const result = batches.review(at, draft);
		if (typeof result === "string") throw new Error(result);
		return result;
	}
	function prepare(
		job: string,
		draft: ResolvedDraft,
		at: DraftScope = scope,
		terms = review(draft, at).terms,
	) {
		const result = batches.prepare(at, draft, terms, job, true);
		if (typeof result === "string") throw new Error(result);
		return result;
	}
	return {
		batches,
		review,
		prepare,
		advance: (ms: number) => {
			now += ms;
		},
	};
}

test("a newer authenticated edit invalidates unused Review even after undo", () => {
	const { batches, review, prepare } = fixture();
	const plan = review(text);
	expect(plan.terms.slots).toEqual([]);
	prepare("a", text).commit();
	expect(batches.observe({ ...scope, revision: 2 })).toBe("ok");
	expect(batches.prepare(scope, text, plan.terms, "stale")).toBe("changed");
	expect(batches.review(scope, text)).toBe("changed");
	const undo = { ...scope, revision: 3 };
	expect(review(text, undo).terms.batch).toBe(plan.terms.batch);
	expect(batches.prepare(undo, text, plan.terms, "stale")).toBe("changed");
	prepare("b", text, undo).commit();
	expect(review(text, undo).position).toBe(3);
});

test("only a committed change closes the previous batch, including for URL-only jobs", () => {
	const { batches, review, prepare } = fixture();
	const original = review(text).terms.batch;
	prepare("a", text).commit();
	const edited = { ...scope, revision: 2 };
	const proposed = review(links, edited);
	expect(proposed.terms.batch).not.toBe(original);
	expect(proposed.terms.slots).toEqual([]);
	const refused = prepare("refused", links, edited);
	refused.abort();
	expect(() => refused.commit()).toThrow();
	const undo = { ...scope, revision: 3 };
	expect(review(text, undo).terms.batch).toBe(original);
	expect(review(text, undo).position).toBe(2);
	const changed = { ...scope, revision: 4 };
	const plan = review(links, changed);
	prepare("b", links, changed).commit();
	expect(batches.preview(changed, original)).toBeNull();
	expect(batches.preview(changed, plan.terms.batch)).toEqual({
		position: 2,
		slots: [],
		status: [],
	});
	expect(review(links, changed).terms.batch).toBe(plan.terms.batch);
	expect(batches.prepare(changed, text, plan.terms, "wrong")).toBe("changed");
	expect(review(text, { ...scope, revision: 5 }).terms.batch).not.toBe(original);
});

test("isolate owner, session and composer and invalidate targets on close or restart", () => {
	const { batches, review, prepare } = fixture();
	const original = review(text).terms;
	prepare("a", text).commit();
	for (const at of [
		{ ...scope, owner: "other" },
		{ ...scope, session: "other" },
		{ ...scope, composer: "other" },
	]) {
		expect(review(text, at).terms.batch).not.toBe(original.batch);
		expect(batches.prepare(at, text, original, "wrong")).toBe("changed");
	}
	batches.close(scope);
	expect(batches.prepare(scope, text, original, "closed")).toBe("changed");
	const reopened = review(text).terms;
	expect(reopened.batch).not.toBe(original.batch);
	expect(fixture().batches.prepare(scope, text, reopened, "restart")).toBe("changed");
	batches.retireSessions(new Set([scope.session]));
	expect(review(text).terms.batch).not.toBe(reopened.batch);
});

test("refuse overflow without forgetting an open draft or rolling its membership over", () => {
	const { batches, review, prepare } = fixture(1);
	const initial = review(text).terms;
	for (let n = 1; n <= 23; n++) {
		const job = String(n);
		const member = prepare(job, text);
		expect(member.position).toBe(n);
		member.commit();
		batches.release(job);
	}
	const other = { ...scope, composer: "other" };
	expect(batches.review(other, text)).toBe("busy");
	expect(review(text).terms).toEqual(initial);
	expect(review(text).position).toBe(24);
	batches.close(scope);
	expect(review(text, other).position).toBe(1);
});

const file = {
	kind: "file",
	role: "start",
	attachment: "attachment",
	stage: {
		draft: "stage",
		handle: "handle",
		deadline: 120,
		digest: "a".repeat(64),
		size: 12,
		mime: "image/png",
		transform: "none",
	},
	mode: { revision: 1, rotated: false, width: 10, height: 20 },
	profile: "still",
	uploadContract: "image",
} as const;
const edit = { ...text, slots: [link, file, { ...file, role: "end" }] };
const hosted = { kind: "ready", url: "https://example.net/private" } as const;

test("concurrent first Reviews converge, keep per-slot authority and reserve only once", () => {
	const { batches, review, prepare } = fixture();
	const one = review(edit);
	const two = review(edit);
	const batch = one.terms.batch;
	expect(batch).toMatch(/^[a-f0-9-]{36}$/);
	expect(two).toEqual(one);
	expect(one.terms.slots).toEqual([
		{ position: 2, copy: 1, transfer: "first" },
		{ position: 3, copy: 1, transfer: "first" },
	]);
	const a = prepare("a", edit, scope, one.terms);
	const key = { batch, file: 2, copy: 1 };
	expect(a.reservations).toEqual([key]);
	expect(a.assignments).toEqual([
		{ position: 2, file: 2, copy: 1, transfer: "first" },
		{ position: 3, file: 2, copy: 1, transfer: "first" },
	]);
	a.commit();
	const share = review(edit);
	expect(share.terms.slots.map((slot) => slot.transfer)).toEqual(["share", "share"]);
	expect(share.status).toEqual(["in-progress", "in-progress"]);
	expect(batches.store(key, "a", hosted)).toBe(true);
	const stored = review(edit);
	expect(stored.status).toEqual(["no-expiry", "no-expiry"]);
	expect(stored.terms).toEqual(share.terms);
	expect(JSON.stringify(stored)).not.toContain("example.net");
	for (const [job, plan] of [
		["b", two],
		["c", share],
	] as const) {
		const next = prepare(job, edit, scope, plan.terms);
		expect(next.reservations).toEqual([]);
		next.commit();
		expect(batches.read(job, key)).toEqual(hosted);
	}
	expect(review(edit).position).toBe(4);
	const mixed = [share.terms.slots[0], one.terms.slots[1]];
	expect(batches.prepare(scope, edit, { ...one.terms, slots: mixed }, "mixed", true)).toBe(
		"changed",
	);
});

test("a failed reservation transaction leaves no copy, position or authority", () => {
	const { batches, review, prepare } = fixture();
	const a = prepare("a", edit);
	a.abort();
	expect(batches.store(a.reservations[0], "a", hosted)).toBe(false);
	expect(review(edit).position).toBe(1);
	expect(prepare("b", edit).reservations).toEqual(a.reservations);
});

test("no local cutoff for missing ToAPIs expiry, even after re-preparation and release", () => {
	const { batches, review, prepare, advance } = fixture();
	const a = prepare("a", edit);
	a.commit();
	const [key] = a.reservations;
	batches.store(key, "a", hosted);
	batches.release("a");
	advance(40 * 24 * 3_600_000);
	const fresh = { ...file, stage: { ...file.stage, handle: "renewed", deadline: 9e9 } };
	const renewed = { ...text, slots: [link, fresh, { ...fresh, role: "end" }] };
	const plan = review(renewed);
	expect(plan.terms.batch).toBe(key.batch);
	expect(plan.status).toEqual(["no-expiry", "no-expiry"]);
	const b = prepare("b", renewed);
	expect(b.reservations).toEqual([]);
	b.commit();
	expect(batches.read("b", key)).toEqual(hosted);
	expect(batches.read("a", key)).toBeNull();
});

test("explicit deadlines are exclusive at Queue and handoff, even after an hour", () => {
	for (const provider of ["poyo", "toapis"] as const) {
		const { batches, review, prepare, advance } = fixture();
		const draft = { ...edit, provider };
		const a = prepare("a", draft);
		a.commit();
		const [key] = a.reservations;
		const receipt = { ...hosted, expiresAt: 7_200_100 };
		batches.store(key, "a", receipt);
		advance(7_199_999);
		const plan = review(draft);
		expect(plan.status).toEqual(["stored", "stored"]);
		const b = prepare("b", draft);
		b.commit();
		expect(batches.read("b", key)).toEqual(receipt);
		advance(1);
		expect(batches.prepare(scope, draft, plan.terms, "late")).toBe("changed");
		expect(batches.read("b", key)).toBeNull();
		expect(review(draft).terms.slots[0]).toEqual({ position: 2, copy: 2, transfer: "expired" });
	}
});

test("a first-use-only receipt belongs to the actual initiator through replacement and close", () => {
	for (const [provider, receipt] of [
		["poyo", hosted],
		["poyo", { ...hosted, invalidExpiry: true }],
		["toapis", { ...hosted, invalidExpiry: true }],
	] as const) {
		const { batches, review, prepare } = fixture();
		const draft = { ...edit, provider };
		const plan = review(draft);
		const a = prepare("a", draft);
		a.commit();
		const [key] = a.reservations;
		prepare("b", draft, scope, plan.terms).commit();
		const share = review(draft);
		prepare("c", draft).commit();
		expect(batches.store(key, "c", receipt)).toBe(false);
		expect(batches.store(key, "b", receipt)).toBe(true);
		expect(batches.preview(scope, key.batch)?.slots[0].transfer).toBe("first-use-only");
		expect(batches.read("a", key)).toBeNull();
		expect(batches.read("c", key)).toBeNull();
		expect(batches.prepare(scope, draft, share.terms, "late")).toBe("changed");
		expect(review(draft).terms.slots[0].transfer).toBe("first-use-only");
		const d = prepare("d", draft);
		d.commit();
		expect(d.reservations).toEqual([{ ...key, copy: 2 }]);
		expect(batches.read("d", key)).toBeNull();
		batches.retireSessions(new Set([scope.session]));
		expect(batches.read("b", key)).toEqual(receipt);
		batches.release("b");
		expect(batches.read("b", key)).toBeNull();
	}
});

test("replace only a retired copy, sign its reason and reject stale reuse and missing cost consent", () => {
	for (const reason of ["failed", "cancelled", "unreadable"] as const) {
		const { batches, review, prepare } = fixture();
		const draft = { ...edit, slots: [...edit.slots, { ...file, uploadContract: "other" }] };
		const a = prepare("a", draft);
		a.commit();
		const [old, good] = a.reservations;
		batches.store(good, "a", hosted);
		if (reason === "unreadable") batches.store(old, "a", hosted);
		const before = review(draft);
		prepare("waiter", draft).commit();
		batches.release("a");
		expect(batches.retire(old, reason)).toBe(true);
		expect(batches.preview(scope, old.batch)?.slots.map((slot) => slot.transfer)).toEqual([
			reason,
			reason,
			"share",
		]);
		expect(batches.read("waiter", old)).toBeNull();
		expect(batches.prepare(scope, draft, before.terms, "stale")).toBe("changed");
		const fresh = review(draft);
		expect(fresh.terms.slots.map(({ transfer }) => transfer)).toEqual([reason, reason, "share"]);
		expect(fresh.terms.requiresUploadConsent).toBe(true);
		expect(batches.prepare(scope, draft, fresh.terms, "declined", false)).toBe("changed");
		const replacement = prepare("next", draft);
		expect(replacement.reservations).toEqual([{ ...old, copy: 2 }]);
		replacement.commit();
		expect(batches.read("next", good)).toEqual(hosted);
		expect(batches.retire(old, reason)).toBe(false);
		expect(batches.store(old, "a", hosted)).toBe(false);
		expect(review(draft).terms.requiresUploadConsent).toBe(false);
	}
});

test("a different committed draft, credential change and shutdown close reuse without moving old assignments", () => {
	const { batches, review, prepare } = fixture();
	const a = prepare("a", edit);
	a.commit();
	const [key] = a.reservations;
	prepare("b", links, { ...scope, revision: 2 }).commit();
	expect(batches.store(key, "a", hosted)).toBe(true);
	const at = { ...scope, revision: 3 };
	expect(review(edit, at).terms.batch).not.toBe(key.batch);
	const c = prepare("c", edit, at);
	c.commit();
	const target = review(edit, at).terms;
	batches.closeOlderCredentials("toapis", 8);
	expect(batches.prepare(at, edit, target, "late")).toBe("changed");
	expect(review(edit, at).terms.batch).not.toBe(target.batch);
	expect(batches.read("a", key)).toEqual(hosted);
	batches.shutdown();
	expect(batches.read("a", key)).toBeNull();
	expect(batches.review(at, edit)).toBe("changed");
});

test("capacity bounds live dispatch independently of open drafts and total members", () => {
	const { batches, review, prepare } = fixture();
	for (let n = 1; n <= 20; n++) prepare(String(n), text).commit();
	const terms = review(text).terms;
	expect(batches.prepare(scope, text, terms, "next")).toBe("busy");
	batches.release("1");
	const next = prepare("next", text, scope, terms);
	expect(next.position).toBe(21);
	next.commit();
});

test("a newer authenticated Queue invalidates older unused terms even when its own claim fails", () => {
	const { batches, review } = fixture();
	const plan = review(text);
	expect(batches.prepare({ ...scope, revision: 2 }, text, plan.terms, "late")).toBe("changed");
	expect(batches.prepare(scope, text, plan.terms, "earlier")).toBe("changed");
});

test("do not publish or extend an expired receipt", () => {
	const { batches, review, prepare } = fixture();
	const claim = prepare("a", edit);
	claim.commit();
	const [key] = claim.reservations;
	expect(batches.store(key, "a", { ...hosted, expiresAt: 100 })).toBe(false);
	expect(batches.store(key, "a", { ...hosted, expiresAt: 200 })).toBe(false);
	expect(batches.read("a", key)).toBeNull();
	expect(review(edit).terms.slots[0].transfer).toBe("expired");
});

test("a verified failure after release retires only that numbered copy, even between two replacement claims", () => {
	const { batches, review, prepare } = fixture();
	const a = prepare("a", edit);
	a.commit();
	const [key] = a.reservations;
	batches.store(key, "a", hosted);
	batches.release("a");
	expect(batches.retire(key, "failed")).toBe(false);
	expect(batches.retire(key, "unreadable")).toBe(true);
	const first = review(edit);
	const second = review(edit);
	const b = prepare("b", edit, scope, first.terms);
	b.commit();
	const [next] = b.reservations;
	expect(batches.store(next, "b", hosted)).toBe(true);
	expect(batches.retire(key, "unreadable")).toBe(false);
	const c = prepare("c", edit, scope, second.terms);
	expect(c.reservations).toEqual([]);
	c.commit();
	expect(batches.read("c", next)).toEqual(hosted);
});

test("drop idle expired URLs even if the wall clock later steps back", async () => {
	const { batches, review, prepare, advance } = fixture();
	const a = prepare("a", edit);
	a.commit();
	batches.store(a.reservations[0], "a", { ...hosted, expiresAt: 101 });
	batches.release("a");
	advance(1);
	await Bun.sleep(10);
	advance(-1);
	expect(review(edit).terms.slots[0].transfer).toBe("expired");
	batches.shutdown();
});

test("the committed retirement wins if the idle expiry timer runs before publication", async () => {
	const { batches, review, prepare, advance } = fixture();
	const a = prepare("a", edit);
	a.commit();
	const [key] = a.reservations;
	batches.store(key, "a", { ...hosted, expiresAt: 101 });
	batches.release("a");
	advance(1);
	await Bun.sleep(10);
	advance(-1);
	expect(review(edit).terms.slots[0].transfer).toBe("expired");
	expect(batches.retire(key, "unreadable")).toBe(true);
	expect(review(edit).terms.slots[0].transfer).toBe("unreadable");
	batches.shutdown();
});

test("a provisional target authorizes only first transfers until exact Review resolves the files", () => {
	const { batches, review, prepare } = fixture();
	const proposed = batches.provisional(scope, edit);
	if (typeof proposed === "string") throw new Error(proposed);
	expect(proposed.existing).toBe(false);
	expect(proposed.terms.slots).toEqual(
		[2, 3].map((position) => ({ position, copy: 1, transfer: "first" })),
	);
	expect(batches.prepare(scope, edit, proposed.terms, "premature", true)).toBe("changed");
	const final = review(edit);
	expect(final.terms).toEqual(proposed.terms);
	const claim = prepare("job", edit);
	expect(claim.reservations).toHaveLength(1);
	claim.commit();
	const renewed = batches.provisional(scope, edit);
	expect(renewed).toMatchObject({ existing: true });
	expect(review(edit).terms.batch).toBe(final.terms.batch);
	const next = { ...edit, prompt: "new" };
	const another = batches.provisional(scope, next);
	if (typeof another === "string") throw new Error(another);
	expect(another.existing).toBe(false);
	expect(another.terms.batch).not.toBe(final.terms.batch);
	expect(review({ ...next, prompt: "different" }).terms.batch).not.toBe(another.terms.batch);
	expect(review(next, { ...scope, revision: 2 }).terms.batch).not.toBe(another.terms.batch);
});

test("preview follows the open batch without observing an edit or changing the next Review", () => {
	const { batches, review, prepare, advance } = fixture(1);
	const other = { ...scope, session: "other" };
	expect(batches.preview(other, "missing")).toBeNull();
	const draft = { ...edit, slots: [...edit.slots, { ...file, uploadContract: "other" }] };
	const a = prepare("a", draft);
	const [first, second] = a.reservations;
	const { batch } = first;
	expect(batches.preview(scope, batch)).toBeNull();
	a.commit();
	expect(batches.preview(other, batch)).toBeNull();
	expect(batches.preview(scope, "wrong")).toBeNull();
	expect(batches.preview(scope, batch)).toEqual({
		position: 2,
		slots: [2, 3, 4].map((position) => ({ position, copy: 1, transfer: "share" })),
		status: ["in-progress", "in-progress", "in-progress"],
	});
	batches.store(first, "a", { ...hosted, expiresAt: 200 });
	batches.store(second, "a", hosted);
	const observed = batches.preview({ ...scope, revision: 99 }, batch);
	expect(observed?.status).toEqual(["stored", "stored", "no-expiry"]);
	expect(observed?.expiresIn).toBe(100);
	const pending = review(links);
	advance(100);
	const expired = batches.preview(scope, batch);
	if (!expired) throw new Error("Missing preview");
	expect(expired).toEqual({
		position: 2,
		slots: [
			{ position: 2, copy: 2, transfer: "expired" },
			{ position: 3, copy: 2, transfer: "expired" },
			{ position: 4, copy: 1, transfer: "share" },
		],
		status: ["replace", "replace", "no-expiry"],
	});
	// Even the planner's clock check must leave the live copy intact.
	advance(-1);
	expect(batches.read("a", first)).toEqual({ ...hosted, expiresAt: 200 });
	expect(prepare("b", links, scope, pending.terms).position).toBe(1);
	const undo = { ...scope, revision: 2 };
	batches.observe(undo);
	expect(batches.preview(scope, batch)).toBeNull();
	advance(1);
	expect(batches.preview(undo, batch)).toEqual(expired);
	const signed = review(draft, undo);
	expect(signed.status).toEqual(expired.status);
	expect(signed.terms.slots).toEqual(expired.slots);
	expect(signed.terms.requiresUploadConsent).toBe(true);
	batches.close(undo);
	expect(batches.preview(undo, batch)).toBeNull();
});

test("a retired Mini receipt cannot return through a later replacement in the same batch", () => {
	const { batches, prepare, advance } = fixture();
	const mini = {
		...text,
		model: "seedance-2-mini",
		operation: "video-reference-to-video",
		route: "POST /v1/videos/generations",
		slots: [
			{ ...file, role: "reference_video", stage: { ...file.stage, mime: "video/mp4" as const } },
		],
	};
	const claim = (job: string) => {
		const member = prepare(job, mini);
		member.commit();
		return member.reservations[0];
	};
	const first = claim("a");
	expect(batches.store(first, "a", { ...hosted, expiresAt: 110 })).toBe(true);
	batches.release("a");
	advance(10);
	const failed = claim("b");
	expect(batches.retire(failed, "failed")).toBe(true);
	batches.release("b");
	const third = claim("c");
	expect(batches.store(third, "c", hosted)).toBe(false);
	expect(batches.read("c", third)).toBeNull();
	batches.release("c");
	batches.close(scope);
	const next = claim("d");
	expect(batches.store(next, "d", hosted)).toBe(true);
	batches.shutdown();
});

for (const operation of ["reference-image-edit", klingSetKey.operation])
	test(`one local attachment at 31 stays at 31 through provisional Review, reuse and expiry (${operation})`, () => {
		const { batches, review, prepare, advance } = fixture();
		const operationKey = { ...klingSetKey, operation };
		const sources = { references: 3, elementViews: [4, 4, 4, 4, 4, 4, 4] };
		const contract = JSON.stringify({
			v: 1,
			adapter: "poyo-image-v1",
			...(operation === klingSetKey.operation && { save: klingSeriesSave(2) }),
			operationKey,
			references: 31,
			sources,
		});
		const slots = Array.from({ length: 31 }, (_, i) => ({
			...(i === 30 ? file : { ...link, url: link.url + i }),
			role: slotLabel(i + 1, sources),
		}));
		const draft = { ...text, ...operationKey, contract, slots };
		const first = { position: 31, copy: 1, transfer: "first" } as const;
		expect(batches.provisional(scope, draft)).toMatchObject({ terms: { slots: [first] } });
		const plan = review(draft);
		expect(plan.terms.slots).toEqual([first]);
		const a = prepare("a", draft);
		expect(a.assignments).toEqual([{ ...first, file: 31 }]);
		a.commit();
		const key = { batch: plan.terms.batch, file: 31, copy: 1 };
		expect(batches.store(key, "a", { ...hosted, expiresAt: 200 })).toBeTrue();
		const shared = review(draft);
		expect(shared.terms.slots).toEqual([{ ...first, transfer: "share" }]);
		const b = prepare("b", draft);
		expect(b.reservations).toEqual([]);
		b.commit();
		advance(100);
		expect(batches.prepare(scope, draft, shared.terms, "stale")).toBe("changed");
		expect(review(draft).terms.slots).toEqual([{ position: 31, copy: 2, transfer: "expired" }]);
		for (const bad of [
			{ ...draft, contract: null },
			{ ...draft, route: "other" },
			{ ...draft, slots: slots.with(30, file) },
			{ ...draft, slots: slots.map((slot, i) => (i < 10 ? { ...file, role: slot.role } : slot)) },
		]) {
			expect(batches.provisional(scope, bad)).toBe("changed");
			expect(batches.review(scope, bad)).toBe("changed");
		}
	});
