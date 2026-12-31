import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CatalogIndex, Evidence } from "../../src/lib/core/model";
import { withIndex, writeFiles } from "../../src/lib/server/catalog/catalog.fixture";
import { buildAll } from "../build";
import { jsonCatalog } from "../formats/json-catalog";
import { billing } from "../prices/billing";
import type { Entry } from "../providers";
import { writeCatalog } from "../write";
import { branchRef, type Git, openGit, readBranch } from "./branch";
import { prepare } from "./prepare";
import { publish } from "./push";
import { receive, trusted } from "./receive";
import { composeIssue } from "./report";

const entries = ["left", "right"].map(
	(provider): Entry => ({
		source: {
			provider,
			hosts: ["api.example.com"],
			models: jsonCatalog({
				url: `https://api.example.com/${provider}`,
				operation: "generate",
				categories: { image: "image" },
			}),
			prices: billing(),
			operations: { generate: { route: "POST /submit" } },
		},
		corrections: {},
		license: "Terms",
	}),
);
const providers = trusted(entries);
const dayOf = (day: number) => `2025-01-0${day}T00:00:00.000Z`;

/** Pages with these models. Their title and description tell which day they were read. */
const pages = (day: string, ids: string[]) => async () => {
	const input_schema = { type: "object", properties: { prompt: { type: "string" } } };
	const billed = { billing: { credits: 2, unit: "request" }, examples: [] };
	const items = ids.map((model_id) => ({
		...{ model_id, title: day, description: day, category: "image", input_schema },
		...billed,
	}));
	return JSON.stringify({ data: { items } });
};
const noPages = () => Promise.reject(new Error("HTTP 503"));
const all = ["a", "b", "c", "d"];

let root: string;
let work: string;
let git: Git;
let to: string;
let bundled: string;
beforeEach(async () => {
	spyOn(console, "error").mockImplementation(() => {});
	root = await mkdtemp(join(tmpdir(), "last-"));
	to = join(root, "remote.git");
	bundled = join(root, "bundled");
	({ git, folder: work } = await openGit());
	await git(["init", "--quiet", "--bare", to]);
	await writeCatalog(
		bundled,
		await buildAll(entries, [], dayOf(1), pages("Bundled", all)),
		dayOf(1),
	);
	expect((await run(2, pages("Two", all))).outcome).toBe("published");
	expect((await run(3, pages("Three", all))).outcome).toBe("published");
});
afterEach(async () => {
	spyOn(console, "error").mockRestore();
	await rm(root, { recursive: true });
	await rm(work, { recursive: true });
});

/** One daily run: build, publish and the text of the issue. */
async function run(day: number, get: () => Promise<string>) {
	const out = join(root, `day-${day}`);
	const now = dayOf(day);
	const base = (await prepare({ out, entries, bundled, from: to, now, get })) ?? "";
	const outcome = await publish({ folder: out, providers, base, bundled, to });
	const { models, findings } = await receive(out, providers);
	const days = Object.fromEntries(
		models.map(({ provider, description }) => [provider, description]),
	);
	const notes = findings.flatMap(({ provider, notes }) =>
		notes
			.filter(({ text }) => text.includes("published catalog"))
			.map(({ text }) => [provider, text]),
	);
	return { outcome, days, notes, issue: composeIssue({ url: "", failed: false, findings }) };
}

type Texts = Record<string, string>;
async function readTexts(): Promise<Texts> {
	const published = await readBranch(git, to);
	return Object.fromEntries([...(published?.files ?? [])].map(([path, it]) => [path, String(it)]));
}
const tip = async () => (await readBranch(git, to))?.commit ?? "";

/** Runs Git inside the published repository. */
const inRemote = async (args: string[], options?: Parameters<Git>[1]) =>
	String(await git(["--git-dir", to, ...args], options)).trim();
const parentOfTip = () => inRemote(["rev-parse", "catalog^"]);

/** Puts any files on the branch, as a commit after `parent`, in place of what is there. */
async function overwrite(files: Texts, parent?: string) {
	const env = {
		GIT_INDEX_FILE: join(root, `index-${Bun.randomUUIDv7()}`),
		...{ GIT_AUTHOR_NAME: "A", GIT_AUTHOR_EMAIL: "a@example.com" },
		...{ GIT_COMMITTER_NAME: "A", GIT_COMMITTER_EMAIL: "a@example.com" },
	};
	const rows: string[] = [];
	for (const [path, input] of Object.entries(files)) {
		const hash = await inRemote(["hash-object", "-w", "--stdin"], { input });
		rows.push(`100644 ${hash}\t${path}\n`);
	}
	await inRemote(["update-index", "--index-info"], { input: rows.join(""), env });
	const tree = await inRemote(["write-tree"], { env });
	const after = parent ? ["-p", parent] : [];
	const commit = await inRemote(["commit-tree", tree, ...after, "-m", "Damage"], { env });
	await inRemote(["update-ref", branchRef, commit]);
	return commit;
}

/** Replaces the newest commit with a damaged version of it. */
const damage = async (change: (files: Texts) => Texts) =>
	overwrite(change(await readTexts()), await parentOfTip());

const without = (path: string) => (files: Texts) =>
	Object.fromEntries(Object.entries(files).filter(([name]) => name !== path));
const altered =
	(path: string, content = "{}") =>
	(files: Texts) => ({ ...files, [path]: content });
const editIndex = (edit: (index: CatalogIndex) => void) => (files: Texts) => {
	const index = JSON.parse(files["index.json"] ?? "");
	edit(index);
	return { ...files, "index.json": JSON.stringify(index) };
};
/** Changes files together with the index, so that only their shape or absence is wrong. */
const indexed = (change: (files: Texts) => Texts) => (files: Texts) =>
	withIndex(without("index.json")(change(files)), dayOf(3));

const inFormat = (format: unknown) => editIndex((index) => Object.assign(index, { format }));

const models = "left/models.json";
const [both, left] = [
	{ left: "Two", right: "Two" },
	{ left: "Two", right: "Three" },
];
const neither = { left: "Three", right: "Three" };
/** As a build writes it, but without the path of the option. */
const pathless = JSON.stringify([
	{
		model: { provider: "left", operation: "generate", id: "a" },
		...{ url: "https://example.com", readAt: dayOf(3), hash: "1", quote: "" },
	},
]);
/**
 * The damage, the days whose models a run without any page then publishes, who hears of it, and the day
 * that the evidence of `left` quotes if it is older than the models.
 */
const damages: [string, (files: Texts) => Texts, Texts, string[], string?][] = [
	["a broken index", altered("index.json", "{"), both, ["left", "right"]],
	["a missing index", without("index.json"), both, ["left", "right"]],
	[
		"an index from the future",
		editIndex((index) => {
			index.builtAt = "2999-01-01T00:00:00.000Z";
		}),
		both,
		["left", "right"],
	],
	["an index with a negative format", inFormat(-1), both, ["left", "right"]],
	["an index with a format that is text", inFormat("0"), both, ["left", "right"]],
	["an index that names nothing", () => withIndex({}, dayOf(3)), both, ["left", "right"]],
	[
		"a wrong hash for a good file",
		editIndex((index) => {
			index.files[models] = { sha256: "0".repeat(64), bytes: 1 };
		}),
		left,
		["left"],
	],
	["missing models", without(models), left, ["left"]],
	["missing models that the index does not name", indexed(without(models)), left, ["left"]],
	["models with an odd shape", indexed(altered(models)), left, ["left"]],
	[
		"an empty list of models",
		indexed(altered(models, '{"provider":"left","models":[]}')),
		left,
		["left"],
	],
	["altered evidence", altered("left/evidence.json"), neither, ["left"], "Two"],
	[
		"evidence with an odd shape",
		indexed(altered("left/evidence.json", pathless)),
		neither,
		["left"],
		"Two",
	],
	["an altered license", altered("left/LICENSE"), neither, ["left"]],
	["an unexpected file", altered("run.sh"), neither, ["left", "right"]],
	["an unexpected file in the index", indexed(altered("left/x/models.json")), neither, ["left"]],
	["an extra list of changes", indexed(altered("changes/LICENSE")), neither, ["left", "right"]],
];

test.each(damages)(
	"repairs %s on the next run",
	async (_, change, days, noted, quoted = days.left) => {
		const damaged = await damage(change);
		const repaired = await run(4, noPages);
		expect(repaired).toMatchObject({ outcome: "published", days });
		expect(repaired.notes.map(([provider]) => provider)).toEqual(noted);
		expect(repaired.issue).toContain("published catalog");
		// The damaged commit stays in the history, for a person to look at.
		expect(await parentOfTip()).toBe(damaged);
		const files = await readTexts();
		expect(Object.keys(files).sort()).toEqual(
			[...Object.keys(JSON.parse(files["index.json"] ?? "").files), "index.json"].sort(),
		);
		const evidence: Evidence[] = JSON.parse(files["left/evidence.json"] ?? "");
		const quotes = evidence.filter(({ path }) => !path.length).map(({ quote }) => quote);
		expect(quotes).toEqual(all.map(() => quoted));
	},
);

test("a byte order mark is not damage, since the app reads past it", async () => {
	await damage(indexed((files) => ({ ...files, [models]: `\ufeff${files[models]}` })));
	expect(await run(4, noPages)).toMatchObject({ days: neither, notes: [] });
});

test("the days after a repair are ordinary ones", async () => {
	await damage(altered(models));
	const same = pages("Three", all);
	expect((await run(4, same)).outcome).toBe("published");
	expect(await run(5, same)).toMatchObject({ outcome: "unchanged", notes: [], issue: undefined });
	expect((await run(6, pages("Six", all))).outcome).toBe("published");
});

test("goes back as far as needed, and to the bundled copy if no commit is good", async () => {
	const [good, bad] = [await tip(), { "index.json": "{" }];
	await overwrite(bad, await overwrite(bad, good));
	const found = await run(4, noPages);
	expect(found).toMatchObject({ outcome: "published", days: neither });
	expect(found.notes[0]?.[1]).toContain("2025-01-03");

	await overwrite(bad);
	const lost = await run(5, noPages);
	expect(lost).toMatchObject({
		outcome: "published",
		days: { left: "Bundled", right: "Bundled" },
	});
	expect(lost.notes[0]?.[1]).toContain("the copy that comes with Siluet");
});

test("a damaged catalog does not hide that most models are lost", async () => {
	const damaged = await damage(altered(models));
	const out = join(root, "few");
	const few = await buildAll(entries, [], dayOf(4), pages("Four", ["a"]));
	await writeCatalog(out, few, dayOf(4));
	await expect(publish({ folder: out, providers, base: damaged, bundled, to })).rejects.toThrow(
		"left would lose 3 of its 4 models",
	);
	expect(await tip()).toBe(damaged);
});

test("a newer format is not damage, and is never replaced", async () => {
	const newer = await damage(inFormat(2));
	await expect(run(4, pages("Four", all))).rejects.toThrow("newer format");
	const out = join(root, "older");
	await writeCatalog(out, await buildAll(entries, [], dayOf(4), pages("Four", all)), dayOf(4));
	await expect(publish({ folder: out, providers, base: newer, bundled, to })).rejects.toThrow(
		"newer format",
	);
	expect(await tip()).toBe(newer);
});

/** What is published just after the format was raised. No reader of today knows its files. */
const older = () => overwrite({ "index.json": '{"format":0}', [models]: '{"list":[]}' });

test("an older format is not damage, and the next build replaces it", async () => {
	const replaced = await older();
	const same = pages("Four", all);
	expect(await run(4, same)).toMatchObject({
		...{ outcome: "published", days: { left: "Four", right: "Four" } },
		...{ notes: [], issue: undefined },
	});
	expect(await parentOfTip()).toBe(replaced);
	expect(await run(5, same)).toMatchObject({ outcome: "unchanged", notes: [], issue: undefined });

	// The older commits in the history hide no damage to a newer one, and are no version to go back to.
	await overwrite({ "index.json": "{" }, replaced);
	const repaired = await run(6, noPages);
	expect(repaired).toMatchObject({
		outcome: "published",
		days: { left: "Bundled", right: "Bundled" },
	});
	expect(repaired.notes.map(([provider]) => provider)).toEqual(["left", "right"]);
});

test("an older format does not hide that most models are lost", async () => {
	const base = await older();
	const out = join(root, "few");
	await writeCatalog(out, await buildAll(entries, [], dayOf(4), pages("Four", ["a"])), dayOf(4));
	await expect(publish({ folder: out, providers, base, bundled, to })).rejects.toThrow(
		"left would lose 3 of its 4 models",
	);
	expect(await tip()).toBe(base);
});

test("a failure of Git is not damage", async () => {
	const out = join(root, "none");
	const get = pages("Four", all);
	const missing = join(root, "missing.git");
	await expect(prepare({ out, entries, bundled, from: missing, get })).rejects.toThrow(
		"git ls-remote",
	);

	const parent = await parentOfTip();
	const damaged = await damage(altered(models));
	await rm(join(to, "objects", parent.slice(0, 2), parent.slice(2)));
	await expect(prepare({ out, entries, bundled, from: to, get })).rejects.toThrow("git fetch");
	expect(await tip()).toBe(damaged);
});

test("a provider without a file is new, also if it was published long ago", async () => {
	await damage((files) => {
		const others = Object.entries(files).filter(([path]) => !path.startsWith("left/"));
		return indexed((rest) => rest)(Object.fromEntries(others));
	});
	const next = await run(4, noPages);
	expect(next).toMatchObject({
		outcome: "published",
		days: { left: "Bundled", right: "Three" },
		notes: [],
	});
});

test("a good catalog leaves the build as it is, byte for byte", async () => {
	const previous = join(root, "previous");
	await writeFiles(previous, await readTexts());
	for (const get of [noPages, pages("Four", all)]) {
		const expected = join(root, "expected");
		const built = await buildAll(entries, [previous, bundled], dayOf(4), get);
		await writeCatalog(expected, built, dayOf(4));
		const out = join(root, "out");
		await prepare({ out, entries, bundled, from: to, now: dayOf(4), get });
		for (const path of [
			"index.json",
			...Object.keys(JSON.parse(await readFile(join(expected, "index.json"), "utf8")).files),
		])
			expect(await readFile(join(out, path)), path).toEqual(await readFile(join(expected, path)));
	}
});
