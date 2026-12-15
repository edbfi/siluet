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

test("Show requests just one local file and Copy keeps the exact provider text", async () => {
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
			copied.push(value);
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
	expect(await copy()).toBe(true);
	link.close();
	await copy();
	expect(copied).toEqual([url]);
});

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
		const displayed = open();
		expect(await displayed.show()).toBe(url);
		const pending = open().show();
		now = end;
		expect(await pending).toBeUndefined();
		let copied = false;
		await displayed.copy(async () => {
			copied = true;
		});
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
	const pending = link.copy(async () => {});
	link.close();
	expect(await pending).toBeUndefined();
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
