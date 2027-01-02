import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drivers } from "../../providers";
import { openCatalog } from "./catalog";
import { sampleCatalog, sampleModel, withIndex, writeFiles } from "./catalog.fixture";

const [day1, day2, day3] = [1, 2, 3].map((day) => `2030-01-0${day}T00:00:00.000Z`) as [
	string,
	string,
	string,
];
const first = "a".repeat(40);
const second = "b".repeat(40);

/** What the loopback server publishes: the files of each commit, and the newest commit. */
let commits: Record<string, Record<string, string>>;
let tip: string;
let asked: { path: string; headers: Headers }[];
let answer: ((path: string) => Response | undefined) | undefined;
const server = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	fetch(request) {
		const path = new URL(request.url).pathname;
		asked.push({ path, headers: request.headers });
		const special = answer?.(path);
		if (special) return special;
		if (path === "/api.github.com/repos/edbfi/siluet/commits/catalog") return new Response(tip);
		const [, commit = "", file = ""] =
			path.match(/^\/raw\.githubusercontent\.com\/edbfi\/siluet\/([^/]+)\/(.+)$/) ?? [];
		const content = commits[commit]?.[file];
		return content === undefined
			? new Response("Not found", { status: 404 })
			: new Response(content);
	},
});
afterAll(() => server.stop(true));

let root: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "catalog-"));
	commits = {};
	tip = first;
	asked = [];
	answer = undefined;
	await writeFiles(join(root, "bundled"), sampleCatalog([sampleModel("bundled")], day1));
});
afterEach(() => rm(root, { recursive: true }));

const online = (url: string, init: RequestInit) =>
	fetch(url.replace("https://", server.url.href), init);
const offline = () => Promise.reject(new Error("No network"));
const saved = () => join(root, "saved");
const open = (fetch: typeof online = online, timeoutMs?: number) =>
	openCatalog({ drivers, folder: saved(), bundled: join(root, "bundled"), fetch, timeoutMs });
const ids = ({ models }: Awaited<ReturnType<typeof open>>) => models.map(({ id }) => id);

test("only actions that fit the driver's operation appear in the catalog", async () => {
	const actions = ["zoom-in", "a/b", "high--variation", "", "{action}", "x".repeat(41)];
	const models = actions.map((action, index) =>
		sampleModel(String(index), { operation: `paint.${action}.now` }),
	);
	await writeFiles(join(root, "bundled"), sampleCatalog(models, day1));
	const catalog = await openCatalog({
		drivers: [
			{ id: "poyo", operations: { "paint.{action}.now": { route: "POST /paint/{action}" } } },
		],
		folder: saved(),
		bundled: join(root, "bundled"),
		fetch: offline,
	});
	expect(ids(catalog)).toEqual(["0"]);
});

test("a first start works offline", async () => {
	const catalog = await open(offline);
	expect(ids(catalog)).toEqual(["bundled"]);
	expect(catalog.builtAt).toBe(day1);
	expect(await catalog.refresh()).toEqual({ result: "failed", reason: "No network" });
	expect(ids(catalog)).toEqual(["bundled"]);
	expect(catalog.needsUpdate).toBe(false);
});

test("gets a newer catalog from one commit and still has it after a restart", async () => {
	commits[first] = sampleCatalog([sampleModel("next")], day2);
	const catalog = await open();
	expect(asked).toEqual([]);
	const results = await Promise.all([catalog.refresh(), catalog.refresh()]);
	expect(results).toEqual([{ result: "updated" }, { result: "updated" }]);
	expect(ids(catalog)).toEqual(["next"]);
	expect(catalog.builtAt).toBe(day2);
	expect(asked.map(({ path }) => path.split("/").slice(4).join("/"))).toEqual([
		"siluet/commits/catalog",
		`${first}/index.json`,
		`${first}/poyo/models.json`,
		`${first}/poyo/LICENSE`,
	]);
	for (const { headers } of asked) {
		expect(headers.get("user-agent")).toBe("siluet");
		expect(headers.has("cookie") || headers.has("authorization")).toBe(false);
	}

	const restarted = await open();
	expect(ids(restarted)).toEqual(["next"]);
	asked = [];
	expect(await restarted.refresh()).toEqual({ result: "unchanged" });
	expect(asked).toHaveLength(1);

	tip = second;
	commits[second] = sampleCatalog([sampleModel("later")], day3);
	expect(await restarted.refresh()).toEqual({ result: "updated" });
	expect(await readdir(saved())).toEqual([second]);
	expect(ids(await open(offline))).toEqual(["later"]);
});

test("prefers the bundled catalog when it is newer than the saved and the published one", async () => {
	commits[first] = sampleCatalog([sampleModel("next")], day2);
	await (await open()).refresh();
	await writeFiles(join(root, "bundled"), sampleCatalog([sampleModel("bundled")], day3));
	const catalog = await open();
	expect(ids(catalog)).toEqual(["bundled"]);
	asked = [];
	expect(await catalog.refresh()).toEqual({ result: "unchanged" });
	expect(asked.map(({ path }) => path.split("/").at(-1))).toEqual(["catalog", "index.json"]);
	expect(ids(catalog)).toEqual(["bundled"]);
});

test("ignores a damaged saved catalog and replaces it", async () => {
	commits[first] = sampleCatalog([sampleModel("next")], day2);
	await (await open()).refresh();
	await writeFile(join(saved(), first, "poyo/models.json"), "{");
	const catalog = await open();
	expect(ids(catalog)).toEqual(["bundled"]);
	expect(await catalog.refresh()).toEqual({ result: "updated" });
	expect(ids(await open(offline))).toEqual(["next"]);
});

test("ignores what an interrupted update left behind", async () => {
	await writeFiles(join(saved(), "partial"), { "poyo/models.json": "{", "poyo/other": "" });
	commits[first] = sampleCatalog([sampleModel("next")], day2);
	const catalog = await open();
	expect(ids(catalog)).toEqual(["bundled"]);
	expect(await catalog.refresh()).toEqual({ result: "updated" });
	expect((await readdir(join(saved(), first, "poyo"))).sort()).toEqual(["LICENSE", "models.json"]);
});

const good = sampleCatalog([sampleModel("next")], day2);
const models = good["poyo/models.json"] ?? "";
const refused: [string, Record<string, string>][] = [
	["a changed file", { ...good, "poyo/models.json": models.replace("2 credits", "1 credits") }],
	["a file longer than announced", { ...good, "poyo/models.json": `${models} ` }],
	["half an update", { "index.json": good["index.json"] ?? "", "poyo/models.json": models }],
	["an index that is not JSON", { ...good, "index.json": "<html>" }],
	["an index without a date", sampleCatalog([sampleModel("next")], "tomorrow")],
	["no models", sampleCatalog([], day2)],
	["only models it cannot use", sampleCatalog([sampleModel("a", { operation: "sing" })], day2)],
	["a model twice", sampleCatalog([sampleModel("a"), sampleModel("a")], day2)],
	["another provider's model", sampleCatalog([sampleModel("a", { provider: "toapis" })], day2)],
	["a model without options", sampleCatalog([{ ...sampleModel("a"), input: [] }], day2)],
	[
		"a schema with a wrong part",
		sampleCatalog(
			[{ ...sampleModel("a"), input: { type: "object", properties: { size: { enum: "big" } } } }],
			day2,
		),
	],
	[
		"a price rule it does not know",
		sampleCatalog(
			[{ ...sampleModel("a"), price: { ...sampleModel("a").price, rule: { kind: "code" } } }],
			day2,
		),
	],
];
test.each(refused)("keeps the current catalog when it gets %s", async (_, files) => {
	commits[first] = files;
	const catalog = await open();
	expect(await catalog.refresh()).toMatchObject({ result: "failed" });
	expect(ids(catalog)).toEqual(["bundled"]);
	expect(ids(await open(offline))).toEqual(["bundled"]);
});

test("reports a newer format until a readable catalog is published", async () => {
	commits[first] = withIndex({ "poyo/models.bin": "?" }, day2, { format: 2 });
	const catalog = await open();
	expect(await catalog.refresh()).toEqual({ result: "needs-update" });
	expect(catalog.needsUpdate).toBe(true);
	expect(ids(catalog)).toEqual(["bundled"]);
	tip = second;
	commits[second] = good;
	expect(await catalog.refresh()).toEqual({ result: "updated" });
	expect(catalog.needsUpdate).toBe(false);
});

test("leaves out requests that no driver can send", async () => {
	const other = sampleModel("other", { operation: "sing" });
	commits[first] = sampleCatalog([other, sampleModel("next")], day2);
	const catalog = await open();
	await catalog.refresh();
	expect(ids(catalog)).toEqual(["next"]);
});

test("a slow server delays nothing and is given up on", async () => {
	commits[first] = good;
	answer = (path) =>
		path.endsWith("models.json")
			? new Response(
					new ReadableStream({ start: (stream) => stream.enqueue(new Uint8Array([123])) }),
				)
			: undefined;
	const catalog = await open(online, 200);
	const refreshed = catalog.refresh();
	expect(ids(catalog)).toEqual(["bundled"]);
	expect(await refreshed).toMatchObject({ result: "failed" });
	answer = undefined;
	expect(await catalog.refresh()).toEqual({ result: "updated" });
});

test("follows no redirect and trusts no odd commit name", async () => {
	const catalog = await open();
	answer = () => Response.redirect(`${server.url}elsewhere`);
	expect(await catalog.refresh()).toMatchObject({ result: "failed" });
	expect(asked).toHaveLength(1);
	answer = undefined;
	tip = "../../other";
	expect(await catalog.refresh()).toMatchObject({ result: "failed" });
	expect(asked).toHaveLength(2);
});
