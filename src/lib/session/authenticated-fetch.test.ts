import { beforeEach, describe, expect, test } from "bun:test";
import { stageGenerationHeader } from "../media-staging/descriptor";
import { advancePromptRead, promptReadHeader } from "../prompts/jobs-read";
import { authenticatedFetch } from "./authenticated-fetch";
import { authenticatedXhr } from "./authenticated-xhr";
import { toBase64Url } from "./key-message";
import type { BrowserKey } from "./key-store";
import { createSessionClient } from "./session-client";

// The wrapper's table rows ([browser key sessions](../../../../docs/SPEC-browser-key.md)), against
// a fake studio. Each case states the server's answers and what the tab and the request see.
const origin = "http://127.0.0.1:4000";
const installation = "7d4f3f0e-2a1b-4c5d-8e9f-0a1b2c3d4e5f";
const page = { href: `${origin}/jobs`, pathname: "/jobs" };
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

type Answer = { status: number; body?: unknown; headers?: Record<string, string> };
const json = ({ status, body, headers = {} }: Answer) =>
	new Response(body === undefined ? null : JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});
const refused = (invalid = true): Answer => ({
	status: 401,
	body: { message: "Sign in.", location: "/sign-in" },
	headers: { "www-authenticate": `Bearer${invalid ? ' error="invalid_token"' : ""}` },
});
const session = (sessionId: string, bearer = `bearer-${sessionId}`) => ({
	status: 200,
	body: { bearer, sessionId, loginId: "login-1" },
});
const access = { message: "Retry.", retry: true, recoveryRequired: false };

type Resume = Answer | ((body: { previous?: string }) => Answer | Promise<Answer>);
const transports = ["fetch", "XHR"] as const;
type Transport = (typeof transports)[number];
type FakeUpload = {
	onprogress?: (event: ProgressEvent) => void;
	onload?: (event: ProgressEvent) => void;
};

function fakeXhr(native: typeof fetch) {
	const controller = new AbortController();
	const headers = new Headers();
	let method: string;
	let url: string;
	let response: Response;
	const xhr = {
		upload: {} as FakeUpload,
		onload: () => {},
		onabort: null as (() => void) | null,
		onerror: () => {},
		status: 0,
		statusText: "",
		response: null as ArrayBuffer | null,
		open(verb: string, address: string) {
			method = verb;
			url = address;
		},
		setRequestHeader(name: string, value: string) {
			headers.set(name, value);
		},
		getAllResponseHeaders() {
			return [...response.headers].map(([name, value]) => `${name}: ${value}\r\n`).join("");
		},
		abort() {
			controller.abort();
			xhr.onabort?.();
		},
		send(body: File | null) {
			void native(url, { method, headers, body, signal: controller.signal }).then(
				async (answer) => {
					response = answer;
					xhr.status = answer.status;
					xhr.statusText = answer.statusText;
					xhr.response = await answer.arrayBuffer();
					if (!controller.signal.aborted) xhr.onload();
				},
				() => xhr.onerror(),
			);
		},
	};
	return xhr;
}

function harness({ stored = key as BrowserKey | null, transport = "fetch" as Transport } = {}) {
	const resumes: Resume[] = [];
	const inits: (RequestInit | undefined)[] = [];
	const routes: ((request: Request) => Answer | Response | Promise<Answer | Response>)[] = [];
	const sent: Request[] = [];
	const credentials: (RequestCredentials | undefined)[] = [];
	const navigations: string[] = [];
	const native = (async (input: RequestInfo | URL, init?: RequestInit) => {
		// A Request input keeps its body, which this read consumes as the browser's fetch would.
		const request =
			input instanceof Request
				? new Request(input, init)
				: new Request(new URL(String(input), origin), init);
		const path = new URL(request.url).pathname;
		if (path === "/owner/challenge") return json({ status: 200, body: { nonce: "n" } });
		if (path === "/owner/resume") {
			const next = resumes.shift() ?? { status: 500 };
			return json(typeof next === "function" ? await next(await request.json()) : next);
		}
		sent.push(request);
		inits.push(init);
		credentials.push(init?.credentials);
		const answer = await (routes.shift() ?? (() => ({ status: 200, body: { ok: true } })))(request);
		return answer instanceof Response ? answer : json(answer);
	}) as typeof fetch;
	const client = createSessionClient(
		installation,
		native,
		{
			assign: (url) => navigations.push(`assign ${url}`),
			reload: () => navigations.push("reload"),
			replace: (url) => navigations.push(`replace ${url}`),
		},
		{
			read: async () => stored,
			base: async () => ({ expected: stored?.spki ?? null, base: stored }),
			candidate: async () => key,
			commit: async () => true,
		},
	);
	const fetchWithSession = authenticatedFetch(client, native);
	const uploads: FakeUpload[] = [];
	const xhr = authenticatedXhr(client, () => {
		const request = fakeXhr(native);
		uploads.push(request.upload);
		return request as unknown as XMLHttpRequest;
	});
	return {
		fetch:
			transport === "fetch"
				? fetchWithSession
				: (((input, init) =>
						xhr(String(input), (init ?? {}) as Parameters<typeof xhr>[1])) as typeof fetch),
		client,
		xhr,
		uploads,
		resumes,
		routes,
		sent,
		inits,
		credentials,
		navigations,
	};
}

function uploadEvent(type: "progress" | "load", loaded: number, total: number) {
	return Object.assign(new Event(type), {
		lengthComputable: total > 0,
		loaded,
		total,
	}) as ProgressEvent;
}

async function until(reached: () => boolean, timeoutMs = 5000) {
	const deadline = performance.now() + timeoutMs;
	while (!reached() && performance.now() < deadline) await Bun.sleep(1);
	expect(reached()).toBe(true);
}
const settled = <T>(promise: Promise<T>) =>
	Promise.race([
		promise.then(
			() => "settled" as const,
			() => "settled" as const,
		),
		Bun.sleep(50).then(() => "pending" as const),
	]);

beforeEach(() => {
	page.href = `${origin}/jobs`;
	page.pathname = "/jobs";
});

test("XHR reports upload completion once per send, including after bearer renewal", async () => {
	const h = harness();
	const file = new File(["image"], "image.png", { type: "image/png" });
	const events: string[] = [];
	h.resumes.push(session("s1"), session("s1", "bearer-2"));
	h.routes.push(
		() => {
			const upload = h.uploads[0];
			upload.onprogress?.(uploadEvent("progress", 1, 0));
			upload.onprogress?.(uploadEvent("progress", 2, file.size));
			events.push("load");
			upload.onload?.(uploadEvent("load", file.size, file.size));
			upload.onprogress?.(uploadEvent("progress", 3, file.size));
			return refused();
		},
		() => {
			const upload = h.uploads[1];
			upload.onprogress?.(uploadEvent("progress", 3, file.size));
			// Firefox can report all bytes before emitting upload.load.
			upload.onprogress?.(uploadEvent("progress", file.size, file.size));
			events.push("load");
			upload.onload?.(uploadEvent("load", file.size, file.size));
			return { status: 204 };
		},
	);

	const response = await h.xhr("/image/files/draft", {
		method: "POST",
		headers: { [stageGenerationHeader]: "3" },
		body: file,
		onStart: (again) => events.push(again ? "resend" : "send"),
		onProgress: (loaded, total) => events.push(`${loaded}/${total}`),
		onSent: () => events.push("sent"),
		onRefused: () => events.push("refused"),
	});

	expect(response.status).toBe(204);
	expect(h.sent.map(({ headers }) => headers.get(stageGenerationHeader))).toEqual(["3", "3"]);
	expect(events).toEqual([
		"send",
		"2/5",
		"load",
		"sent",
		"refused",
		"resend",
		"3/5",
		"sent",
		"load",
	]);
});

describe("a keyed tab", () => {
	test("binds on its first resume and sends the bearer without cookies", async () => {
		const h = harness();
		h.resumes.push(session("s1"));
		expect((await h.fetch("/jobs/__data.json")).status).toBe(200);
		expect(h.sent[0].headers.get("authorization")).toBe("Bearer bearer-s1");
		expect(h.credentials[0]).toBe("omit");
		expect(h.client.bound()?.sessionId).toBe("s1");
		// A live bearer goes out without another resume.
		await h.fetch("/settings/privacy/state");
		expect(h.sent[1].headers.get("authorization")).toBe("Bearer bearer-s1");
	});

	test("the Jobs data generation and owner bearer stay on the studio origin", async () => {
		const h = harness();
		h.resumes.push(session("s1"));
		const generation = advancePromptRead();
		await h.fetch("/jobs/__data.json");
		for (const path of [
			"/jobs/__data.json",
			"/jobs/job-id/prompt",
			"/jobs/prompts/state",
			"/image/__data.json?from=job-id",
		]) {
			await h.fetch(`http://127.0.0.1:4001${path}`);
		}
		expect(h.sent[0].headers.get(promptReadHeader)).toBe(String(generation));
		expect(h.sent[0].headers.get("authorization")).toBe("Bearer bearer-s1");
		for (const request of h.sent.slice(1)) {
			expect(request.headers.has(promptReadHeader)).toBe(false);
			expect(request.headers.has("x-siluet-jobs")).toBe(false);
			expect(request.headers.has("authorization")).toBe(false);
		}
	});

	test.each(["/jobs/one/__data.json", "/jobs/batch/two/__data.json"])(
		"%s binds the prompt generation",
		async (path) => {
			const h = harness();
			h.resumes.push(session("s1"));
			const generation = advancePromptRead();
			await h.fetch(path);
			expect(h.sent[0].headers.get("x-siluet-jobs")).toBe("2");
			expect(h.sent[0].headers.get(promptReadHeader)).toBe(String(generation));
		},
	);

	test("a Jobs read binds its generation before initial authentication and keeps it through renewal", async () => {
		const h = harness();
		const generation = advancePromptRead();
		h.resumes.push(
			() => {
				advancePromptRead();
				return session("s1");
			},
			session("s1", "bearer-2"),
		);
		h.routes.push(() => {
			advancePromptRead();
			return refused();
		});
		await h.fetch("/jobs/__data.json?x-sveltekit-invalidated=01");
		await h.fetch("/jobs/__data.json");
		await h.fetch("/settings/privacy/state");
		expect(h.sent.map(({ headers }) => headers.get("x-siluet-jobs"))).toEqual([
			"2",
			"2",
			"2",
			null,
		]);
		expect(h.sent.map((request) => request.headers.get(promptReadHeader))).toEqual([
			String(generation),
			String(generation),
			String(generation + 2),
			null,
		]);
		expect(h.sent.map((request) => request.headers.get("authorization"))).toEqual([
			"Bearer bearer-s1",
			"Bearer bearer-2",
			"Bearer bearer-2",
			"Bearer bearer-2",
		]);
	});

	test.each(transports)(
		"%s: a hook refusal is resent once with a renewed bearer; a second refusal fails",
		async (transport) => {
			const h = harness({ transport });
			h.resumes.push(session("s1"), session("s1", "bearer-2"));
			h.routes.push(
				() => refused(),
				() => ({ status: 200, body: {} }),
			);
			expect((await h.fetch("/image/queue", { method: "POST" })).status).toBe(200);
			expect(h.sent.map((r) => r.headers.get("authorization"))).toEqual([
				"Bearer bearer-s1",
				"Bearer bearer-2",
			]);
			h.resumes.push(session("s1", "bearer-3"));
			h.routes.push(
				() => refused(),
				() => refused(),
			);
			await expect(h.fetch("/image/queue", { method: "POST" })).rejects.toBeInstanceOf(TypeError);
			expect(h.client.bound()?.sessionId).toBe("s1");
		},
	);

	test.each(transports)("%s: a route's own 401 is final", async (transport) => {
		const h = harness({ transport });
		h.resumes.push(session("s1"));
		h.routes.push(() => ({ status: 401, body: { error: "unauthorized" } }));
		expect((await h.fetch("/video/queue", { method: "POST" })).status).toBe(401);
		expect(h.sent).toHaveLength(1);
	});

	test.each(transports)(
		"%s: another session ID reloads; a data request loads its target instead and waits",
		async (transport) => {
			const h = harness({ transport });
			h.resumes.push(session("s1"));
			await h.fetch("/jobs/__data.json");
			h.resumes.push(session("s2"));
			h.routes.push(() => refused());
			await expect(h.fetch("/image/review", { method: "POST" })).rejects.toBeInstanceOf(TypeError);
			expect(h.navigations).toEqual(["reload"]);
			// The document is going: later requests wait for the unload instead of failing.
			expect(await settled(h.fetch("/jobs/__data.json"))).toBe("pending");
			const other = harness({ transport });
			other.resumes.push(session("s1"));
			await other.fetch("/jobs/__data.json");
			other.resumes.push(session("s2"));
			other.routes.push(() => refused());
			expect(await settled(other.fetch("/gallery/__data.json?x-sveltekit-invalidated=01"))).toBe(
				"pending",
			);
			expect(other.navigations).toEqual([`assign ${origin}/gallery`]);
		},
	);

	test("session gone: an action gets the redirect unsent, sign-in data goes bare, others navigate", async () => {
		const h = harness();
		h.resumes.push(session("s1"));
		await h.fetch("/jobs/__data.json");
		h.resumes.push({ status: 401, body: { message: "Gone", location: "/sign-in" } });
		h.routes.push(() => refused());
		const action = await h.fetch("/settings/privacy", {
			method: "POST",
			headers: { "x-sveltekit-action": "true" },
		});
		expect(await action.json()).toEqual({ type: "redirect", status: 303, location: "/sign-in" });
		expect(h.sent).toHaveLength(2);
		expect(h.client.mode).toBe("signed-out");
		// A signed-out tab fails private requests and sends sign-in data without a bearer.
		await expect(h.fetch("/jobs/__data.json")).rejects.toBeInstanceOf(TypeError);
		await h.fetch("/sign-in/__data.json");
		expect(h.sent.at(-1)?.headers.has("authorization")).toBe(false);
		const plain = harness();
		plain.resumes.push({ status: 401, body: { message: "Gone", location: "/setup" } });
		expect(await settled(plain.fetch("/settings/privacy/state"))).toBe("pending");
		expect(plain.navigations).toEqual(["assign /setup"]);
	});

	test("a previously bound tab can load sign-in data bare when the session is gone", async () => {
		const h = harness();
		h.resumes.push(session("s1"), { status: 401, body: { message: "Gone", location: "/sign-in" } });
		await h.fetch("/jobs/__data.json");
		h.routes.push(() => refused());
		expect((await h.fetch("/sign-in/__data.json")).status).toBe(401);
		// Sign-in data only renews when the tab no longer has a live bearer.
		h.client.refused("bearer-s1");
		expect((await h.fetch("/sign-in/__data.json")).status).toBe(200);
		expect(h.sent.at(-1)?.headers.has("authorization")).toBe(false);
		expect(h.client.mode).toBe("signed-out");
	});

	test("a second 403 or a failure fails the request and keeps the tab bound", async () => {
		const h = harness();
		h.resumes.push(session("s1"));
		await h.fetch("/jobs/__data.json");
		h.routes.push(() => refused());
		h.resumes.push({ status: 403 }, { status: 403 });
		await expect(h.fetch("/jobs/__data.json")).rejects.toBeInstanceOf(TypeError);
		expect(h.client.bound()?.sessionId).toBe("s1");
		// Sign-in data still goes out, without a bearer.
		const cold = harness();
		cold.resumes.push({ status: 429 });
		expect((await cold.fetch("/sign-in/__data.json")).status).toBe(200);
		expect(cold.sent[0].headers.has("authorization")).toBe(false);
	});

	test("an access error answers with the access body, or an action error", async () => {
		const h = harness();
		h.resumes.push({ status: 503, body: access });
		const data = await h.fetch("/jobs/__data.json");
		expect([data.status, await data.json()]).toEqual([503, access]);
		h.resumes.push({ status: 503, body: access });
		const action = await h.fetch("/jobs", {
			method: "POST",
			headers: { "x-sveltekit-action": "true" },
		});
		expect(await action.json()).toEqual({ type: "error", error: access });
	});

	test.each(transports)(
		"%s: a request pinned to an earlier session sends nothing",
		async (transport) => {
			const h = harness({ transport });
			h.resumes.push(session("s1"));
			await h.fetch("/jobs/__data.json");
			await expect(
				h.fetch("/image/files/draft", { method: "DELETE", siluetSession: "s0" } as RequestInit),
			).rejects.toBeInstanceOf(TypeError);
			expect(h.sent).toHaveLength(1);
		},
	);

	test("the caller's own abort passes through", async () => {
		const h = harness();
		h.resumes.push(session("s1"));
		await h.fetch("/jobs/__data.json");
		h.routes.push(() => {
			throw new DOMException("Stopped", "AbortError");
		});
		await expect(h.fetch("/jobs/__data.json")).rejects.toMatchObject({ name: "AbortError" });
	});

	test.each(transports)(
		"%s: sends the whole file again with its renewed bearer",
		async (transport) => {
			const h = harness({ transport });
			h.resumes.push(session("s1"), session("s1", "bearer-2"));
			h.routes.push(() => refused());
			const file = new File(["private bytes"], "local.jpg", { type: "image/jpeg" });
			await h.fetch("/image/files/draft", {
				method: "POST",
				headers: { "content-type": "application/octet-stream" },
				body: file,
			});
			expect(await Promise.all(h.sent.map((request) => request.text()))).toEqual([
				"private bytes",
				"private bytes",
			]);
			expect(h.sent.map((request) => request.headers.get("authorization"))).toEqual([
				"Bearer bearer-s1",
				"Bearer bearer-2",
			]);
		},
	);

	test.each(transports)(
		"%s: an aborted caller sends neither a new request nor a resend",
		async (transport) => {
			const h = harness({ transport });
			h.resumes.push(session("s1"));
			await h.fetch("/jobs/__data.json");
			const abort = new AbortController();
			const renounced = new AbortController();
			renounced.abort();
			await expect(
				h.fetch("/image/files/draft", { signal: renounced.signal }),
			).rejects.toMatchObject({
				name: "AbortError",
			});
			expect(h.sent).toHaveLength(1);
			const renewing = Promise.withResolvers<void>();
			const renewed = Promise.withResolvers<Answer>();
			h.resumes.push(() => {
				renewing.resolve();
				return renewed.promise;
			});
			h.routes.push(() => refused());
			const upload = h.fetch("/image/files/draft", { signal: abort.signal });
			await renewing.promise;
			abort.abort();
			renewed.resolve(session("s1", "bearer-2"));
			await expect(upload).rejects.toMatchObject({ name: "AbortError" });
			expect(h.sent).toHaveLength(2);
		},
	);

	test.each(transports)(
		"%s: an aborted upload still applies recovery required by its shared renewal",
		async (transport) => {
			const h = harness({ transport });
			h.resumes.push(session("s1"));
			await h.fetch("/jobs/__data.json");
			const renewing = Promise.withResolvers<void>();
			const renewed = Promise.withResolvers<Answer>();
			h.resumes.push(() => {
				renewing.resolve();
				return renewed.promise;
			});
			h.routes.push(() => refused());
			const abort = new AbortController();
			const upload = h.fetch("/image/files/draft", {
				method: "POST",
				body: new File(["private bytes"], "local.jpg"),
				signal: abort.signal,
				siluetSession: "s1",
			} as Parameters<ReturnType<typeof authenticatedFetch>>[1]);
			await renewing.promise;
			abort.abort();
			renewed.resolve({
				status: 503,
				body: { ...access, retry: false, recoveryRequired: true },
			});
			await expect(upload).rejects.toBe(abort.signal.reason);
			expect(h.client.remountKey).toBe(1);
			expect(h.client.bound()?.sessionId).toBe("s1");
			expect(h.sent).toHaveLength(2);
			expect(h.navigations).toEqual([]);
		},
	);

	test.each(transports)(
		"%s: leaving or remounting during renewal suppresses the resend",
		async (transport) => {
			for (const change of ["leaving", "remount"] as const) {
				const h = harness({ transport });
				h.resumes.push(session("s1"));
				await h.fetch("/jobs/__data.json");
				h.routes.push(() => refused());
				const renewing = Promise.withResolvers<void>();
				const renewed = Promise.withResolvers<Answer>();
				h.resumes.push(() => {
					renewing.resolve();
					return renewed.promise;
				});
				const abort = new AbortController();
				const upload = h.fetch("/image/files/draft", { signal: abort.signal });
				await renewing.promise;
				if (change === "leaving") h.client.open("/sign-in");
				else h.client.dropDrafts();
				renewed.resolve(session("s1", "bearer-2"));
				if (change === "leaving") {
					expect(await settled(upload)).toBe("pending");
					abort.abort();
				}
				await expect(upload).rejects.toMatchObject({ name: "AbortError" });
				expect(h.sent).toHaveLength(2);
			}
		},
	);

	test.each(transports)(
		"%s: abort and network failure keep their fetch error types",
		async (transport) => {
			const h = harness({ transport });
			h.resumes.push(session("s1"));
			await h.fetch("/jobs/__data.json");
			h.routes.push(
				(request) =>
					new Promise((_resolve, reject) => {
						request.signal.addEventListener("abort", () => reject(request.signal.reason), {
							once: true,
						});
					}),
			);
			const abort = new AbortController();
			const sent = h.fetch("/image/files/draft", { signal: abort.signal });
			abort.abort();
			await expect(sent).rejects.toMatchObject({ name: "AbortError" });
			h.routes.push(() => {
				throw new TypeError("Network error");
			});
			await expect(h.fetch("/image/files/draft")).rejects.toBeInstanceOf(TypeError);
		},
	);

	test.each(transports)(
		"%s: a Security response's bearer header is stripped before the form sees it",
		async (transport) => {
			const h = harness({ transport });
			h.resumes.push(session("s1"));
			await h.fetch("/jobs/__data.json");
			h.routes.push(() => ({
				status: 200,
				body: { type: "success" },
				headers: { "x-siluet-bearer": "successor" },
			}));
			h.client.beginSecurity();
			const response = await h.fetch("/settings/security", {
				method: "POST",
				headers: { "x-sveltekit-action": "true" },
			});
			expect(response.headers.has("x-siluet-bearer")).toBe(false);
			expect(h.client.settleSecurity({ sessionId: "s2", codes: ["c"] }, true, page.href)).toBe(
				true,
			);
			expect(h.client.bound()?.sessionId).toBe("s2");
			expect(h.client.liveBearer()).toBe("successor");
		},
	);
});

describe("concurrent requests and studio errors", () => {
	test("requests refused together renew once and each resends with the renewed bearer", async () => {
		const h = harness();
		// A fake studio that checks bearers: `resume` issues one and retires the same session's `previous`.
		const valid = new Set<string>();
		let issued = 0;
		const firstRenewal = Promise.withResolvers<void>();
		const secondRenewal = Promise.withResolvers<void>();
		const bResent = Promise.withResolvers<void>();
		const aResent = Promise.withResolvers<void>();
		const resume = (body: { previous?: string }) => {
			if (body.previous) valid.delete(body.previous);
			const bearer = `bearer-${++issued}`;
			valid.add(bearer);
			(issued === 2 ? firstRenewal : secondRenewal).resolve();
			return session("s1", bearer);
		};
		h.resumes.push(resume, resume, resume, resume);
		await h.fetch("/jobs/__data.json");
		const checked = (request: Request) =>
			valid.has((request.headers.get("authorization") ?? "").slice(7))
				? { status: 200, body: { ok: true } }
				: refused();
		// The studio restarted: every bearer it issued is gone.
		valid.clear();
		h.routes.push(
			// A is refused at once and renews.
			checked,
			// B's refusal arrives after A's renewal and before A's resend is answered.
			async (request) => {
				await firstRenewal.promise;
				await aResent.promise;
				return checked(request);
			},
			// A's resend is answered once B has either renewed again or resent.
			async (request) => {
				aResent.resolve();
				await Promise.race([secondRenewal.promise, bResent.promise]);
				return checked(request);
			},
			(request) => {
				bResent.resolve();
				return checked(request);
			},
		);
		const [a, b] = await Promise.all([
			h.fetch("/jobs/__data.json"),
			h.fetch("/gallery/__data.json"),
		]);
		expect([a.status, b.status]).toEqual([200, 200]);
		expect(issued).toBe(2);
	});

	test("an access error that requires recovery drops the drafts, from data or an action", async () => {
		for (const action of [false, true]) {
			const h = harness();
			h.resumes.push(session("s1"));
			await h.fetch("/jobs/__data.json");
			const recovery = { ...access, retry: false, recoveryRequired: true };
			h.routes.push(() => ({
				status: 503,
				body: action ? { type: "error", error: recovery } : recovery,
			}));
			const response = await h.fetch(
				"/jobs",
				action ? { method: "POST", headers: { "x-sveltekit-action": "true" } } : {},
			);
			expect(response.status).toBe(503);
			expect(h.client.remountKey).toBe(1);
			expect(h.client.bound()?.sessionId).toBe("s1");
			// An access error that needs no recovery keeps them.
			h.routes.push(() => ({ status: 503, body: access }));
			await h.fetch("/jobs/__data.json");
			expect(h.client.remountKey).toBe(1);
		}
	});

	test.each(transports)(
		"%s: recovery drops the drafts once, however many answers arrive, until the host is back",
		async (transport) => {
			const h = harness({ transport });
			h.resumes.push(session("s1"));
			await h.fetch("/jobs/__data.json");
			const recovery = { ...access, retry: false, recoveryRequired: true };
			// A remounted page refetches on mount and meets recovery again.
			for (let i = 0; i < 3; i++) {
				h.routes.push(() => ({ status: 503, body: recovery }));
				expect((await h.fetch("/gallery/media")).status).toBe(503);
			}
			expect(h.client.remountKey).toBe(1);
			// The host is back; a later recovery is a new transition.
			await h.fetch("/gallery/media");
			h.routes.push(() => ({ status: 503, body: recovery }));
			await h.fetch("/gallery/media");
			expect(h.client.remountKey).toBe(2);
		},
	);

	test("a recovery answer read while another request remounts still reaches its caller", async () => {
		const h = harness();
		h.resumes.push(session("s1"));
		await h.fetch("/jobs/__data.json");
		const body = Promise.withResolvers<void>();
		let answering = false;
		const recovery = { ...access, retry: false, recoveryRequired: true };
		h.routes.push(
			() =>
				new Response(
					new ReadableStream({
						async pull(controller) {
							answering = true;
							await body.promise;
							controller.enqueue(new TextEncoder().encode(JSON.stringify(recovery)));
							controller.close();
						},
					}),
					{ status: 503, headers: { "content-type": "application/json" } },
				),
		);
		const load = h.fetch("/gallery/__data.json");
		await until(() => answering);
		// A sibling request's recovery answer remounts the studio while this body is read.
		h.client.dropDrafts();
		body.resolve();
		const response = await load;
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual(recovery);
		// The remount already dropped the drafts; this answer drops nothing more.
		expect(h.client.remountKey).toBe(1);
	});

	test.each(transports)(
		"%s: a recovery answer that arrives after another request remounts still reaches its caller",
		async (transport) => {
			const h = harness({ transport });
			h.resumes.push(session("s1"));
			await h.fetch("/jobs/__data.json");
			const recovery = { ...access, retry: false, recoveryRequired: true };
			for (const answer of [
				{ status: 503, body: recovery },
				{ status: 503, body: access },
				{ status: 200, body: { ok: true } },
			]) {
				const headers = Promise.withResolvers<void>();
				h.routes.push(async () => {
					await headers.promise;
					return answer;
				});
				const sent = h.sent.length;
				const load = h.fetch("/gallery/__data.json");
				await until(() => h.sent.length > sent);
				// A sibling request's answer remounts the studio before this one's headers arrive.
				h.client.dropDrafts();
				headers.resolve();
				if (answer.body === recovery) {
					const response = await load;
					expect([response.status, await response.json()]).toEqual([503, recovery]);
					// The remount already dropped the drafts; this answer drops nothing more.
					expect(h.client.remountKey).toBe(1);
				} else {
					// Any other answer from before the remount, an access error included, applies nothing.
					await expect(load).rejects.toMatchObject({ name: "AbortError" });
				}
			}
		},
	);

	/** Browsers move a source Request's body into the Request built from it; Bun copies it. */
	function withBrowserRequests(run: () => Promise<void>) {
		const BunRequest = Request;
		const moved = new WeakSet<Request>();
		const usable = (request: Request) => {
			if (moved.has(request)) throw new TypeError("The request body was already used.");
		};
		class BrowserRequest extends BunRequest {
			constructor(input: RequestInfo | URL, init?: RequestInit) {
				// A replacement body makes even a used source acceptable.
				if (input instanceof BunRequest && init?.body == null) usable(input);
				super(input, init);
				if (input instanceof BunRequest && input.body && init?.body == null) moved.add(input);
			}
			override clone() {
				usable(this);
				return super.clone();
			}
		}
		globalThis.Request = BrowserRequest;
		return run().finally(() => {
			globalThis.Request = BunRequest;
		});
	}

	function refusedThenOk() {
		const h = harness();
		h.resumes.push(session("s1"), session("s1", "bearer-2"));
		h.routes.push(
			() => refused(),
			() => ({ status: 200, body: {} }),
		);
		return h;
	}

	test("a Request with a body is resent whole after a hook refusal", () =>
		withBrowserRequests(async () => {
			const h = refusedThenOk();
			const request = new Request(`${origin}/image/queue`, { method: "POST", body: "prompt" });
			expect((await h.fetch(request)).status).toBe(200);
			expect(await Promise.all(h.sent.map((sent) => sent.text()))).toEqual(["prompt", "prompt"]);
			expect(h.sent[1].headers.get("authorization")).toBe("Bearer bearer-2");
		}));

	test("a replacement body is sent and resent, even for a used Request", () =>
		withBrowserRequests(async () => {
			const h = refusedThenOk();
			const request = new Request(`${origin}/image/queue`, { method: "POST", body: "old" });
			new Request(request);
			const response = await h.fetch(request, { body: "replacement" });
			expect(response.status).toBe(200);
			expect(await Promise.all(h.sent.map((sent) => sent.text()))).toEqual([
				"replacement",
				"replacement",
			]);
		}));

	test("a form body keeps its multipart Content-Type on the send and the resend", () =>
		withBrowserRequests(async () => {
			const h = refusedThenOk();
			const form = new FormData();
			form.set("prompt", "a pier");
			expect((await h.fetch("/image/queue", { method: "POST", body: form })).status).toBe(200);
			for (const init of h.inits)
				expect(new Headers(init?.headers).get("content-type")).toStartWith(
					"multipart/form-data; boundary=",
				);
			const parsed = await Promise.all(h.sent.map((sent) => sent.formData()));
			expect(parsed.map((data) => data.get("prompt"))).toEqual(["a pier", "a pier"]);
		}));

	test("a stream body is resent whole after a hook refusal", () =>
		withBrowserRequests(async () => {
			const h = refusedThenOk();
			const body = new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode("streamed"));
					controller.close();
				},
			});
			const init = { method: "POST", body, duplex: "half" } as RequestInit;
			expect((await h.fetch(`${origin}/image/queue`, init)).status).toBe(200);
			expect(await Promise.all(h.sent.map((sent) => sent.text()))).toEqual([
				"streamed",
				"streamed",
			]);
		}));

	test("SvelteKit's load flag reaches its own fetch, still hidden from enumeration", async () => {
		const h = harness();
		h.resumes.push(session("s1"));
		const init: RequestInit = {};
		Object.defineProperty(init, "__sveltekit_fetch__", {
			value: true,
			writable: true,
			configurable: true,
		});
		await h.fetch("/jobs/__data.json", init);
		const sent = h.inits[0] ?? {};
		expect(Object.getOwnPropertyDescriptor(sent, "__sveltekit_fetch__")).toMatchObject({
			value: true,
			enumerable: false,
		});
	});
});

describe("other tabs and requests", () => {
	test("a keyless tab sends no bearer and follows the hook's location", async () => {
		const h = harness({ stored: null });
		h.routes.push(() => refused(false));
		expect(await settled(h.fetch("/jobs/__data.json"))).toBe("pending");
		expect(h.sent[0].headers.has("authorization")).toBe(false);
		expect(h.navigations).toEqual(["assign /sign-in"]);
	});

	test("other origins and signed owner endpoints pass through without a bearer", async () => {
		const h = harness();
		await h.fetch("https://example.com/x");
		await h.fetch("/owner/sign-in", { method: "POST", body: "{}" });
		expect(h.sent.map((r) => r.headers.has("authorization"))).toEqual([false, false]);
		expect(h.client.mode).toBe("cold");
	});
});
