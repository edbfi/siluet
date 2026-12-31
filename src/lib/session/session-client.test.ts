import { expect, spyOn, test } from "bun:test";
import { toBase64Url } from "../core/key-message";
import type { BrowserKey, StoredKey } from "./key-store";
import { createSessionClient } from "./session-client";

// Unread-codes and Security settlement rules, against a fake studio.
const origin = "http://127.0.0.1:4000";
const page = { href: `${origin}/settings/security?offer`, pathname: "/settings/security" };
Object.assign(globalThis, {
	location: {
		origin,
		get href() {
			return page.href;
		},
		get pathname() {
			return page.pathname;
		},
	},
	document: { visibilityState: "visible" },
	localStorage: { setItem() {}, getItem: () => null },
});
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
	"sign",
	"verify",
]);
const key: BrowserKey = {
	key: pair.privateKey,
	spki: toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey))),
};

type Answer = { status: number; body?: unknown };
const asAnswer = (answer: number | Answer) =>
	typeof answer === "number" ? { status: answer } : answer;
function harness() {
	const resumes: (Answer | Promise<Answer>)[] = [];
	/** Answers to `GET /owner/session`; without one it finds no session ID. */
	const checks: Promise<Answer>[] = [];
	const navigations: string[] = [];
	/** What the next reads of the store find; without one they find `key`. */
	const reads: (StoredKey | Promise<StoredKey>)[] = [];
	const requests: string[] = [];
	/** Answers to `/healthz`; without one the studio is there. */
	const health: (number | Answer)[] = [];
	const outs: Answer[] = [];
	const forgotten: string[] = [];
	/** Paths whose answer the client has read. What follows the read runs without a timer. */
	const answered: string[] = [];
	const native = (async (input: RequestInfo | URL) => {
		const path = new URL(String(input), origin).pathname;
		requests.push(path);
		const answer = await (path === "/owner/challenge"
			? { status: 200, body: { nonce: "n" } }
			: path === "/owner/resume"
				? (resumes.shift() ?? { status: 500 })
				: path === "/owner/session"
					? (checks.shift() ?? { status: 200, body: {} })
					: path === "/healthz"
						? asAnswer(health.shift() ?? 200)
						: ((path === "/owner/sign-out" ? outs.shift() : null) ?? { status: 200, body: {} }));
		const response = new Response(JSON.stringify(answer.body ?? null), { status: answer.status });
		const json = response.json.bind(response);
		response.json = async () => {
			const value = await json();
			answered.push(path);
			return value;
		};
		return response;
	}) as typeof fetch;
	const client = createSessionClient(
		"7d4f3f0e-2a1b-4c5d-8e9f-0a1b2c3d4e5f",
		native,
		{
			assign: (url) => navigations.push(`assign ${url}`),
			reload: () => navigations.push("reload"),
			replace: (url) => navigations.push(`replace ${url}`),
		},
		{
			read: async () => (reads.length ? (reads.shift() as StoredKey | Promise<StoredKey>) : key),
			candidate: async () => key,
			commit: async () => true,
			forget: async (_installation, spki) => void forgotten.push(spki),
		},
	);
	const states: unknown[] = [];
	client.subscribe((state) => states.push(state));
	const session = (sessionId: string, loginId = "login-1") => ({
		status: 200,
		body: { bearer: `bearer-${sessionId}`, sessionId, loginId },
	});
	return {
		client,
		resumes,
		checks,
		navigations,
		reads,
		requests,
		answered,
		states,
		session,
		health,
		outs,
		forgotten,
	};
}
const count = (paths: string[], path: string) => paths.filter((p) => p === path).length;
/** Wait for observable state; a timer drains every promise step the client queued first. */
async function until(reached: () => boolean, timeoutMs = 5000) {
	const deadline = performance.now() + timeoutMs;
	while (!reached() && performance.now() < deadline) await Bun.sleep(1);
	expect(reached()).toBe(true);
}
async function bound(h: ReturnType<typeof harness>, sessionId = "s1") {
	h.resumes.push(h.session(sessionId));
	await h.client.classify(await h.client.renew());
}

test("renewals started together share one signed resume", async () => {
	const h = harness();
	h.resumes.push(h.session("s1"));
	const [first, second] = await Promise.all([h.client.renew(), h.client.renew()]);
	expect(first).toMatchObject({ kind: "session", sessionId: "s1" });
	expect(second).toEqual(first);
	expect(h.requests).toEqual(["/owner/challenge", "/owner/resume"]);
});

test("a lone Security change adopts, keeps the codes until Done, then continues the offer", async () => {
	const h = harness();
	await bound(h);
	h.client.beginSecurity();
	h.client.stashSecurityBearer("successor");
	expect(h.client.settleSecurity({ sessionId: "s2", codes: ["a", "b"] }, true, page.href)).toBe(
		true,
	);
	expect(h.client.bound()).toEqual({ sessionId: "s2", loginId: "login-1" });
	expect(h.client.remountKey).toBe(1);
	// The same owner goes on, so the tab keeps its drafts and sends.
	expect(h.states.at(-1)).toMatchObject({
		loginKey: 0,
		codes: { codes: ["a", "b"], notice: null },
	});
	expect(h.client.done()).toBe("/settings/privacy?offer");
	expect(h.navigations).toEqual([]);
	// Without the offer, or after the URL moved, Done stays.
	h.client.beginSecurity();
	h.client.stashSecurityBearer("third");
	h.client.settleSecurity({ sessionId: "s3", codes: ["c"] }, true, page.href);
	page.href = `${origin}/jobs`;
	expect(h.client.done()).toBeNull();
	page.href = `${origin}/settings/security?offer`;
});

test("a check meeting another session while Security is pending waits, then the latest result applies", async () => {
	const h = harness();
	await bound(h);
	h.client.beginSecurity();
	h.resumes.push(h.session("other", "login-2"));
	const check = h.client.check();
	// The renewal names another session and waits on the pending change.
	await until(() => count(h.answered, "/owner/resume") === 2);
	expect(h.navigations).toEqual([]);
	h.client.stashSecurityBearer("successor");
	// The waited result names another session: no adoption, the codes are held for Done.
	expect(h.client.settleSecurity({ sessionId: "s2", codes: ["a"] }, true, page.href)).toBe(false);
	await check;
	expect(h.states.at(-1)).toMatchObject({ codes: { notice: "changed" } });
	expect(h.states.at(-1)).not.toMatchObject({ loginKey: 0 });
	expect(h.client.mode).toBe("held");
	h.client.done();
	expect(h.navigations).toEqual([`replace ${origin}/settings/security`]);
});

test("rows while codes are shown: a later change marks them replaced, sign-out adds the caveat", async () => {
	for (const [answer, notice, destination, loginKey] of [
		[
			{ status: 200, body: { bearer: "b", sessionId: "s9", loginId: "login-1" } },
			"replaced",
			"/settings/security",
			0,
		],
		[{ status: 401, body: { message: "Gone", location: "/sign-in" } }, "signed-out", "/sign-in", 1],
	] as const) {
		const h = harness();
		await bound(h);
		h.client.beginSecurity();
		h.client.stashSecurityBearer("successor");
		h.client.settleSecurity({ sessionId: "s2", codes: ["a"] }, true, page.href);
		h.resumes.push(answer);
		await h.client.check();
		expect(h.states.at(-1)).toMatchObject({ loginKey, codes: { notice } });
		expect(h.navigations).toEqual([]);
		h.client.done();
		expect(h.navigations).toEqual([`replace ${origin}${destination}`]);
	}
});

test("a response after the owner left installs nothing; pagehide and pageshow load a destination once", async () => {
	const h = harness();
	await bound(h);
	h.client.beginSecurity();
	h.client.stashSecurityBearer("successor");
	h.resumes.push(h.session("s2"));
	expect(h.client.settleSecurity({ sessionId: "s2", codes: ["a"] }, false, page.href)).toBe(false);
	expect(h.states.at(-1)).toMatchObject({ codes: null });
	expect(h.client.liveBearer()).not.toBe("successor");
	h.client.registerDestination("/settings/security?offer");
	h.client.pagehide();
	h.client.pageshow(true);
	h.client.pageshow(true);
	expect(h.navigations.filter((n) => n.startsWith("replace") || n === "reload")).toHaveLength(1);
});

test("a back/forward-cache restore with a destination loads it and checks nothing; without one it checks", async () => {
	const h = harness();
	await bound(h);
	h.client.registerDestination("/settings/security");
	h.client.pagehide();
	h.requests.length = 0;
	h.client.pageshow(true);
	await Bun.sleep(5);
	expect(h.navigations).toEqual([`replace ${origin}/settings/security`]);
	expect(h.requests).toEqual([]);
	// The control: a restore with nothing pending revalidates the session.
	const plain = harness();
	await bound(plain);
	plain.client.pageshow(true);
	// Wait for the whole check, through its renewal, so a navigation it caused would show.
	await until(() => count(plain.answered, "/owner/resume") === 2);
	expect(plain.navigations).toEqual([]);
});

test("a tab restored after leaving for another session reloads, and no check runs while it loads", async () => {
	const h = harness();
	await bound(h);
	h.resumes.push(h.session("s2"));
	await h.client.check();
	expect(h.navigations).toEqual(["reload"]);
	h.requests.length = 0;
	await h.client.check();
	expect(h.requests).toEqual([]);
	// Back restores this document from the cache: it is still on a session it left.
	h.client.pagehide();
	h.client.pageshow(true);
	expect(h.navigations).toEqual(["reload", "reload"]);
	// Done's own load also stops checks while the next document loads.
	const done = harness();
	await bound(done);
	done.client.beginSecurity();
	done.client.stashSecurityBearer("successor");
	done.client.settleSecurity({ sessionId: "s2", codes: ["a"] }, true, page.href);
	done.client.registerDestination("/settings/security");
	done.client.done();
	done.requests.length = 0;
	await done.client.check();
	expect(done.requests).toEqual([]);
});

test("a check answered for the session the tab just left by its own Security change is dropped", async () => {
	for (const via of ["session", "resume"] as const) {
		const h = harness();
		await bound(h);
		const answer = Promise.withResolvers<Answer>();
		if (via === "session") h.checks.push(answer.promise);
		else {
			// Without a live bearer the check renews instead.
			h.client.refused("bearer-s1");
			h.resumes.push(answer.promise);
		}
		const check = h.client.check();
		await until(() =>
			via === "session"
				? count(h.requests, "/owner/session") === 1
				: count(h.requests, "/owner/resume") === 2,
		);
		h.client.beginSecurity();
		h.client.stashSecurityBearer("successor");
		h.client.settleSecurity({ sessionId: "s2", codes: ["a"] }, true, page.href);
		// The server answered before the change committed.
		answer.resolve(
			via === "session"
				? { status: 200, body: { sessionId: "s1", loginId: "login-1" } }
				: h.session("s1"),
		);
		h.checks.push(Promise.resolve({ status: 200, body: { sessionId: "s2", loginId: "login-1" } }));
		await check;
		expect(h.states.at(-1)).toMatchObject({ codes: { codes: ["a"], notice: null } });
		expect(h.client.mode).toBe("bound");
		expect(h.client.bound()?.sessionId).toBe("s2");
		expect(h.navigations).toEqual([]);
	}
});

test("a check queued behind one that starts a document load sends nothing more", async () => {
	const h = harness();
	await bound(h);
	const answer = Promise.withResolvers<Answer>();
	h.checks.push(answer.promise);
	const first = h.client.check();
	void h.client.check();
	await until(() => h.requests.includes("/owner/session"));
	answer.resolve({ status: 200, body: { sessionId: "s2", loginId: "login-2" } });
	await first;
	expect(h.navigations).toEqual(["reload"]);
	expect(h.requests.filter((path) => path === "/owner/challenge")).toHaveLength(1);
});

test("returning to the tab checks once, though focus and visibility both fire", async () => {
	const h = harness();
	await bound(h);
	const answer = Promise.withResolvers<Answer>();
	h.checks.push(answer.promise);
	const visible = h.client.check(true);
	void h.client.check(true);
	answer.resolve({ status: 200, body: { sessionId: "s1", loginId: "login-1" } });
	await visible;
	await Bun.sleep(1);
	expect(h.requests.filter((path) => path === "/owner/session")).toHaveLength(1);
});

test("a notice reaching a hidden tab mid-check waits for the tab to come back", async () => {
	const h = harness();
	await bound(h);
	const view = globalThis.document as { visibilityState: string };
	const channel = new BroadcastChannel("siluet-owner-7d4f3f0e-2a1b-4c5d-8e9f-0a1b2c3d4e5f");
	const resumes = () => h.requests.filter((path) => path === "/owner/resume").length;
	try {
		const answer = Promise.withResolvers<Answer>();
		h.checks.push(answer.promise);
		const first = h.client.check();
		await until(() => h.requests.includes("/owner/session"));
		view.visibilityState = "hidden";
		channel.postMessage({ id: crypto.randomUUID(), kind: "sign-in", sessionId: "s2" });
		// The hidden tab drops its bearer when the notice arrives.
		await until(() => h.client.liveBearer() === null);
		answer.resolve({ status: 200, body: { sessionId: "s1", loginId: "login-1" } });
		await first;
		// Hidden, the tab dropped its bearer and asked nothing more.
		expect(resumes()).toBe(1);
		view.visibilityState = "visible";
		h.resumes.push(h.session("s2", "login-2"));
		await h.client.check(true);
		expect(resumes()).toBe(2);
	} finally {
		view.visibilityState = "visible";
		channel.close();
	}
});

test("a second Security change releases what waited on the first", async () => {
	const h = harness();
	await bound(h);
	h.client.beginSecurity();
	h.resumes.push(h.session("other", "login-2"));
	let settled = false;
	const check = h.client.check().then(() => {
		settled = true;
	});
	await until(() => count(h.answered, "/owner/resume") === 2);
	h.client.beginSecurity();
	await until(() => settled);
	await check;
});

test("a bound tab that cannot read its key keeps its session and drafts, and the next check works", async () => {
	const gone = { status: 401, body: { message: "Gone", location: "/sign-in" } };
	// Before the resume, or after its "Session gone", which another tab's new key may explain.
	for (const reads of [["unreadable"], [key, "unreadable"]] as StoredKey[][]) {
		const h = harness();
		await bound(h);
		h.client.refused("bearer-s1");
		h.reads.push(...reads);
		if (reads.length === 2) h.resumes.push(gone);
		await h.client.check();
		expect(h.client.mode).toBe("bound");
		expect(h.states.at(-1)).toMatchObject({ loginKey: 0, remountKey: 0 });
		expect(h.navigations).toEqual([]);
		h.resumes.push(h.session("s1"));
		await h.client.check();
		expect(h.client.liveBearer()).toBe("bearer-s1");
		expect(h.navigations).toEqual([]);
	}
});

test("a cold tab that cannot read its key stays cold, so a check can still bind it", async () => {
	const h = harness();
	h.reads.push("unreadable");
	expect(await h.client.prepare()).toBe(false);
	expect(h.client.mode).toBe("cold");
	// A slower read that ends after the check has bound the tab changes nothing.
	const slow = Promise.withResolvers<StoredKey>();
	h.reads.push(slow.promise);
	const prepared = h.client.prepare();
	h.resumes.push(h.session("s1"));
	await h.client.check();
	slow.resolve(null);
	expect(await prepared).toBe(true);
	expect(h.client.mode).toBe("bound");
});

test("sign-out without the key says so and keeps the tab, since the studio was not asked", async () => {
	for (const [stored, outcome] of [
		["unreadable", "unreadable"],
		[null, "keyless"],
		[{ key: null, spki: key.spki }, "keyless"],
		[{ key: null, spki: key.spki, guess: true }, "unreadable"],
	] as const) {
		const h = harness();
		await bound(h);
		h.reads.push(stored);
		expect(await h.client.signOut()).toBe(outcome);
		expect(h.requests).not.toContain("/owner/sign-out");
		expect(h.client.mode).toBe("bound");
		expect(h.states.at(-1)).toMatchObject({ loginKey: 0 });
		expect(h.navigations).toEqual([]);
		expect(await h.client.signOut()).toBe("signed-out");
		expect(h.requests).toContain("/owner/sign-out");
		expect(h.navigations).toEqual(["assign /sign-in"]);
	}
	// The studio has ended the login before a later read fails, also one of another tab's new key.
	for (const later of [
		["unreadable"],
		[{ ...key, spki: "newer" }, "unreadable"],
	] as StoredKey[][]) {
		const h = harness();
		await bound(h);
		h.reads.push(key, ...later);
		expect(await h.client.signOut()).toBe("signed-out");
		expect(h.navigations).toEqual(["assign /sign-in"]);
	}
});

const closed = (reason: string): Answer => ({ status: 423, body: { reason } });
const shown = (h: ReturnType<typeof harness>) =>
	h.states.at(-1) as { lock: string | null; note?: string | null };

test("a tab with a session waits behind the lock, keeps its drafts and goes on with the same session", async () => {
	const h = harness();
	await bound(h);
	h.resumes.push(closed("locked"));
	await h.client.classify(await h.client.renew());
	expect(shown(h)).toMatchObject({ lock: "locked", loginKey: 0, remountKey: 0 });
	expect(h.client.closed).not.toBeNull();
	// Coming back to the tab asks again, and another tab has given the password since.
	h.resumes.push(h.session("s1"));
	const waiting = h.client.closed;
	await h.client.check(true);
	await waiting;
	expect(shown(h)).toMatchObject({ lock: null, loginKey: 0 });
	expect(h.navigations).toEqual([]);
});

test("a tab waits for its password while Siluet finishes jobs, and says so until that is over", async () => {
	const h = harness();
	await bound(h);
	h.resumes.push(closed("finishing"), closed("locked"), h.session("s1"));
	for (const lock of ["finishing", "locked", null]) {
		await h.client.check(true);
		expect(shown(h)).toMatchObject({ lock, loginKey: 0 });
	}
	expect(h.navigations).toEqual([]);
});

test("while its owner reads that jobs are finished, a tab looks again, and its form stays", async () => {
	using _timers = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void) => {
		queueMicrotask(run);
		return 0;
	}) as unknown as typeof setTimeout);
	const h = harness();
	await bound(h);
	const from = h.states.length;
	h.resumes.push(...["finishing", "finishing", "locking", "locked"].map(closed));
	h.health.push(503, 503);
	await h.client.check(true);
	while (shown(h).lock !== "locked") await new Promise((resolve) => setImmediate(resolve));
	const locks = h.states.slice(from).map((state) => (state as { lock: string | null }).lock);
	expect([...new Set(locks)]).toEqual(["finishing", "locked"]);
});

test("a tab without a session goes to the sign-in page, or to the recovery key that is still missing", async () => {
	const h = harness();
	h.resumes.push(closed("locked"));
	await h.client.classify(await h.client.renew());
	expect(h.navigations).toEqual(["assign /sign-in"]);
	const claimed = harness();
	await bound(claimed);
	claimed.client.close("recovery-key");
	expect(claimed.navigations).toEqual(["assign /recovery-key"]);
});

test("while Siluet locks, a tab asks until it answers again, and says when that takes long", async () => {
	using timers = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void) => {
		queueMicrotask(run);
		return 0;
	}) as unknown as typeof setTimeout);
	const h = harness();
	await bound(h);
	h.resumes.push(closed("locking"), closed("locked"));
	h.health.push(...Array(45).fill(503));
	await h.client.classify(await h.client.renew());
	expect(shown(h).lock).toBe("locking");
	while (shown(h).lock !== "locked") await new Promise((resolve) => setImmediate(resolve));
	expect(h.states.map((state) => (state as { lock: string | null }).lock)).toContain("silent");
	expect(count(h.requests, "/healthz")).toBe(46);
	expect(timers).toHaveBeenCalled();
	expect(h.navigations).toEqual([]);
});

test("the sign-out that locks forgets the key, drops the drafts and leaves once Siluet answers", async () => {
	const h = harness();
	await bound(h);
	h.outs.push({ status: 200, body: { signedOut: true, locking: true } });
	h.health.push(503);
	const out = h.client.signOut();
	await until(() => shown(h).lock === "locking" && count(h.requests, "/healthz") > 0);
	expect(shown(h)).toMatchObject({ loginKey: 1 });
	expect(h.navigations).toEqual([]);
	expect(await out).toBe("signed-out");
	expect(h.forgotten).toEqual([key.spki]);
	expect(h.navigations).toEqual(["assign /sign-in"]);
});

/** Timers that end at once, so a tab that asks again and again does so without waiting. */
const instantly = () =>
	spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void) => {
		setImmediate(run);
		return 0;
	}) as unknown as typeof setTimeout);
const turn = () => new Promise((resolve) => setImmediate(resolve));

test("the page stays hidden while a renewal after the lock fails, until one works", async () => {
	using _timers = instantly();
	const h = harness();
	await bound(h);
	// The next answers fail, and a second process locks too before the last one answers.
	h.resumes.push(
		closed("locking"),
		{ status: 500 },
		{ status: 500 },
		closed("locking"),
		h.session("s1"),
	);
	await h.client.classify(await h.client.renew());
	const reopened = h.client.closed;
	expect(reopened).not.toBeNull();
	const from = h.states.length - 1;
	while (h.resumes.length) await turn();
	await reopened;
	const locks = h.states.slice(from).map((state) => (state as { lock: string | null }).lock);
	expect(locks.indexOf(null)).toBe(locks.length - 1);
	expect(shown(h)).toMatchObject({ lock: null, loginKey: 0 });
	expect(count(h.requests, "/healthz")).toBe(4);
});

test("a key that cannot be read after the lock leaves the dialog, not the page", async () => {
	using _timers = instantly();
	const h = harness();
	await bound(h);
	h.resumes.push(closed("locking"));
	h.reads.push(key, "unreadable");
	await h.client.classify(await h.client.renew());
	while (shown(h).lock !== "locked") await turn();
	expect(h.client.closed).not.toBeNull();
	h.resumes.push(h.session("s1"));
	await h.client.check(true);
	expect(shown(h).lock).toBeNull();
});

test("a lock that takes minutes is never called silent, since it waits for a paid answer", async () => {
	using _timers = instantly();
	const h = harness();
	await bound(h);
	h.resumes.push(closed("locking"), closed("locked"));
	h.health.push(...Array(600).fill({ status: 503, body: { status: "locking" } }));
	await h.client.classify(await h.client.renew());
	while (shown(h).lock !== "locked") await turn();
	expect(count(h.requests, "/healthz")).toBe(601);
	const locks = new Set(h.states.map((state) => (state as { lock: string | null }).lock));
	expect(locks).toEqual(new Set([null, "locking", "locked"]));
});

test("backup codes that came before a lock are shown after it, even if the session is over", async () => {
	const h = harness();
	await bound(h);
	h.client.beginSecurity();
	h.client.stashSecurityBearer("successor");
	h.client.settleSecurity({ sessionId: "s2", codes: ["a", "b"] }, true, page.href);
	h.client.close("locked");
	expect(shown(h)).toMatchObject({ lock: "locked", codes: { codes: ["a", "b"] } });
	// Another tab has signed out, so there is no password left to give here.
	h.resumes.push({ status: 401, body: { location: "/sign-in" } });
	await h.client.check(true);
	expect(shown(h)).toMatchObject({
		lock: null,
		codes: { codes: ["a", "b"], notice: "signed-out" },
	});
	expect(h.client.closed).toBeNull();
	h.client.done();
	expect(h.navigations).toEqual([`replace ${origin}/sign-in`]);
});

test("a page that waits for the answer to a change is kept behind a lock, until it has it", async () => {
	const h = harness();
	await bound(h);
	const release = h.client.keepPage();
	h.client.beginSecurity();
	h.client.close("locked");
	expect(shown(h)).toMatchObject({ lock: "locked", keepsPage: true });
	h.client.stashSecurityBearer("successor");
	h.client.settleSecurity({ sessionId: "s2", codes: ["a", "b"] }, true, page.href);
	release();
	release();
	expect(shown(h)).toMatchObject({
		lock: "locked",
		keepsPage: false,
		codes: { codes: ["a", "b"] },
	});
	h.resumes.push(h.session("s2"));
	await h.client.check(true);
	expect(shown(h)).toMatchObject({ lock: null, codes: { codes: ["a", "b"], notice: null } });
});

test("a player that gets no bearer brings up the lock, also if another process answers at once", async () => {
	const h = harness();
	await bound(h);
	h.client.refused("bearer-s1");
	h.resumes.push({ status: 500 }, closed("locked"));
	expect(await h.client.mediaBearer(null)).toBeNull();
	while (shown(h).lock === null) await turn();
	expect(shown(h).lock).toBe("locked");
	expect(count(h.requests, "/healthz")).toBe(1);
});

test("a lock says what counts after a change that it interrupted, until the page has shown it", async () => {
	const h = harness();
	await bound(h);
	const release = h.client.keepPage("It may have changed.");
	// As when the owner leaves the page before the answer.
	h.client.dropNote();
	h.client.close("locked");
	expect(shown(h)).toMatchObject({ lock: "locked", note: "It may have changed." });
	release("It has changed.");
	expect(shown(h)).toMatchObject({ keepsPage: false, note: "It has changed." });
	h.resumes.push(h.session("s1"));
	await h.client.check(true);
	// The page has not shown it yet, and another lock can come first.
	expect(shown(h)).toMatchObject({ lock: null, note: "It has changed." });
	h.client.close("locked");
	h.client.dropNote();
	expect(shown(h)).toMatchObject({ lock: "locked", note: "It has changed." });
	h.resumes.push(h.session("s1"));
	await h.client.check(true);
	h.client.dropNote();
	expect(shown(h)).toMatchObject({ lock: null, note: null });

	// The answer can come before the tab notices the lock.
	h.client.keepPage("It may have changed.")("Siluet could not finish.");
	h.client.keepPage()();
	h.client.close("locked");
	expect(shown(h).note).toBe("Siluet could not finish.");
});

test("a key that cannot sign here leads to a new sign-in, not to a wait for the studio", async () => {
	for (const spki of [key.spki, null]) {
		const cold = harness();
		cold.reads.push({ key: null, spki });
		expect(await cold.client.prepare()).toBe(true);
		expect(cold.client.mode).toBe("keyless");
		const open = harness();
		await bound(open);
		open.reads.push({ key: null, spki });
		await open.client.check();
		expect(open.navigations).toEqual(["assign /sign-in"]);
		expect(open.client.closed).toBeNull();
	}
});

test("an open tab keeps its page while it is only a guess that its key cannot sign", async () => {
	const h = harness();
	await bound(h);
	h.reads.push({ key: null, spki: key.spki, guess: true });
	expect(await h.client.classify(await h.client.renew())).toMatchObject({ kind: "unreadable" });
	expect(shown(h)).toMatchObject({ loginKey: 0, remountKey: 0 });
	expect(h.navigations).toEqual([]);
	h.resumes.push(h.session("s1"));
	expect(await h.client.classify(await h.client.renew())).toEqual({ kind: "bound" });

	const cold = harness();
	cold.reads.push({ key: null, spki: key.spki, guess: true });
	expect(await cold.client.renew()).toMatchObject({ kind: "gone" });
});
