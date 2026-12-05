import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import shippedToapis from "../../pricing/v1/toapis.json";
import {
	decodeToapisPricingFeed,
	toapisRateExpiryMs,
} from "../../src/lib/shared/pricing/toapis-feed";
import { toapisFeed, toapisSnapshot } from "../../tests/fixtures/toapis-feed";

const ref = "refs/heads/pricing-data-toapis";
const feedPath = "pricing/v1/toapis.json";
const script = resolve(import.meta.dir, "publish.sh");

const imageModel = "doubao-seedream-5-5";
const videoModel = "seedance-2-5";
const daySeconds = 86_400;
const today = Date.now();
const simulatedDay = (daysAgo: number) =>
	new Date(today - daysAgo * daySeconds * 1000).toISOString().slice(0, 10);
const observed = (daysAgo: number, time = "00:00:00") => `${simulatedDay(daysAgo)}T${time}Z`;
type Snapshot = typeof toapisSnapshot;
const snapshot = (change: Partial<Snapshot> = {}): Snapshot => ({
	...toapisSnapshot,
	observedAt: observed(4),
	...change,
});
const observation = toapisFeed(snapshot());
/** A feed whose one model page arrived `age` seconds old. */
function aged(model: string, age: number, days: number, change: Partial<Snapshot> = {}) {
	const base = snapshot({ observedAt: observed(days), ...change });
	return toapisFeed({
		...base,
		models: Object.fromEntries(
			Object.entries(base.models).map(([key, entry]) => [
				key,
				{ ...entry, cacheAgeSeconds: key === model ? age : null },
			]),
		) as Snapshot["models"],
	});
}
// The format published before 2026-12-04, at the path the final format now uses.
const earlierFormat = {
	version: 1,
	provider: "toapis",
	observedAt: observed(5),
	creditsPerUsd: "200",
	conversionSourceUrl: "https://toapis.com/pricing",
	conversionCacheAgeSeconds: null,
	rates: [],
	gaps: [],
};

function sandboxGit(sandbox: string) {
	return function git(cwd: string, ...args: string[]) {
		const result = Bun.spawnSync(["git", ...args], {
			cwd,
			env: { PATH: process.env.PATH, HOME: sandbox },
			stdout: "pipe",
			stderr: "pipe",
		});
		if (!result.success) throw new Error(result.stderr.toString());
		return result.stdout.toString().trimEnd();
	};
}

function publisher(sandbox: string, local: string) {
	return function publish(value: unknown) {
		return Bun.spawnSync(["bash", script, "toapis"], {
			cwd: local,
			env: {
				PATH: process.env.PATH,
				HOME: sandbox,
				GITHUB_STEP_SUMMARY: resolve(sandbox, "summary.md"),
			},
			stdin: new TextEncoder().encode(JSON.stringify(value)),
			stdout: "pipe",
			stderr: "pipe",
		});
	};
}

/** A sandbox remote and publisher, with `seed` to push a data branch holding these files. */
function sandboxed(name: string) {
	const sandbox = mkdtempSync(resolve(tmpdir(), `siluet-toapis-${name}-`));
	const remote = resolve(sandbox, "remote");
	const local = resolve(sandbox, "publisher");
	const git = sandboxGit(sandbox);
	git(sandbox, "init", "--bare", remote);
	git(sandbox, "init", "--bare", local);
	git(local, "remote", "add", "origin", remote);
	function seed(files: Record<string, unknown>) {
		const work = resolve(sandbox, "seed");
		git(sandbox, "init", "-q", work);
		for (const [path, value] of Object.entries(files)) {
			Bun.spawnSync(["mkdir", "-p", resolve(work, path, "..")]);
			writeFileSync(
				resolve(work, path),
				typeof value === "string" ? value : `${JSON.stringify(value)}\n`,
			);
		}
		git(work, "add", "-A", ".");
		git(
			work,
			"-c",
			"user.name=seed",
			"-c",
			"user.email=seed@example.invalid",
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			"seed",
		);
		git(work, "push", "-q", remote, `HEAD:${ref}`);
		rmSync(work, { recursive: true, force: true });
		return git(remote, "rev-parse", ref);
	}
	return {
		sandbox,
		remote,
		git,
		seed,
		publish: publisher(sandbox, local),
	};
}

function inSandbox(name: string, body: (box: ReturnType<typeof sandboxed>) => void) {
	const box = sandboxed(name);
	try {
		body(box);
	} finally {
		rmSync(box.sandbox, { recursive: true, force: true });
	}
}

function validate(feed: unknown) {
	return Bun.spawnSync(
		[
			"jq",
			"-RsceS",
			"-L",
			import.meta.dir,
			"-f",
			resolve(import.meta.dir, "providers/toapis/publish.jq"),
		],
		{ stdin: new TextEncoder().encode(JSON.stringify(feed)), stdout: "pipe", stderr: "pipe" },
	);
}

test("the bundled feed decodes unchanged and passes the publisher's validator", () => {
	// The bundle is the published canonical JSON; compare decoded structure, not key order.
	expect<unknown>(decodeToapisPricingFeed(shippedToapis)).toEqual(shippedToapis);
	const output = validate(shippedToapis);
	expect(output.success).toBe(true);
	expect(JSON.parse(output.stdout.toString())).toEqual(shippedToapis);
});

test(
	"publishes one ToAPIs feed and preserves the last good observation on invalid or stale input",
	() =>
		inSandbox("publish", (box) => {
			const { git, publish, remote } = box;
			const summary = resolve(box.sandbox, "summary.md");

			const expired = publish(
				toapisFeed(
					snapshot({ conversion: { cacheAgeSeconds: 30 * daySeconds, receiptDelaySeconds: 0 } }),
				),
			);
			expect(expired.stderr.toString()).toMatch(/expired/i);
			expect(git(remote, "for-each-ref")).toBe("");

			const firstPublish = publish(observation);
			if (!firstPublish.success) throw new Error(firstPublish.stderr.toString());
			expect(firstPublish.stdout.toString()).toContain(
				`::notice title=Pricing published::ToAPIs pricing published: observed ${observation.observedAt}.`,
			);
			expect(readFileSync(summary, "utf8")).toContain("ToAPIs pricing published");
			const first = git(remote, "rev-parse", ref);
			expect(git(remote, "for-each-ref", "--format=%(refname)")).toBe(ref);
			expect(git(remote, "ls-tree", "-r", "--name-only", ref)).toBe(feedPath);
			expect(JSON.parse(git(remote, "show", `${ref}:${feedPath}`))).toEqual(observation);

			expect(publish(observation).stdout.toString()).toContain("ToAPIs pricing is unchanged.");
			const sameDay = publish(toapisFeed(snapshot({ observedAt: observed(4, "10:30:00") })));
			expect(sameDay.exitCode).toBe(0);
			expect(sameDay.stdout.toString()).toContain(
				"::notice title=Pricing not published::ToAPIs pricing was already published today.",
			);
			expect(git(remote, "rev-parse", ref)).toBe(first);

			const next = toapisFeed(snapshot({ observedAt: observed(3) }));
			expect(publish(next).exitCode).toBe(0);
			const second = git(remote, "rev-parse", ref);
			expect(git(remote, "rev-parse", `${ref}^`)).toBe(first);
			expect(JSON.parse(git(remote, "show", `${ref}:${feedPath}`))).toEqual(next);

			for (const [bad, reason] of [
				[
					toapisFeed(
						snapshot({
							observedAt: observed(2),
							conversion: { cacheAgeSeconds: null, receiptDelaySeconds: daySeconds + 1 },
						}),
					),
					/rollback/i,
				],
				[aged(imageModel, daySeconds + 1, 2), /rollback/i],
				[aged(videoModel, daySeconds + 1, 2), /rollback/i],
				[aged(imageModel, 30 * daySeconds, 2), /expired/i],
			] as const) {
				expect(publish(bad).stderr.toString()).toMatch(reason);
				expect(git(remote, "rev-parse", ref)).toBe(second);
			}
			const newer = toapisFeed(snapshot({ observedAt: observed(2) }));
			for (const candidate of [
				observation,
				{ ...newer, provider: "poyo" },
				{ ...newer, rows: newer.rows.slice(1) },
				{ ...newer, rows: newer.rows.map((row) => ({ ...row, usd: "0" })) },
				{ ...newer, observedAt: "2026-02-30T00:00:00Z" },
				{ ...newer, observedAt: "2099-01-01T00:00:00Z" },
				{ ...earlierFormat, observedAt: newer.observedAt },
				{ ...newer, version: 1 },
			]) {
				expect(publish(candidate).success).toBe(false);
				expect(git(remote, "rev-parse", ref)).toBe(second);
			}
			expect(JSON.parse(git(remote, "show", `${ref}:${feedPath}`))).toEqual(next);
		}),
	30_000,
);

test(
	"a model missing from a later run is a gap, not a rollback",
	() =>
		inSandbox("gap", (box) => {
			const { git, publish, remote } = box;
			const withFlux = (days: number, gaps = {}) => {
				const base = snapshot({ observedAt: observed(days) });
				const present = Object.keys(gaps).length === 0;
				return toapisFeed({
					...base,
					models: {
						...base.models,
						...(present && {
							"flux-2-pro": {
								source: "flux-2-pro",
								unit: "request",
								cacheAgeSeconds: null,
								receiptDelaySeconds: 0,
								references: { covered: 0 },
							},
						}),
					} as Snapshot["models"],
					gaps,
					rates: [
						...base.rates,
						...(present ? [{ model: "flux-2-pro", tier: { resolution: "1K" }, usd: "0.025" }] : []),
					],
				});
			};
			expect(publish(withFlux(4)).success).toBe(true);
			const gap = withFlux(3, { "flux-2-pro": "changed" });
			const result = publish(gap);
			if (!result.success) throw new Error(result.stderr.toString());
			expect(JSON.parse(git(remote, "show", `${ref}:${feedPath}`))).toEqual(gap);
			expect(publish(withFlux(2)).success).toBe(true);
		}),
	30_000,
);

test(
	"publishes onto an emptied data branch and keeps its history",
	() =>
		inSandbox("empty", (box) => {
			const { git, publish, remote, seed } = box;
			const emptied = seed({});
			expect(git(remote, "ls-tree", "-r", "--name-only", ref)).toBe("");
			const result = publish(observation);
			if (!result.success) throw new Error(result.stderr.toString());
			expect(git(remote, "rev-parse", `${ref}^`)).toBe(emptied);
			expect(git(remote, "ls-tree", "-r", "--name-only", ref)).toBe(feedPath);
			expect(JSON.parse(git(remote, "show", `${ref}:${feedPath}`))).toEqual(observation);
		}),
	30_000,
);

test.each([
	[
		"the earlier v1 and v2 files",
		{ [feedPath]: earlierFormat, "pricing/v2/toapis.json": earlierFormat },
		"Unexpected contents",
	],
	["the earlier format at the final path", { [feedPath]: earlierFormat }, "Invalid ToAPIs"],
	[
		"a foreign file beside the feed",
		{ [feedPath]: observation, "pricing/v1/notes.txt": "extra\n" },
		"Unexpected contents",
	],
	["a feed at another path", { "pricing/toapis.json": observation }, "Unexpected contents"],
] as const)(
	"refuses a data branch with %s",
	(_reason, files, message) =>
		inSandbox("foreign", (box) => {
			const { git, publish, remote, seed } = box;
			const seeded = seed(files);
			const result = publish(toapisFeed(snapshot({ observedAt: observed(3) })));
			expect(result.success).toBe(false);
			expect(result.stderr.toString()).toContain(message);
			expect(git(remote, "rev-parse", ref)).toBe(seeded);
		}),
	30_000,
);

test("the TypeScript decoder and jq agree on the feed's shape", () => {
	const [row, ...rows] = observation.rows;
	const model = observation.models[imageModel];
	const candidates = [
		[observation, true],
		[aged(imageModel, 9, 4, { conversion: { cacheAgeSeconds: 3, receiptDelaySeconds: 4 } }), true],
		[{ ...observation, observedAt: observation.observedAt.replace("Z", ".125Z") }, false],
		[{ ...observation, observedAt: observation.observedAt.replace("Z", "+00:00") }, false],
		[{ ...observation, conversion: { cacheAgeSeconds: null, receiptDelaySeconds: 2.5 } }, false],
		[{ ...observation, conversion: { cacheAgeSeconds: -1, receiptDelaySeconds: 0 } }, false],
		[{ ...observation, conversion: null }, false],
		[{ ...observation, rows: [{ ...row, usd: "0.0160001" }, ...rows] }, false],
		[{ ...observation, rows: [{ ...row, model: 2 }, ...rows] }, false],
		[{ ...observation, rows: [{ ...row, tier: 1.5 }, ...rows] }, false],
		[{ ...observation, rows: [row, row, ...rows] }, false],
		[{ ...observation, rows: rows.filter((entry) => entry.model === row.model) }, false],
		[
			{
				...observation,
				tables: { ...observation.tables, model: [videoModel, imageModel, videoModel] },
			},
			false,
		],
		[
			{
				...observation,
				tables: { ...observation.tables, tier: [...observation.tables.tier, { resolution: "1k" }] },
			},
			false,
		],
		[
			{
				...observation,
				tables: {
					...observation.tables,
					tier: [{ resolution: "4K!" }, ...observation.tables.tier.slice(1)],
				},
			},
			false,
		],
		[
			{
				...observation,
				models: {
					...observation.models,
					[imageModel]: { ...model, references: { covered: 0, usdEach: "0" } },
				},
			},
			false,
		],
		[
			{
				...observation,
				models: { ...observation.models, [imageModel]: { ...model, unit: "image" } },
			},
			false,
		],
		[
			{
				...observation,
				models: {
					...observation.models,
					[videoModel]: { ...observation.models[videoModel], references: { covered: 0 } },
				},
			},
			false,
		],
		[{ ...observation, gaps: { [imageModel]: "changed" } }, false],
		[{ ...observation, gaps: { "flux-2-pro": "skipped" } }, false],
		[{ ...observation, gaps: { "flux-2-pro": "unavailable" } }, true],
		[earlierFormat, false],
	] as const;
	for (const [feed, valid] of candidates) {
		expect([feed, validate(feed).success]).toEqual([feed, valid]);
		expect([feed, Boolean(decodeToapisPricingFeed(feed))]).toEqual([feed, valid]);
	}
});

function freshness(next: unknown, previous: unknown) {
	const sandbox = mkdtempSync(resolve(tmpdir(), "siluet-toapis-order-"));
	const files = {
		candidate: resolve(sandbox, "candidate.json"),
		previous: resolve(sandbox, "previous.json"),
	};
	writeFileSync(files.candidate, `${JSON.stringify(next)}\n`);
	writeFileSync(files.previous, `${JSON.stringify(previous)}\n`);
	const result = Bun.spawnSync(
		[
			"jq",
			"-en",
			"--slurpfile",
			"candidate",
			files.candidate,
			"--slurpfile",
			"previous",
			files.previous,
			"--arg",
			"now",
			observed(0),
			"-f",
			resolve(import.meta.dir, "providers/toapis/freshness.jq"),
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	rmSync(sandbox, { recursive: true, force: true });
	return result;
}

test("checks each page's observation against the same page in the published feed", () => {
	const previous = aged(imageModel, 2 * daySeconds, 4);
	expect(freshness(aged(videoModel, 1.5 * daySeconds, 3), previous).stderr.toString()).toContain(
		"rollback",
	);
	expect(freshness(aged(imageModel, 0, 3), previous).success).toBe(true);
	expect(freshness(aged(imageModel, 3.5 * daySeconds, 3), previous).stderr.toString()).toContain(
		"rollback",
	);
});

test("a model named conversion cannot hide expiry of the conversion page", () => {
	const feed = toapisFeed(
		snapshot({
			conversion: { cacheAgeSeconds: 30 * daySeconds, receiptDelaySeconds: 0 },
			models: {
				...toapisSnapshot.models,
				conversion: { ...toapisSnapshot.models[imageModel], source: "conversion" },
			},
			rates: [...toapisSnapshot.rates, { model: "conversion", tier: {}, usd: "1" }],
		}),
	);
	const decoded = decodeToapisPricingFeed(feed);
	if (!decoded) throw new Error("The feed must decode before freshness is checked.");
	expect(toapisRateExpiryMs(decoded, "conversion")).toBe(Date.parse(feed.observedAt));
	expect(validate(feed).success).toBe(true);
	expect(freshness(feed, null).stderr.toString()).toContain("expired");
});
