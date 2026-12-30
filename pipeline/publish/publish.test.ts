import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelSpec } from "../../src/lib/core/model";
import { drivers } from "../../src/lib/providers";
import { openCatalog, readFrom } from "../../src/lib/server/catalog/catalog";
import {
	sampleCatalog,
	sampleModel,
	withIndex,
	writeFiles,
} from "../../src/lib/server/catalog/catalog.fixture";
import { loadProviders } from "../providers";
import { type Built, readPrevious, writeCatalog } from "../write";
import { type Git, openGit, readBranch } from "./branch";
import { copy } from "./copy";
import { publish } from "./push";
import { trusted } from "./receive";

const providers = [{ provider: "poyo", license: "Terms" }];
const [day1, day2] = ["2025-01-01T00:00:00.000Z", "2025-01-02T00:00:00.000Z"] as const;

let root: string;
let work: string;
let git: Git;
let to: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "publish-"));
	to = join(root, "remote.git");
	({ git, folder: work } = await openGit());
	await git(["init", "--quiet", "--bare", to]);
	await writeFiles(join(root, "bundled"), sampleCatalog([], day1));
});
afterEach(async () => {
	await rm(root, { recursive: true });
	await rm(work, { recursive: true });
});

const built = (models: ModelSpec[], readAt: string): Built => ({
	provider: "poyo",
	models: models.map((model) => ({ ...model, source: { ...model.source, readAt } })),
	evidence: models.map(({ provider, operation, id }) => ({
		model: { provider, operation, id },
		path: [],
		url: "https://example.com",
		readAt,
		hash: "1",
		quote: "",
	})),
	changes: { added: [], changed: [], withdrawn: [], kept: [] },
	notes: [],
	license: "Terms",
});
async function build(name: string, models: ModelSpec[], date: string) {
	const folder = join(root, name);
	await writeCatalog(folder, [built(models, date)], date);
	return folder;
}
const push = (folder: string, base = "") =>
	publish({ folder, providers, base, bundled: join(root, "bundled"), to });
const log = async () =>
	String(await git(["--git-dir", to, "log", "--format=%an: %s", "catalog"]))
		.trim()
		.split("\n");

test("publishes a first catalog, then only real changes", async () => {
	const start = await build("first", [sampleModel("one")], day1);
	expect(await push(start)).toBe("published");
	const published = await readBranch(git, to);
	expect([...(published?.files.keys() ?? [])].sort()).toEqual([
		"changes/2025-01-01.json",
		"index.json",
		"poyo/LICENSE",
		"poyo/evidence.json",
		"poyo/models.json",
	]);
	for (const [path, content] of published?.files ?? [])
		expect(content).toEqual(await readFile(join(start, path)));

	const base = published?.commit;
	expect(await push(await build("again", [sampleModel("one")], day2), base)).toBe("unchanged");
	expect((await readBranch(git, to))?.commit).toBe(base ?? "");

	const more = await build("more", [sampleModel("one"), sampleModel("two")], day2);
	expect(await push(more, base)).toBe("published");
	// The app shows the dates, so they are brought up to date once a week.
	const day9 = "2025-01-09T00:00:00.000Z";
	const same = [sampleModel("one"), sampleModel("two")];
	const tip = (await readBranch(git, to))?.commit;
	const nothingRead = await build("nothing-read", same, day2);
	await writeCatalog(nothingRead, [built(same, day2)], day9);
	await rm(join(nothingRead, "changes/2025-01-02.json"));
	expect(await push(nothingRead, tip)).toBe("unchanged");
	expect(await push(await build("later", same, day9), tip)).toBe("published");
	expect(await log()).toEqual([
		"github-actions[bot]: chore(catalog): publish the build of 2025-01-09",
		"github-actions[bot]: chore(catalog): publish the build of 2025-01-02",
		"github-actions[bot]: chore(catalog): publish the build of 2025-01-01",
	]);
	const next = await readBranch(git, to);
	expect([...(next?.files.keys() ?? [])]).not.toContain("changes/2025-01-01.json");

	// The published files are what the next build compares with.
	const folder = join(root, "previous");
	await writeFiles(
		folder,
		Object.fromEntries([...(next?.files ?? [])].map(([path, content]) => [path, String(content)])),
	);
	expect((await readPrevious([folder], "poyo")).models.map(({ id }) => id)).toEqual(["one", "two"]);
});

test("publishes the bundled catalog with the real licenses, and the app reads it", async () => {
	const loaded = await loadProviders();
	const real = trusted(loaded);
	expect(real.some(({ license }) => license)).toBe(true);
	const write = async (name: string, date: string, change?: (models: ModelSpec[]) => void) => {
		const all = await Promise.all(
			loaded.map(async ({ source: { provider }, license }): Promise<Built> => {
				const file = join(import.meta.dir, "../../catalog", provider, "models.json");
				const { models } = JSON.parse(await readFile(file, "utf8"));
				change?.(models);
				return { ...built(models, date), provider, license };
			}),
		);
		await writeCatalog(join(root, name), all, date);
		return { folder: join(root, name), models: all.flatMap(({ models }) => models) };
	};
	const send = (folder: string, base = "") => publish({ folder, providers: real, base, to });

	expect(await send((await write("first", day1)).folder)).toBe("published");
	const base = (await readBranch(git, to))?.commit;
	expect(await send((await write("again", day2)).folder, base)).toBe("unchanged");
	const next = await write("price", day2, ([model]) => {
		if (model?.price) model.price.text = "Another price";
	});
	expect(await send(next.folder, base)).toBe("published");

	const published = await readBranch(git, to);
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch({ url }) {
			const { pathname } = new URL(url);
			if (pathname.endsWith("/commits/catalog")) return new Response(published?.commit);
			const content = published?.files.get(pathname.split(`/${published.commit}/`)[1] ?? "");
			return new Response(content && Buffer.from(content), { status: content ? 200 : 404 });
		},
	});
	try {
		const bundled = join(root, "bundled");
		await writeFiles(bundled, sampleCatalog([sampleModel("one")], day1));
		const catalog = await openCatalog({
			drivers,
			folder: join(root, "saved"),
			bundled,
			fetch: (url, init) => fetch(new URL(new URL(url).pathname, server.url), init),
		});
		expect(await catalog.refresh()).toEqual({ result: "updated" });
		expect(catalog.models).toEqual(next.models);
	} finally {
		await server.stop(true);
	}
});

test("of two runs at once, one publishes and the other gives way", async () => {
	const race = async (day: string, base: string) =>
		(
			await Promise.all(
				["left", "right"].map(async (id) => {
					const models = [sampleModel("both"), sampleModel(id + day.slice(0, 10))];
					return push(await build(`${id}-${day}`, models, day), base);
				}),
			)
		).sort();
	expect(await race(day1, "")).toEqual(["overtaken", "published"]);
	const first = await readBranch(git, to);
	expect(await race(day2, first?.commit ?? "")).toEqual(["overtaken", "published"]);
	expect(await log()).toHaveLength(2);

	// A build that compared with an earlier catalog could bring back a withdrawn model.
	const late = await build("late", [sampleModel("late")], day2);
	expect(await push(late, first?.commit)).toBe("overtaken");
	expect(await push(late)).toBe("overtaken");
	expect(await log()).toHaveLength(2);
});

test("refuses a catalog in which a provider lost more than half of its models", async () => {
	const models = ["a", "b", "c", "d"].map((id) => sampleModel(id));
	await push(await build("all", models, day1));
	const base = (await readBranch(git, to))?.commit;
	// Other models in their place do not make up for it.
	const few = ["a", "x", "y", "z"].map((id) => sampleModel(id));
	expect(push(await build("few", few, day2), base)).rejects.toThrow("lose 3 of its 4 models");
	expect((await readBranch(git, to))?.commit).toBe(base ?? "");
	expect(await push(await build("half", models.slice(0, 2), day2), base)).toBe("published");
});

test("compares a first catalog with the bundled copy", async () => {
	const models = ["a", "b", "c", "d"].map((id) => sampleModel(id));
	await writeFiles(join(root, "bundled"), sampleCatalog(models, day1));
	const few = await build("few", models.slice(0, 1), day2);
	expect(push(few)).rejects.toThrow("lose 3 of its 4 models");
	expect(await readBranch(git, to)).toBeUndefined();
	expect(await push(await build("all", models, day2))).toBe("published");
});

test("a push that fails for another reason is an error", async () => {
	await writeFile(join(to, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const folder = await build("first", [sampleModel("one")], day1);
	expect(push(folder)).rejects.toThrow("git push failed");
});

const index = async (folder: string) =>
	JSON.parse(await readFile(join(folder, "index.json"), "utf8"));
/** Changes files and gives them a matching index, as an attacker would. */
async function forge(folder: string, changes: Record<string, string>, format = 1) {
	const paths = Object.keys((await index(folder)).files);
	const files: Record<string, string> = {};
	for (const path of paths) files[path] = await readFile(join(folder, path), "utf8");
	await writeFiles(folder, withIndex({ ...files, ...changes }, day1, { format }));
}
const hostile: [string, string, (folder: string) => Promise<unknown>][] = [
	["an extra file", "Unexpected", (folder) => writeFile(join(folder, "run.sh"), "")],
	[
		"an extra file that the index names",
		"Unexpected",
		(folder) => forge(folder, { ".github/workflows/x.yml": "on: push" }),
	],
	["a missing file", "missing", (folder) => rm(join(folder, "poyo/LICENSE"))],
	[
		"a link",
		"does not belong",
		async (folder) => {
			await rm(join(folder, "poyo/LICENSE"));
			await symlink("/etc/hosts", join(folder, "poyo/LICENSE"));
		},
	],
	[
		"a huge file",
		"does not belong",
		(folder) => writeFile(join(folder, "poyo/evidence.json"), new Uint8Array(10_000_001)),
	],
	[
		"a changed file",
		"does not match",
		(folder) => writeFile(join(folder, "poyo/LICENSE"), "Other"),
	],
	[
		"a license that differs from the one in the checkout",
		"not the license in this checkout",
		(folder) => forge(folder, { "poyo/LICENSE": "Anything goes" }),
	],
	["a newer format", "newer format", (folder) => forge(folder, {}, 2)],
	["broken JSON", "JSON", (folder) => forge(folder, { "poyo/evidence.json": "[" })],
	["odd evidence", "shape", (folder) => forge(folder, { "poyo/evidence.json": "[{}]" })],
	["odd notes", "shape", (folder) => forge(folder, { "changes/2025-01-01.json": '["@all"]' })],
	[
		"a model with an odd shape",
		"shape",
		(folder) =>
			forge(folder, { "poyo/models.json": '{"provider":"poyo","models":[{"provider":"poyo"}]}' }),
	],
	[
		"a date in the future",
		"future",
		(folder) =>
			writeCatalog(folder, [built([sampleModel("one")], day1)], "2999-01-01T00:00:00.000Z"),
	],
];
test.each(hostile)("refuses %s", async (_, message, spoil) => {
	const folder = await build("first", [sampleModel("one")], day1);
	await spoil(folder);
	expect(push(folder)).rejects.toThrow(message);
	expect(await readBranch(git, to)).toBeUndefined();
});

test("the bundled copy holds only what the app reads", async () => {
	const folder = await build("first", [sampleModel("one")], day1);
	const target = join(root, "bundled");
	await writeFiles(target, { "poyo/evidence.json": "[]" });
	await copy(readFrom(folder), target);
	expect([...new Bun.Glob("**/*").scanSync(target)].sort()).toEqual([
		"index.json",
		"poyo/LICENSE",
		"poyo/models.json",
	]);
	expect(await index(target)).toMatchObject({ format: 1, builtAt: day1 });
	expect(Object.keys((await index(target)).files)).toEqual(["poyo/models.json", "poyo/LICENSE"]);
});
