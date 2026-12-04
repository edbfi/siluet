import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import shipped from "../../pricing/v1/poyo.json";
import { decodePoyoPricingFeed } from "../../src/lib/shared/pricing/poyo-feed.ts";
import h3Fixture from "../../tests/fixtures/h3-rate.json";
import pair from "../../tests/fixtures/poyo-basis-pair.json";
import derivedFixture from "../../tests/fixtures/poyo-derived-rates.json";
import { poyoFeed as base, sizedPoyoFeed } from "../../tests/fixtures/poyo-feed.ts";
import g7cFixture from "../../tests/fixtures/poyo-g7c.json";
import { canonicalJson, pricingFeedConflict } from "./local-feed.ts";
import { refreshPricingFeed } from "./refresh.ts";

const feedPath = "pricing/v1/poyo.json";
const licensePath = "pricing/v1/LICENSE.poyo";
const basisPath = "pricing/v1/poyo-basis.json";
const script = resolve(import.meta.dir, "publish.sh");
const license = resolve(import.meta.dir, "../../", licensePath);
const ref = "refs/heads/pricing-data";
const day = 86_400;

// Confirmations must be current, so they are derived from the real clock. The publication
// tests use a fixed feed, so they do not move with the shipped bundle.
let nowSeconds = Math.floor(Date.now() / 1000);
if (nowSeconds % day === 0) {
	// At 00:00:00 UTC no earlier second exists on the same day.
	await Bun.sleep(1000);
	nowSeconds += 1;
}
const iso = (seconds: number) => new Date(seconds * 1000).toISOString().replace(".000Z", "Z");
// Two distinct confirmations on the current UTC day.
const earlierToday = iso(nowSeconds - Math.min(60, nowSeconds % day));
const now = iso(nowSeconds);
const yesterday = iso(nowSeconds - day);

const fresh = { ...base, confirmedAt: now };
const newRevision = "abcdef0123456789abcdef0123456789abcdef01";
const newSource = iso(Date.parse(base.sourceDate) / 1000 + 1);

let sandbox: string;
let remote: string;
let local: string;
let summary: string;

beforeEach(() => {
	sandbox = mkdtempSync(resolve(tmpdir(), "siluet-pricing-"));
	remote = resolve(sandbox, "remote");
	local = resolve(sandbox, "local");
	summary = resolve(sandbox, "summary.md");
	git(sandbox, "init", "--bare", remote);
	git(sandbox, "init", "--bare", local);
	git(local, "remote", "add", "origin", remote);
});

afterEach(() => {
	rmSync(sandbox, { recursive: true, force: true });
});

/**
 * The sandbox's git: without the background `maintenance` that each fetch and push would
 * otherwise start, which a run's throwaway repositories never need.
 */
const sandboxGitEnv = () => ({
	PATH: process.env.PATH,
	HOME: sandbox,
	GIT_CONFIG_COUNT: "1",
	GIT_CONFIG_KEY_0: "maintenance.auto",
	GIT_CONFIG_VALUE_0: "false",
});

function git(cwd: string, ...args: string[]) {
	const result = Bun.spawnSync(["git", ...args], {
		cwd,
		env: sandboxGitEnv(),
		stdout: "pipe",
		stderr: "pipe",
	});
	if (!result.success) throw new Error(result.stderr.toString());
	return result.stdout.toString();
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const digests = { "z-image": "0".repeat(64) };

/** The basis the collector pairs with a feed: its revision and canonical digest, no LF. */
function basisFor(feed: unknown, extra: Record<string, string> = digests) {
	const { revision } = feed as { revision?: unknown };
	return { revision, feedSha256: sha256(canonicalJson(feed)), digests: extra };
}

/**
 * Run the publisher with the handoff as a file on stdin, as the workflow does. A feed object is
 * handed off with the basis that pairs with it; a string is handed off as it is.
 */
function publish(value: unknown, licensePath = license, basis = basisFor(value)) {
	const input = resolve(sandbox, "input.json");
	writeFileSync(input, typeof value === "string" ? value : JSON.stringify({ feed: value, basis }));
	const result = Bun.spawnSync(["bash", script, "poyo", licensePath], {
		cwd: local,
		env: { ...sandboxGitEnv(), GITHUB_STEP_SUMMARY: summary },
		stdin: Bun.file(input),
		stdout: "pipe",
		stderr: "pipe",
	});
	return { ...result, out: result.stdout.toString(), err: result.stderr.toString() };
}

function head() {
	return git(remote, "rev-parse", ref).trim();
}

function blob(path: string, at = ref) {
	return git(remote, "rev-parse", `${at}:${path}`).trim();
}

function show(path: string, at = ref) {
	return git(remote, "show", `${at}:${path}`);
}

/** Write a data branch commit as an earlier publisher would have left it. */
function seed(files: Record<string, string>) {
	const index = resolve(sandbox, "seed-index");
	const env = { ...sandboxGitEnv(), GIT_INDEX_FILE: index };
	const run = (args: string[], stdin?: string) => {
		const result = Bun.spawnSync(["git", ...args], {
			cwd: remote,
			env,
			stdin: stdin === undefined ? undefined : new TextEncoder().encode(stdin),
			stdout: "pipe",
			stderr: "pipe",
		});
		if (!result.success) throw new Error(result.stderr.toString());
		return result.stdout.toString().trim();
	};
	rmSync(index, { force: true });
	for (const [path, content] of Object.entries(files)) {
		const id = run(["hash-object", "-w", "--stdin"], content);
		run(["update-index", "--add", "--cacheinfo", `100644,${id},${path}`]);
	}
	const tree = run(["write-tree"]);
	const parent = Bun.spawnSync(["git", "rev-parse", "--verify", "--quiet", ref], { cwd: remote });
	const parents = parent.success ? ["-p", parent.stdout.toString().trim()] : [];
	const commit = run(
		["-c", "user.name=seed", "-c", "user.email=seed@example.test", "commit-tree", tree, ...parents],
		"seed",
	);
	run(["update-ref", ref, commit]);
	return commit;
}

const licenseText = new TextDecoder("utf-8", { ignoreBOM: true }).decode(readFileSync(license));

/** The branch as the last publish of `feed` left it: the license, the feed and its basis. */
function seedFeed(feed: unknown, basis: unknown = basisFor(feed)) {
	return seed({
		[licensePath]: licenseText,
		[feedPath]: `${canonicalJson(feed)}\n`,
		[basisPath]: `${canonicalJson(basis)}\n`,
	});
}

test("bundles the feed as published: canonical JSON the shared decoder keeps whole", () => {
	expect(canonicalJson(decodePoyoPricingFeed(shipped))).toBe(canonicalJson(shipped));
	expect(readFileSync(resolve(import.meta.dir, "../..", feedPath), "utf8")).toBe(
		`${canonicalJson(shipped)}\n`,
	);
});

describe("PoYo publication", () => {
	test("bootstraps the feed with its license and basis and reruns as a no-op", () => {
		const first = publish(fresh);
		if (!first.success) throw new Error(first.err);
		expect(git(remote, "ls-tree", "-r", "--name-only", ref).split("\n").filter(Boolean)).toEqual([
			licensePath,
			basisPath,
			feedPath,
		]);
		expect(show(basisPath)).toBe(`${canonicalJson(basisFor(fresh))}\n`);
		expect(show(licensePath)).toBe(licenseText);
		expect(JSON.parse(show(feedPath))).toEqual(fresh);
		expect(show(feedPath)).toEndWith("}\n");
		expect(first.out).toContain("::notice title=Pricing published::PoYo pricing published");
		expect(readFileSync(summary, "utf8")).toContain(`confirmed ${now}`);
		const published = head();
		const rerun = publish(fresh);
		expect(rerun.exitCode).toBe(0);
		expect(rerun.out).toContain("::notice title=Pricing not published::PoYo pricing is unchanged.");
		expect(head()).toBe(published);
	});

	test("publishes onto an emptied data branch and keeps its history", () => {
		const emptied = seed({});
		const result = publish(fresh);
		if (!result.success) throw new Error(result.err);
		expect(git(remote, "rev-parse", `${ref}^`).trim()).toBe(emptied);
		expect(JSON.parse(show(feedPath))).toEqual(fresh);
		expect(JSON.parse(show(basisPath))).toEqual(basisFor(fresh));
	});

	test("a later day's confirmation publishes", () => {
		const seeded = seedFeed({ ...fresh, confirmedAt: yesterday });
		const result = publish(fresh);
		if (!result.success) throw new Error(result.err);
		expect(git(remote, "rev-parse", `${ref}^`).trim()).toBe(seeded);
		expect(JSON.parse(show(feedPath)).confirmedAt).toBe(now);
	});

	test("skips a second confirmation on the same UTC day with a notice", () => {
		expect(publish({ ...fresh, confirmedAt: earlierToday }).success).toBe(true);
		const published = head();
		const result = publish(fresh);
		expect(result.exitCode).toBe(0);
		expect(result.out).toContain(
			"::notice title=Pricing not published::PoYo pricing was already confirmed today.",
		);
		expect(readFileSync(summary, "utf8")).toContain("already confirmed today");
		expect(head()).toBe(published);
	});

	test("publishes a same-day gap fill", () => {
		const gap = {
			...fresh,
			confirmedAt: earlierToday,
			rates: { ...fresh.rates, "z-image": { kind: "unavailable" } },
		};
		expect(publish(gap).success).toBe(true);
		const gapHead = head();
		expect(publish(fresh).success).toBe(true);
		expect(git(remote, "rev-parse", `${ref}^`).trim()).toBe(gapHead);
		expect(JSON.parse(show(feedPath))).toEqual(fresh);
	});

	test("publishes a same-day revision", () => {
		const seeded = seedFeed(fresh);
		const revised = { ...fresh, revision: newRevision, sourceDate: newSource };
		expect(publish(revised).success).toBe(true);
		expect(git(remote, "rev-parse", `${ref}^`).trim()).toBe(seeded);
		expect(JSON.parse(show(feedPath))).toMatchObject({
			revision: newRevision,
			sourceDate: newSource,
		});
	});

	// One publisher run each: the branch is seeded as an earlier publish of `fresh` left it, with its basis.
	test.each<[string, unknown, RegExp]>([
		[
			// Whether or not it falls on the same UTC day.
			"an older confirmation",
			{ ...fresh, revision: newRevision, sourceDate: newSource, confirmedAt: iso(nowSeconds - 60) },
			/older confirmation/,
		],
		[
			"a new revision without a newer source",
			{ ...fresh, revision: newRevision },
			/newer source date/,
		],
		["a future confirmation", { ...fresh, confirmedAt: iso(nowSeconds + 120) }, /future/],
		[
			"a confirmation over an hour old",
			{ ...fresh, confirmedAt: iso(nowSeconds - 2 * 3600) },
			/one hour/,
		],
		[
			"an expired confirmation",
			{ ...fresh, sourceDate: iso(nowSeconds - 30 * day), confirmedAt: iso(nowSeconds - 30 * day) },
			/expired/,
		],
		[
			"changed rates at the same revision",
			{ ...fresh, rates: { ...fresh.rates, "seedream-5.5": { kind: "unavailable" } } },
			/changed/,
		],
		[
			"an unknown model in a required one's place",
			{ ...fresh, rates: { "z-image": fresh.rates["z-image"], extra: { kind: "unavailable" } } },
			/Invalid/,
		],
		["a feed in the earlier format", { ...fresh, version: 2 }, /Invalid/],
	])("rejects %s without moving the branch", (_, candidate, reason) => {
		const published = seedFeed(fresh);
		const result = publish(candidate);
		expect(result.success).toBe(false);
		expect(result.err).toMatch(reason);
		expect(head()).toBe(published);
	});

	test("rejects a revised license without moving the branch", () => {
		const published = seedFeed(fresh);
		const reviewedLicense = resolve(sandbox, "reviewed-license");
		writeFileSync(reviewedLicense, "Synthetic revised upstream notice\n");
		expect(publish(fresh, reviewedLicense).err).toMatch(/license/);
		expect(head()).toBe(published);
	});

	test("rejects a missing required model", () => {
		for (const model of ["z-image", "seedream-5.5"] as const) {
			const rates: Record<string, unknown> = { ...fresh.rates };
			delete rates[model];
			const result = publish({ ...fresh, rates });
			expect(result.err).toContain("Invalid PoYo pricing feed handoff");
		}
		expect(git(remote, "for-each-ref")).toBe("");
	});

	test("keeps unfamiliar rates, even in a shipped model's place", () => {
		const unfamiliar = h3Fixture.rates["h3-max"];
		const candidate = {
			...h3Fixture,
			confirmedAt: now,
			rates: { ...h3Fixture.rates, "z-image": unfamiliar },
		};
		const result = publish(candidate);
		if (!result.success) throw new Error(result.err);
		expect(JSON.parse(show(feedPath))).toEqual(candidate);
		const changed = {
			...candidate,
			rates: { ...candidate.rates, "h3-max": { ...unfamiliar, resolutions: { "480p": "11" } } },
		};
		expect(publish(changed).err).toMatch(/changed/);
	});

	test("the collector's h3-max entry reaches the feed at the same revision", () => {
		seedFeed({ ...fresh, confirmedAt: yesterday });
		const withH3 = { ...fresh, rates: { ...fresh.rates, "h3-max": h3Fixture.rates["h3-max"] } };
		const result = publish(withH3);
		if (!result.success) throw new Error(result.err);
		expect(JSON.parse(show(feedPath))).toEqual(withH3);
		expect(JSON.parse(show(feedPath)).revision).toBe(fresh.revision);
	});

	test.each([
		{ kind: "per-second-by-resolution", resolutions: { "480p": "0" } },
		{ kind: "per-second-by-resolution", resolutions: {} },
		{ kind: "per-second-by-resolution", resolutions: { "4K": "10" } },
		{ kind: "per-second-by-resolution", resolutions: { "480p": "10" }, extra: "1" },
		{ kind: "per-second-by-resolution", resolutions: { "480p": { a: "1" } } },
	])("rejects a malformed per-second rate %#", (rate) => {
		const result = publish({ ...fresh, rates: { ...fresh.rates, "h3-max": rate } });
		expect(result.err).toContain("Invalid PoYo pricing feed handoff");
		expect(git(remote, "for-each-ref")).toBe("");
	});

	test.each<[string, () => Record<string, string>, RegExp]>([
		[
			"the earlier v1 and v2 files",
			() => ({
				"pricing/v1/feed.json": "{}\n",
				[licensePath]: licenseText,
				"pricing/v2/poyo.json": "{}\n",
				"pricing/v2/LICENSE.poyo": licenseText,
			}),
			/Unexpected contents/,
		],
		["an extra file", () => ({ [licensePath]: licenseText, extra: "x" }), /Unexpected contents/],
		["the license alone", () => ({ [licensePath]: licenseText }), /Unexpected contents/],
		[
			"a feed without its basis",
			() => ({ [licensePath]: licenseText, [feedPath]: `${JSON.stringify(fresh)}\n` }),
			/Unexpected contents/,
		],
		[
			"a feed in the earlier format at the final path",
			() => ({
				[licensePath]: licenseText,
				[feedPath]: `${JSON.stringify({ ...fresh, version: 2 })}\n`,
				[basisPath]: `${canonicalJson(basisFor(fresh))}\n`,
			}),
			/Invalid PoYo pricing feed/,
		],
	])("refuses a branch with %s", (_, files, reason) => {
		const seeded = seed(files());
		const result = publish(fresh);
		expect(result.success).toBe(false);
		expect(result.err).toMatch(reason);
		expect(head()).toBe(seeded);
	});

	test("publishes a 64 KiB feed that refresh reads, rereads it, and rejects one byte more", async () => {
		const largest = sizedPoyoFeed(65_536, { base: fresh });
		// Mirror pricing.yml: the collector prints indented JSON, the job output carries one
		// compact line, and the publish step writes it to a file for publish.sh.
		const workflow = resolve(import.meta.dir, "../../.github/workflows/pricing.yml");
		expect(readFileSync(workflow, "utf8")).toContain(`printf '%s' "$PRICING_FEED" > "$feed_file"`);
		const collected = resolve(sandbox, "collected.json");
		writeFileSync(
			collected,
			JSON.stringify({ feed: largest, basis: basisFor(largest) }, null, "\t"),
		);
		const output = Bun.spawnSync(
			[
				"bash",
				"-c",
				`jq -ces 'if length == 1 and (.[0] | type == "object") then .[0] else error("x") end' < "$0"`,
				collected,
			],
			{ stdout: "pipe" },
		);
		const line = output.stdout.toString().trimEnd();
		expect(line).not.toContain("\n");
		const result = publish(line);
		if (!result.success) throw new Error(result.err);
		const body = show(feedPath);
		expect(new TextEncoder().encode(body).byteLength).toBe(65_536);
		expect(publish(largest).out).toContain("PoYo pricing is unchanged.");
		const client = mkdtempSync(resolve(sandbox, "client-"));
		writeFileSync(
			resolve(client, "bundled.json"),
			JSON.stringify({ ...base, confirmedAt: base.sourceDate }),
		);
		const refreshed = await refreshPricingFeed({
			bundledPath: resolve(client, "bundled.json"),
			cachePath: resolve(client, "cache", "poyo.json"),
			// The published basis pairs with the published feed as refresh reads it.
			fetchFeed: async (url) =>
				new Response(url.endsWith("/poyo-basis.json") ? show(basisPath) : body),
		});
		expect<unknown>(refreshed.feed).toEqual(largest);
		expect(JSON.parse(readFileSync(resolve(client, "cache", "poyo-basis.json"), "utf8"))).toEqual(
			JSON.parse(show(basisPath)),
		);
		const published = head();
		const over = publish(sizedPoyoFeed(65_537, { base: fresh }));
		expect(over.err).toMatch(/size limit/);
		expect(head()).toBe(published);
	}, 30_000);

	test("rejects decimal and rate drift in the shipped models", () => {
		for (const rate of [
			null,
			{ kind: "per-request", credits: 2 },
			{ kind: "per-request", credits: "0" },
			{ kind: "per-request", credits: "1234567890123" },
			{ kind: "per-request", credits: "0.0000001" },
		]) {
			expect(publish({ ...fresh, rates: { ...fresh.rates, "z-image": rate } }).success).toBe(false);
		}
		expect(publish({ ...fresh, sourceDate: "2026-02-30T00:00:00Z" }).success).toBe(false);
		expect(git(remote, "for-each-ref")).toBe("");
	});
});

describe("PoYo price basis publication", () => {
	const handoffLimit = 120 * 1024;
	/** A handoff of exactly `bytes` bytes: a valid pair padded with trailing spaces. */
	function sizedHandoff(bytes: number) {
		const text = JSON.stringify({ feed: fresh, basis: basisFor(fresh) });
		return text + " ".repeat(bytes - text.length);
	}

	test("reads at most 120 KiB of the handoff and refuses one byte more", () => {
		expect(publish(sizedHandoff(handoffLimit)).success).toBe(true);
		rmSync(remote, { recursive: true, force: true });
		git(sandbox, "init", "--bare", remote);
		const over = publish(sizedHandoff(handoffLimit + 1));
		expect(over.err).toMatch(/handoff exceeds the size limit/);
		expect(git(remote, "for-each-ref")).toBe("");
	});

	test.each([
		["a bare feed", JSON.stringify(fresh)],
		["an extra member", JSON.stringify({ feed: fresh, basis: basisFor(fresh), extra: 1 })],
		["two objects", `${JSON.stringify({ feed: fresh, basis: basisFor(fresh) })}{}`],
		["no JSON", "{"],
	])("refuses %s without publishing", (_, handoff) => {
		expect(publish(handoff).err).toMatch(/Invalid PoYo pricing handoff/);
		expect(git(remote, "for-each-ref")).toBe("");
	});

	test.each<[string, unknown, RegExp]>([
		["another revision", { ...basisFor(fresh), revision: newRevision }, /revision/],
		["another feed digest", { ...basisFor(fresh), feedSha256: "f".repeat(64) }, /does not match/],
		[
			"the digest of the blob with its LF",
			{ ...basisFor(fresh), feedSha256: sha256(`${canonicalJson(fresh)}\n`) },
			/does not match/,
		],
		[
			"an uppercase digest",
			{ ...basisFor(fresh), feedSha256: "A".repeat(64) },
			/Invalid PoYo price basis/,
		],
		["an extra field", { ...basisFor(fresh), extra: "1" }, /Invalid PoYo price basis/],
		["a bad rate key", basisFor(fresh, { _bad: "0".repeat(64) }), /Invalid PoYo price basis/],
		["a short digest", basisFor(fresh, { "z-image": "0" }), /Invalid PoYo price basis/],
		["a list of digests", { ...basisFor(fresh), digests: [] }, /Invalid PoYo price basis/],
		[
			"a basis over 32 KiB",
			basisFor(
				fresh,
				Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`m${i}`, "0".repeat(64)])),
			),
			/size limit/,
		],
	])("refuses a basis with %s, publishing neither file", (_, basis, reason) => {
		const published = seedFeed({ ...fresh, confirmedAt: yesterday });
		const result = publish(fresh, license, basis as ReturnType<typeof basisFor>);
		expect(result.success).toBe(false);
		expect(result.err).toMatch(reason);
		expect(head()).toBe(published);
	});

	test("a feed publish.jq accepts decodes unchanged, so both languages agree on its digest", () => {
		const filter = resolve(import.meta.dir, "providers/poyo/publish.jq");
		const fixture = { ...pair.feed, confirmedAt: now };
		for (const feed of [fresh, fixture, { ...fresh, revision: fresh.revision.toUpperCase() }]) {
			const jq = Bun.spawnSync(["jq", "-RsceS", "-L", import.meta.dir, "-f", filter], {
				stdin: new TextEncoder().encode(JSON.stringify(feed)),
				stdout: "pipe",
				stderr: "pipe",
			});
			const decoded = decodePoyoPricingFeed(feed);
			if (!jq.success) {
				expect(decoded?.revision).not.toBe(feed.revision);
				continue;
			}
			expect(canonicalJson(decoded)).toBe(jq.stdout.toString().trimEnd());
		}
		// The shared fixture, with its numeric keys, publishes with the digest TypeScript computes.
		const result = publish(fixture, license, {
			...pair.basis,
			feedSha256: sha256(canonicalJson(decodePoyoPricingFeed(fixture))),
		});
		if (!result.success) throw new Error(result.err);
		const published = show(feedPath);
		expect(JSON.parse(show(basisPath)).feedSha256).toBe(sha256(published.trimEnd()));
		expect(JSON.parse(show(basisPath)).digests).toEqual(pair.basis.digests);
	});

	test("a basis without its feed is unexpected contents", () => {
		seed({
			[licensePath]: licenseText,
			[basisPath]: `${canonicalJson(basisFor(fresh))}\n`,
		});
		expect(publish(fresh).err).toContain("Unexpected contents");
	});

	test("an unchanged feed still publishes a changed basis, and an unchanged pair skips", () => {
		const seeded = seedFeed(fresh);
		const feedBlob = blob(feedPath);
		const changed = basisFor(fresh, { "z-image": "1".repeat(64) });
		expect(publish(fresh, license, changed).success).toBe(true);
		expect(git(remote, "rev-parse", `${ref}^`).trim()).toBe(seeded);
		expect(blob(feedPath)).toBe(feedBlob);
		expect(JSON.parse(show(basisPath))).toEqual(changed);
		const published = head();
		const rerun = publish(fresh, license, changed);
		expect(rerun.out).toContain("PoYo pricing is unchanged.");
		expect(head()).toBe(published);
	});

	test("a same-day confirmation skips only while the basis keeps its revision and digests", () => {
		expect(publish({ ...fresh, confirmedAt: earlierToday }).success).toBe(true);
		const published = head();
		// The feed digest follows the confirmation, so it alone never forces a publish.
		const skipped = publish(fresh);
		expect(skipped.out).toContain("PoYo pricing was already confirmed today.");
		expect(head()).toBe(published);
		const changed = basisFor(fresh, { "z-image": "1".repeat(64) });
		const result = publish(fresh, license, changed);
		if (!result.success) throw new Error(result.err);
		expect(git(remote, "rev-parse", `${ref}^`).trim()).toBe(published);
		expect(JSON.parse(show(feedPath)).confirmedAt).toBe(now);
		expect(JSON.parse(show(basisPath))).toEqual(changed);
	});

	test("the same revision keeps a derived rate main no longer queues, with its digest", () => {
		const derived = { kind: "per-request", credits: "4" } as const;
		const withDerived = { ...fresh, rates: { ...fresh.rates, "gpt-4o-image": derived } };
		const both = { "z-image": "0".repeat(64), "gpt-4o-image": "1".repeat(64) };
		const old = { ...withDerived, confirmedAt: yesterday };
		const seeded = seed({
			[licensePath]: licenseText,
			[feedPath]: `${JSON.stringify(old)}\n`,
			[basisPath]: `${canonicalJson(basisFor(old, both))}\n`,
		});
		// A queue row on main went back to pending, so the collector no longer derives its rate.
		const result = publish(fresh);
		if (!result.success) throw new Error(result.err);
		expect(git(remote, "rev-parse", `${ref}^`).trim()).toBe(seeded);
		const published = JSON.parse(show(feedPath));
		expect(published.rates["gpt-4o-image"]).toEqual(derived);
		const basis = JSON.parse(show(basisPath));
		expect(basis.digests).toEqual(both);
		expect(basis.feedSha256).toBe(sha256(show(feedPath).trimEnd()));
		// Every reader accepts the published feed at the revision it already holds.
		const [decoded, held] = [decodePoyoPricingFeed(published), decodePoyoPricingFeed(old)];
		if (!decoded || !held) throw new Error("The feeds must decode.");
		expect(pricingFeedConflict(decoded, held)).toBeUndefined();
	});

	test("after a carry, a rerun is unchanged and a later same-day confirmation skips", () => {
		const derived = { kind: "per-request", credits: "4" } as const;
		const old = {
			...fresh,
			rates: { ...fresh.rates, "gpt-4o-image": derived },
			confirmedAt: yesterday,
		};
		const both = { "z-image": "0".repeat(64), "gpt-4o-image": "1".repeat(64) };
		seed({
			[licensePath]: licenseText,
			[feedPath]: `${JSON.stringify(old)}\n`,
			[basisPath]: `${canonicalJson(basisFor(old, both))}\n`,
		});
		const earlier = { ...fresh, confirmedAt: earlierToday };
		const first = publish(earlier);
		if (!first.success) throw new Error(first.err);
		const published = head();
		expect(publish(earlier).out).toContain("PoYo pricing is unchanged.");
		expect(publish(fresh).out).toContain("PoYo pricing was already confirmed today.");
		expect(head()).toBe(published);
	});

	test("nothing is carried from a basis that does not pair with the published feed", () => {
		const derived = { kind: "per-request", credits: "4" } as const;
		const old = {
			...fresh,
			rates: { ...fresh.rates, "gpt-4o-image": derived },
			confirmedAt: yesterday,
		};
		const published = seed({
			[licensePath]: licenseText,
			[feedPath]: `${JSON.stringify(old)}\n`,
			[basisPath]: `${canonicalJson({
				...basisFor(old, { "gpt-4o-image": "1".repeat(64) }),
				feedSha256: "f".repeat(64),
			})}\n`,
		});
		expect(publish(fresh).err).toMatch(/removed a published rate/);
		expect(head()).toBe(published);
	});

	test("the same revision still refuses to drop a rate the basis does not bind", () => {
		const shipped = { ...fresh, rates: { ...fresh.rates, "h3-max": h3Fixture.rates["h3-max"] } };
		const old = { ...shipped, confirmedAt: yesterday };
		const published = seed({
			[licensePath]: licenseText,
			[feedPath]: `${JSON.stringify(old)}\n`,
			[basisPath]: `${canonicalJson(basisFor(old, { "gpt-4o-image": "1".repeat(64) }))}\n`,
		});
		expect(publish(fresh).err).toMatch(/removed a published rate/);
		expect(head()).toBe(published);
	});

	test("a dropped rate stays refused when the published basis pairs with another revision", () => {
		const derived = { kind: "per-request", credits: "4" } as const;
		const withDerived = { ...fresh, rates: { ...fresh.rates, "gpt-4o-image": derived } };
		const published = seed({
			[licensePath]: licenseText,
			[feedPath]: `${JSON.stringify({ ...withDerived, confirmedAt: yesterday })}\n`,
			[basisPath]: `${canonicalJson({
				...basisFor(withDerived, { "gpt-4o-image": "1".repeat(64) }),
				revision: newRevision,
			})}\n`,
		});
		expect(publish(fresh).err).toMatch(/removed a published rate/);
		expect(head()).toBe(published);
	});

	describe("an undigested rate that only gains keys at the same revision", () => {
		const shippedH3 = {
			kind: "per-second-by-resolution",
			resolutions: { "480p": "10", "768p": "16" },
		};
		const collectedH3 = h3Fixture.rates["h3-max"];
		const boundRate = { kind: "per-request-by-resolution", resolutions: { "1K": "4" } } as const;
		const boundDigests = { "z-image": "0".repeat(64), "kling-o3-image": "1".repeat(64) };
		const published = {
			...fresh,
			confirmedAt: yesterday,
			rates: { ...fresh.rates, "h3-max": shippedH3, "kling-o3-image": boundRate },
		};
		/** The branch as the last publish of `published` left it, with a basis that pairs. */
		function seedPublished(feed: unknown = published, basis = basisFor(feed, boundDigests)) {
			return seed({
				[licensePath]: licenseText,
				[feedPath]: `${JSON.stringify(feed)}\n`,
				[basisPath]: `${canonicalJson(basis)}\n`,
			});
		}

		test("one run carries a dropped bound rate and h3-max without 1080p, adds new keys, and a rerun publishes nothing", () => {
			seedPublished();
			const added = { kind: "per-request-table", table: { "720p": "36" } };
			const candidate = {
				...fresh,
				rates: { ...fresh.rates, "h3-max": collectedH3, "veo3.1-fast": added },
			};
			const candidateDigests = { "z-image": "0".repeat(64), "veo3.1-fast": "2".repeat(64) };
			const result = publish(candidate, license, basisFor(candidate, candidateDigests));
			if (!result.success) throw new Error(result.err);
			const feed = JSON.parse(show(feedPath));
			expect(feed.rates).toEqual({
				...fresh.rates,
				"h3-max": shippedH3,
				"kling-o3-image": boundRate,
				"veo3.1-fast": added,
			});
			const basis = JSON.parse(show(basisPath));
			expect(basis.digests).toEqual({ ...boundDigests, "veo3.1-fast": "2".repeat(64) });
			expect(basis.feedSha256).toBe(sha256(show(feedPath).trimEnd()));
			expect(readFileSync(summary, "utf8")).toContain("h3-max");
			expect(readFileSync(summary, "utf8")).toContain("kling-o3-image");
			const decoded = decodePoyoPricingFeed(feed);
			const held = decodePoyoPricingFeed(published);
			if (!decoded || !held) throw new Error("The feeds must decode.");
			expect(pricingFeedConflict(decoded, held)).toBeUndefined();
			const head1 = head();
			expect(publish(candidate, license, basisFor(candidate, candidateDigests)).out).toContain(
				"PoYo pricing is unchanged.",
			);
			expect(head()).toBe(head1);
		});

		test("a new revision publishes 1080p with no carry", () => {
			seedPublished();
			const revised = {
				...fresh,
				revision: newRevision,
				sourceDate: newSource,
				rates: { ...fresh.rates, "h3-max": collectedH3 },
			};
			const result = publish(revised);
			if (!result.success) throw new Error(result.err);
			expect(JSON.parse(show(feedPath)).rates["h3-max"]).toEqual(collectedH3);
			expect(JSON.parse(show(basisPath)).digests).toEqual(digests);
		});

		test.each<[string, Record<string, unknown>, Record<string, string>]>([
			[
				"a bound rate gaining a key",
				{
					"h3-max": shippedH3,
					"kling-o3-image": { ...boundRate, resolutions: { "1K": "4", "2K": "6" } },
				},
				boundDigests,
			],
			[
				"a candidate basis that digests h3-max",
				{ "h3-max": collectedH3 },
				{ "h3-max": "3".repeat(64) },
			],
			[
				"a changed leaf",
				{
					"h3-max": {
						kind: "per-second-by-resolution",
						resolutions: { "480p": "11", "768p": "16", "1080p": "32" },
					},
				},
				{},
			],
			[
				"a dropped leaf",
				{
					"h3-max": {
						kind: "per-second-by-resolution",
						resolutions: { "480p": "10", "1080p": "32" },
					},
				},
				{},
			],
			["h3-max turning unavailable", { "h3-max": { kind: "unavailable" } }, {}],
			[
				"a changed kind that keeps every leaf",
				{ "h3-max": { kind: "per-second-table", resolutions: collectedH3.resolutions } },
				{},
			],
		])("%s carries nothing and fails in order.jq", (_, changes, extra) => {
			const seeded = seedPublished();
			const candidate = {
				...fresh,
				rates: { ...fresh.rates, "kling-o3-image": boundRate, ...changes },
			};
			const result = publish(
				candidate,
				license,
				basisFor(candidate, { ...boundDigests, ...extra }),
			);
			expect(result.success).toBe(false);
			expect(result.err).toMatch(/changed an existing rate/);
			expect(head()).toBe(seeded);
		});
	});

	test("an invalid published basis stops the publisher", () => {
		const published = seed({
			[licensePath]: licenseText,
			[feedPath]: `${JSON.stringify({ ...fresh, confirmedAt: yesterday })}\n`,
			[basisPath]: "{}\n",
		});
		expect(publish(fresh).err).toMatch(/Invalid PoYo price basis/);
		expect(head()).toBe(published);
	});
});

test("the TypeScript decoder and jq agree on the rate grammar", () => {
	const filter = resolve(import.meta.dir, "providers/poyo/publish.jq");
	const nested = (depth: number): unknown => (depth === 0 ? "1" : { n: nested(depth - 1) });
	const cases: unknown[] = [
		{ kind: "per-second", a: nested(3) },
		{ kind: "per-second", a: nested(4) },
		{ kind: "per-second", a: "0" },
		{ kind: "per-second", a: "01" },
		{ kind: "per-second", a: "1.0000001" },
		{ kind: "per-second", a: 1 },
		{ kind: "per-second", a: ["1"] },
		{ kind: "per-second", a: null },
		{ kind: "Per-second", a: "1" },
		{ kind: "per-second", "bad key": "1" },
		{ kind: "unavailable", a: "1" },
		{ kind: "per-request", credits: "0" },
		{ kind: "per-request", credits: "1" },
		// G7b's tables: three levels decode, a fourth (depth 5) is rejected by both.
		{ kind: "per-request-table", table: { a: { b: { c: "1" } } } },
		{ kind: "per-request-table", table: { a: { b: { c: { d: "1" } } } } },
		{ kind: "per-second-table", table: { "720p": "0" } },
		{ kind: "per-second-table", table: { "720p": "1", "1080p": { "5": "2" } } },
	];
	for (const rate of cases) {
		for (const key of ["h3-max", "kling-2.1/pro", "_bad"]) {
			const feed = { ...fresh, rates: { ...fresh.rates, [key]: rate } };
			const output = Bun.spawnSync(["jq", "-RsceS", "-L", import.meta.dir, "-f", filter], {
				stdin: new TextEncoder().encode(JSON.stringify(feed)),
				stdout: "pipe",
				stderr: "pipe",
			});
			expect([key, rate, output.success]).toEqual([
				key,
				rate,
				Boolean(decodePoyoPricingFeed(feed)),
			]);
		}
	}
});

test("publish.jq accepts the 40-rate fixture as it is", () => {
	const filter = resolve(import.meta.dir, "providers/poyo/publish.jq");
	const output = Bun.spawnSync(["jq", "-RsceS", "-L", import.meta.dir, "-f", filter], {
		stdin: new TextEncoder().encode(JSON.stringify(derivedFixture)),
		stdout: "pipe",
		stderr: "pipe",
	});
	if (!output.success) throw new Error(output.stderr.toString());
	expect(output.stdout.toString()).toBe(`${canonicalJson(derivedFixture)}\n`);
});

test("publish.jq accepts G7c's 78-rate fixture as it is", () => {
	const filter = resolve(import.meta.dir, "providers/poyo/publish.jq");
	const output = Bun.spawnSync(["jq", "-RsceS", "-L", import.meta.dir, "-f", filter], {
		stdin: new TextEncoder().encode(JSON.stringify(g7cFixture)),
		stdout: "pipe",
		stderr: "pipe",
	});
	if (!output.success) throw new Error(output.stderr.toString());
	expect(output.stdout.toString()).toBe(`${canonicalJson(g7cFixture)}\n`);
});
