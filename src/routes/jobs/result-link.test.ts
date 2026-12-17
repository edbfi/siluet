import { expect, test } from "bun:test";
import { discloseLink, linkMessage, type ResultFile } from "./result-link.ts";

const file: ResultFile = {
	position: 3,
	role: "alternate",
	state: "available",
	kind: "retention",
	deadline: 200,
	label: "Image 3",
	revision: "current",
};
const url = "https://media.example/Ab%2f?x=3+4&x=%2F#file";
const reply = {
	url,
	revision: "current",
	position: 3,
	role: "alternate",
	deadline: 200,
	kind: "retention",
};
const fixture = (result: unknown = reply, status = 200) =>
	discloseLink(
		"job",
		file,
		() => 100,
		async () => Response.json(result, { status }),
	);

test("ordinary Copy starts synchronously with the exact displayed text and no second request", async () => {
	const requests: [string, RequestInit][] = [];
	const link = discloseLink(
		"job",
		file,
		() => 100,
		async (path, init) => {
			requests.push([path, init]);
			return Response.json(reply);
		},
	);
	const copied: string[] = [];
	const copy = () =>
		link.copy(async (value) => {
			if (typeof value === "string") copied.push(value);
		});
	await copy();
	expect(requests).toHaveLength(0);
	expect(await link.show()).toBe(url);
	expect(requests).toHaveLength(1);
	const [[path, init]] = requests;
	expect(path).toBe("/jobs/result-link");
	expect(init).toMatchObject({
		method: "POST",
		cache: "no-store",
		redirect: "error",
		headers: { "content-type": "application/json" },
	});
	expect(JSON.parse(String(init.body))).toEqual({ id: "job", position: 3, role: "alternate" });
	const pending = copy();
	expect(copied).toEqual([url]);
	expect(await pending).toBe(true);
	link.close();
	await copy();
	expect(requests).toEqual([[path, init]]);
	expect(copied).toEqual([url]);
});

function watched(
	check: () => Response | Promise<Response> = () => Response.json(reply),
	now: () => number | null = () => 100,
	current = file,
) {
	let reads = 0;
	let revoke!: () => void;
	let pulse!: () => void;
	const link = discloseLink("wan", current, now, async (path) => {
		if (path.endsWith("/watch")) {
			return new Response(
				new ReadableStream({
					start(controller) {
						revoke = () => controller.close();
						pulse = () => controller.enqueue(new Uint8Array([58]));
					},
				}),
				{ headers: { "X-Revision": "current" } },
			);
		}
		return ++reads <= 2 ? Response.json({ ...reply, watch: true }) : check();
	});
	return { link, revoke: () => revoke(), pulse: () => pulse() };
}

async function clipboardText(value: string | Promise<Blob>) {
	return typeof value === "string" ? value : (await value).text();
}

test("Wan Copy starts in the click but releases plain text only after a successful check", async () => {
	const held = Promise.withResolvers<Response>();
	const { link } = watched(() => held.promise);
	expect(await link.show()).toBe(url);
	let data: string | Promise<Blob> | undefined;
	const copied: string[] = [];
	const copying = link.copy(async (value) => {
		data = value;
		copied.push(await clipboardText(value));
	});
	expect(data).toBeInstanceOf(Promise);
	await Bun.sleep(0);
	expect(copied).toEqual([]);
	held.resolve(Response.json(reply));
	expect(await copying).toBe(true);
	const blob = await data;
	if (!(blob instanceof Blob)) throw Error("Missing clipboard data");
	expect(blob.type.split(";")[0]).toBe("text/plain");
	expect(copied).toEqual([url]);
	link.close();
});

test("a missed or changed Copy check clears the opening without writing or selecting stale text", async () => {
	for (const check of [
		() => Response.json({ ...reply, revision: "replacement" }),
		() => Response.json({ ...reply, url: `${url}-changed` }),
		() => Response.json({ ...reply, deadline: 201 }),
		() => new Response(null, { status: 404 }),
		() => new Response("broken"),
		() => {
			throw Error("offline");
		},
	]) {
		let reads = 0;
		const { link } = watched(() => {
			reads++;
			return check();
		});
		expect(await link.show()).toBe(url);
		const copied: string[] = [];
		const copy = () =>
			link.copy(async (value) => {
				copied.push(await clipboardText(value));
			});
		expect(await copy()).toBeUndefined();
		expect(link.signal.aborted).toBe(true);
		await copy();
		expect(copied).toEqual([]);
		expect(reads).toBe(1);
	}
});

for (const stalled of ["watch", "Copy"]) {
	test(`Wan discards a late ${stalled} response after sleep before timers run`, async () => {
		let now = -30_000;
		const held = Promise.withResolvers<Response>();
		const { link, pulse } = watched(
			() => held.promise,
			() => now,
		);
		expect(await link.show()).toBe(url);
		const copied: string[] = [];
		const copy = () =>
			link.copy(async (value) => {
				copied.push(await clipboardText(value));
			});
		const pending = stalled === "Copy" ? copy() : undefined;
		now += 10_000;
		if (pending) {
			pulse();
			await Bun.sleep(0);
		}
		now += 10_000;
		pulse();
		await Bun.sleep(0);
		held.resolve(Response.json(reply));
		expect(await (pending ?? copy())).toBeUndefined();
		expect(link.signal.aborted).toBeTrue();
		expect(copied).toEqual([]);
	});
}

test("a late Copy answer cannot supersede a newer check", async () => {
	const held = Promise.withResolvers<Response>();
	let reads = 0;
	const { link } = watched(() => (++reads === 1 ? held.promise : Response.json(reply)));
	expect(await link.show()).toBe(url);
	const copied: number[] = [];
	const copy = (n: number) =>
		link.copy(async (value) => {
			await clipboardText(value);
			copied.push(n);
		});
	const pending = copy(1);
	expect(await copy(2)).toBe(true);
	expect(await Promise.race([pending, Bun.sleep(0).then(() => "still waiting")])).toBeUndefined();
	held.resolve(Response.json(reply));
	expect(copied).toEqual([2]);
});

for (const change of [{ revision: "replacement" }, { state: "unavailable" }] as const) {
	test(`Jobs refresh invalidates open and pending links on ${Object.keys(change)[0]} change`, async () => {
		const current = { ...file };
		const open = () =>
			discloseLink(
				"job",
				current,
				() => 100,
				async () => Response.json(reply),
			);
		const { link: shown } = watched(undefined, undefined, current);
		expect(await shown.show()).toBe(url);
		expect(shown.available({ ...file, local: "Saved" })).toBe(true);
		expect(shown.available({ ...file, ...change })).toBe(false);
		const pending = open().show();
		const copied: string[] = [];
		const copying = shown.copy(async (value) => {
			copied.push(await clipboardText(value));
		});
		Object.assign(current, change);
		expect(await pending).toBeUndefined();
		expect(await copying).toBeUndefined();
		expect(copied).toEqual([]);
	});
}

test("close aborts a pending read and discards an answer already in transit", async () => {
	let signal: AbortSignal | undefined;
	const link = discloseLink(
		"job",
		file,
		() => 100,
		async (_, init) => {
			signal = init.signal ?? undefined;
			return Response.json(reply);
		},
	);
	const pending = link.show();
	link.close();
	expect(signal?.aborted).toBe(true);
	expect(await pending).toBeUndefined();
});

for (const [name, end] of [
	["expiry", 200],
	["session change", null],
] as const) {
	test(`${name} discards a late answer and prevents copying before the timer runs`, async () => {
		let now: number | null = 100;
		const open = () =>
			discloseLink(
				"job",
				file,
				() => now,
				async () => Response.json(reply),
			);
		const ordinary = open();
		expect(await ordinary.show()).toBe(url);
		const { link: displayed } = watched(undefined, () => now);
		expect(await displayed.show()).toBe(url);
		const pending = open().show();
		let copied = false;
		const copy = () =>
			displayed.copy(async (value) => {
				await clipboardText(value);
				copied = true;
			});
		const copying = copy();
		now = end;
		await ordinary.copy(async () => {
			copied = true;
		});
		expect(ordinary.signal.aborted).toBeTrue();
		expect(await pending).toBeUndefined();
		expect(await copying).toBeUndefined();
		await copy();
		expect(copied).toBe(false);
	});
}

test("a denied clipboard leaves the text available for manual selection", async () => {
	const link = fixture();
	expect(await link.show()).toBe(url);
	expect(
		await link.copy(async () => {
			throw Error(url);
		}),
	).toBe(false);
	expect(link.signal.aborted).toBe(false);
	const pending = link.copy(async () => {});
	link.close();
	expect(await pending).toBeUndefined();
});

test("a missing clipboard offers manual selection only after a successful Wan check", async () => {
	for (const allowed of [true, false]) {
		const held = Promise.withResolvers<Response>();
		const { link } = watched(() => held.promise);
		expect(await link.show()).toBe(url);
		let settled = false;
		const copying = link
			.copy(() => {
				throw Error("No clipboard");
			})
			.then((result) => {
				settled = true;
				return result;
			});
		await Bun.sleep(0);
		expect(settled).toBe(false);
		held.resolve(allowed ? Response.json(reply) : new Response(null, { status: 404 }));
		expect(await copying).toBe(allowed ? false : undefined);
		expect(link.signal.aborted).toBe(!allowed);
		link.close();
	}
});

test("an unmatched file, changed deadline or server error discloses nothing", async () => {
	for (const change of [
		{ position: 2 },
		{ revision: "old" },
		{ role: "primary" },
		{ deadline: 201 },
		{ kind: "expiry" },
		{ url: 1 },
	]) {
		const link = fixture({ ...reply, ...change });
		expect(await link.show()).toBe("");
	}
	const link = fixture(reply, 403);
	expect(await link.show()).toBe("");
});

test("distinguish a local cutoff from provider expiry, including while Jobs stays open", () => {
	expect(linkMessage(file, 100)).toContain("May expire sooner");
	expect(linkMessage(file, 200)).toBe("Link no longer kept");
	expect(linkMessage({ ...file, kind: "expiry" }, 200)).toBe("Provider link expired");
	expect(linkMessage({ ...file, state: "unavailable" }, 200)).toBe("Provider link unavailable");
});

test("do not issue a disclosure request if Jobs is already stale", async () => {
	let reads = 0;
	const send = async () => {
		reads++;
		return Response.json(reply);
	};
	for (const now of [200, null]) {
		await discloseLink("job", file, () => now, send).show();
	}
	for (const state of ["failed", "expired", "missing", "unavailable", "invalid"] as const) {
		await discloseLink("job", { ...file, state }, () => 100, send).show();
	}
	expect(reads).toBe(0);
});

test("never display an error, insecure URL or overlong text as a link", async () => {
	for (const text of [
		"Request failed",
		"http://example.test/a",
		`https://example.test/${"a".repeat(8192)}`,
	]) {
		const link = fixture({ ...reply, url: text });
		expect(await link.show()).toBe("");
	}
});

test("a delayed Show is rechecked before releasing a link that can redirect into a Wan input", async () => {
	const paths: string[] = [];
	const link = discloseLink(
		"wan",
		file,
		() => 100,
		async (path) => {
			paths.push(path);
			return path.endsWith("/watch")
				? new Response(null, { status: 404 })
				: Response.json({ ...reply, watch: true });
		},
	);
	expect(await link.show()).toBeUndefined();
	expect(paths).toEqual(["/jobs/result-link", "/jobs/result-link/watch"]);
	expect(link.signal.aborted).toBeTrue();
});

for (const reason of ["close", "revocation"]) {
	test(`a pending Wan Copy releases no text after ${reason}`, async () => {
		const held = Promise.withResolvers<Response>();
		const { link, revoke } = watched(() => held.promise);
		expect(await link.show()).toBe(url);
		const copied: string[] = [];
		const copying = link.copy(async (value) => {
			copied.push(await clipboardText(value));
		});
		if (reason === "close") link.close();
		else revoke();
		await Bun.sleep(0);
		expect(link.signal.aborted).toBeTrue();
		// A paused bearer renewal can outlive the aborted fetch.
		expect(await Promise.race([copying, Bun.sleep(0).then(() => "still waiting")])).toBeUndefined();
		held.resolve(Response.json(reply));
		expect(copied).toEqual([]);
		let writes = 0;
		await link.copy(async () => {
			writes++;
		});
		expect(writes).toBe(0);
	});
}

test("watch headers delayed past revocation cannot release a stale URL while EOF is in transit", async () => {
	const watch = Promise.withResolvers<Response>();
	const subscribed = Promise.withResolvers<void>();
	let revoked = false;
	const link = discloseLink(
		"wan",
		file,
		() => 100,
		async (path) => {
			if (path.endsWith("/watch")) {
				subscribed.resolve();
				return watch.promise;
			}
			return revoked
				? new Response(null, { status: 404 })
				: Response.json({ ...reply, watch: true });
		},
	);
	const pending = link.show();
	await subscribed.promise;
	revoked = true;
	const stream = new TransformStream<Uint8Array>();
	watch.resolve(new Response(stream.readable, { headers: { "X-Revision": "current" } }));
	try {
		expect(await pending).toBeUndefined();
	} finally {
		await stream.writable.close();
	}
});
