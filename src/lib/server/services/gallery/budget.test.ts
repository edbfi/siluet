import { afterAll, beforeAll, expect, test } from "bun:test";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	type GalleryBounds,
	generateGalleryBounds,
} from "../../../../../tests/fixtures/gallery-bounds";
import { largeImageLimits } from "../../../shared/gallery/limits";
import figures from "./budget-figures.json";
import { rssCeilingsMiB } from "./budgets";

// Gallery's peak-memory budgets (D5): each scenario runs in a fresh Bun process through the
// production download, verification and publication, and its peak RSS must stay within its
// ceiling. Only memory is gated; the stage times are recorded for the D5 amendment.

type Name = keyof typeof figures.scenarios;

const MiB = 1024 * 1024;
const harness = join(import.meta.dir, "../../../../../scripts/gallery/measure-save.ts");
const fixtures = [
	"current",
	"png20",
	"jpeg20",
	"webp20",
	"png16",
	"jpegVerification25",
	"cleanupJpeg",
	// G13b's 8K profile.
	"png67",
	"png16at67",
	"adam7at67",
	"verification84",
] as const;
let bounds: GalleryBounds<(typeof fixtures)[number]>;

beforeAll(async () => {
	bounds = await generateGalleryBounds(fixtures);
}, 120_000);
afterAll(() => bounds?.remove(), 60_000);

// Linux carries a spawning process's peak RSS into a child spawned straight from it, so this
// test's own fixture generation would count as the scenario's. A shell that forks (it runs
// `exit` last, so it cannot exec in place) starts the harness from a small process instead; the
// harness's calibration fails the run if a peak is inherited all the same.
const isolated = ["sh", "-c", '"$@"; exit $?', "sh"];
// The harness's one line: this prefix, then the scenario's JSON figures.
const prefix = "GALLERY-BUDGET ";

async function measure(
	scenario: string,
	profile: string,
	paths: string[],
	env: Record<string, string> = {},
) {
	const child = Bun.spawn([...isolated, process.execPath, harness, scenario, profile, ...paths], {
		// In CI each run also appends its line to the job summary.
		env: { ...process.env, ...env },
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	if (code !== 0) throw new Error(`The ${scenario} scenario failed: ${stderr}`);
	const text = stdout.trim();
	expect(text).toStartWith(prefix);
	// The job log carries each scenario's figures: grep it for the prefix.
	console.log(text);
	return { text, result: JSON.parse(text.slice(prefix.length)) };
}

const runners = Object.values(figures.runners);
const scenarios = Object.keys(figures.scenarios);
const largeScenarios = Object.entries(figures.scenarios)
	.filter(([name, { profile }]) => profile === "8k" && name !== "reads")
	.map(([name]) => name);

test("one CI run records every scenario on both runners", () => {
	expect(figures.run).toEqual({ id: 46455669213, head: "1b114a82", bun: "1.4.5" });
	expect(Object.keys(figures.runners).sort()).toEqual(["darwin-arm64", "linux-arm64"]);
	for (const runner of runners) {
		expect(Object.keys(runner.peakMiB).sort()).toEqual([...scenarios].sort());
		expect(Object.keys(runner.totalMs).sort()).toEqual([...scenarios].sort());
		// Every 8K verification is timed: alone in a save, and in order under contention.
		expect(Object.keys(runner.verifyMs).sort()).toEqual([...largeScenarios].sort());
		for (const [scenario, times] of Object.entries(runner.verifyMs))
			expect(times, scenario).toHaveLength(
				figures.scenarios[scenario as Name].scenario === "save" ? 1 : 2,
			);
	}
});

test("each ceiling is 1.5 × the worse CI runner's recorded peak, rounded up to 32 MiB", () => {
	const derived = Object.fromEntries(
		scenarios.map((scenario) => {
			const worst = Math.max(
				...runners.map(
					(runner) => (runner.peakMiB as Record<string, number>)[scenario] ?? Number.NaN,
				),
			);
			return [scenario, Math.ceil((1.5 * worst) / 32) * 32];
		}),
	);
	for (const [scenario, ceiling] of Object.entries(derived))
		expect(Number.isInteger(ceiling), scenario).toBe(true);
	expect<Record<string, number>>(rssCeilingsMiB).toEqual(derived);
	// The 8K profile is workable only while its combined ceiling stays within 3,072 MiB (G13b §4).
	expect(Math.max(...Object.values(rssCeilingsMiB))).toBeLessThanOrEqual(3072);
});

test("the 8K profile's verify timeout is three times its slowest recorded verification, in whole seconds", () => {
	const worst = Math.max(...runners.flatMap((runner) => Object.values(runner.verifyMs).flat()));
	expect<number>(largeImageLimits.verifySeconds).toBe(Math.ceil((3 * worst) / 1000));
});

test("every recorded scenario finishes under the harness's 55 s, and so under the test's 60 s", () => {
	for (const runner of runners)
		for (const [scenario, total] of Object.entries(runner.totalMs))
			expect(total, `${runner.job} ${scenario}`).toBeLessThan(55_000);
});

test("a save at today's bound reports its calibrated peak within the ceiling, and appends it to the job summary", async () => {
	const summary = join(bounds.directory, "summary.md");
	const { text, result } = await measure("save", "standard", [bounds.files.current.path], {
		GITHUB_STEP_SUMMARY: summary,
	});
	expect(result).toMatchObject({
		scenario: "save",
		profile: "standard",
		files: ["current"],
		outcomes: ["saved"],
		runner: { platform: process.platform, arch: process.arch, bun: Bun.version },
	});
	expect(Object.keys(result.stagesMs).sort()).toEqual(["download", "publish", "total", "verify"]);
	// The 64 MiB calibration buffer is resident, so the reported unit is proven on this OS.
	const { calibration } = result;
	expect([1, 1024]).toContain(calibration.unit);
	expect(calibration.after - calibration.before).toBeGreaterThanOrEqual(32 * MiB);
	expect(calibration.after - calibration.before).toBeLessThan(128 * MiB);
	expect(result.maxRSS.after).toBeGreaterThanOrEqual(result.maxRSS.before);
	expect(result.peakMiB).toBe(Math.ceil(result.maxRSS.after / MiB));
	expect(result.peakMiB).toBeLessThanOrEqual(rssCeilingsMiB.current);
	const appended = await readFile(summary, "utf8");
	expect(appended).toContain(text);
	// This run's figures still reach the job's own summary.
	if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, appended);
}, 60_000);

test("an unknown scenario or profile fails before measuring", async () => {
	await expect(measure("unknown", "standard", [bounds.files.current.path])).rejects.toThrow(
		"Unknown scenario",
	);
	await expect(measure("save", "huge", [bounds.files.current.path])).rejects.toThrow(
		"Unknown profile",
	);
}, 60_000);

// Each save scenario, one at a time: G13's bounds on the standard profile, and G13b's on the
// 8K profile (catalog engine spec, "Gallery size limits").
test.each([
	["png20", "png20", "standard", "saved"],
	["jpeg20", "jpeg20", "standard", "saved"],
	["webp20", "webp20", "standard", "saved"],
	["png16", "png16", "standard", "saved"],
	// A complete 25 MP image is classified, then held as unsupported.
	["verification25", "jpegVerification25", "standard", "unsupported"],
	["png67", "png67", "8k", "saved"],
	["png16at67", "png16at67", "8k", "saved"],
	["adam7at67", "adam7at67", "8k", "saved"],
	// A complete PNG of 1.25 × 8192² is classified, then held.
	["verification84", "verification84", "8k", "unsupported"],
] as const)(
	"one save in the %s scenario stays within its ceiling",
	async (scenario, fixture, profile, outcome) => {
		expect(figures.scenarios[scenario]).toMatchObject({ scenario: "save", profile, fixture });
		const { result } = await measure("save", profile, [bounds.files[fixture].path]);
		expect(result.profile).toBe(profile);
		expect(result.files).toEqual([fixture]);
		expect(result.outcomes).toEqual([outcome]);
		expect(result.peakMiB).toBeLessThanOrEqual(rssCeilingsMiB[scenario]);
	},
	60_000,
);

test.each([
	["saves", "webp20", "standard"],
	["saves67", "png67", "8k"],
] as const)(
	"two saves through the worker in the %s scenario overlap their transfers and verify one at a time within the ceiling",
	async (scenario, fixture, profile) => {
		const file = bounds.files[fixture];
		const { result } = await measure("saves", profile, [file.path, file.path]);
		expect(result.outcomes).toEqual(["saved", "saved"]);
		// The production caps: both transfers ran together, and only one verification at a time.
		expect(result.concurrency).toEqual({ transfers: 2, verifications: 1 });
		// Each verification is timed, so verify under contention is measured.
		expect(Object.keys(result.stagesMs).sort()).toEqual(["saves", "total", "verify1", "verify2"]);
		expect(result.peakMiB).toBeLessThanOrEqual(rssCeilingsMiB[scenario]);
	},
	60_000,
);

// Multi-output image sets, S3: an 8K set downloads its members one at a time in one transfer slot
// and collects each member's buffer before the next fetch, so two concurrent sets of 257 MiB
// members stay within the ceiling of two concurrent 8K single saves (`saves67`) however many
// members follow. Without the collection they peaked 1,533–1,667 MiB at three to nine members on
// Linux x64, over that ceiling; with it, 1,215 MiB at three members and 1,241 MiB at nine. Three
// members keep the run short and its staged disk at 1.5 GiB. The scenario has no recorded CI figures
// of its own, so it is gated by the two-save ceiling it must not exceed.
test("two concurrent 8K sets download their members serially within the two-save ceiling", async () => {
	const { result } = await measure("sets", "8k", [bounds.files.png67.path]);
	expect(result.files).toEqual(["png67"]);
	expect(result.outcomes).toEqual(["saved", "saved"]);
	// Both sets transferred at once, each one member at a time, and one verification ran at a time.
	expect(result.concurrency).toEqual({ transfers: 2, verifications: 1, memberTransfers: 1 });
	// Every member of both sets was verified: two sets of three.
	expect(Object.keys(result.stagesMs).filter((stage) => stage.startsWith("verify"))).toHaveLength(
		6,
	);
	expect(result.peakMiB).toBeLessThanOrEqual(rssCeilingsMiB.saves67);
}, 60_000);

// D9's combined scenario (multi-output image sets spec, "Concurrency and bounds"), at full size:
// three Kling series of three members fail their last member once and wait in backoff, retaining
// verified members within the 1,200 MiB cap (two of them keep two 257 MiB members each, 1,028 MiB;
// the third gets none, as the cap requires); then two series of ten 257 MiB 8K members run at once.
// Once both hold nine members, the waiting set that kept the most finalizes on expiry with no
// request and no transfer slot, and each series' tenth member waits until it has published, so
// the finalization overlaps both series mid-attempt. Every staged member file is sampled every 5 ms
// and at each member's transfer and verification. Staging that much disk fits the test's time: on
// Linux x64 the run took 29 s and peaked at 5,654 MiB staged (18 series members beside 1,028 MiB
// retained) and 1,221 MiB resident; without the gate, 6,168 MiB (both series whole beside 1,028
// MiB). It has no recorded CI figures of its own, so memory is gated by the two-save ceiling
// (`saves67`), as `sets` is.
test("D9's combined scenario: two ten-member 8K series, three in backoff and one finalizing on expiry stay within the memory ceiling and the 6,340 MiB disk budget", async () => {
	const { result } = await measure("backoff", "8k", [bounds.files.png67.path]);
	// The two series saved, the expiring set published what it kept, and two still wait.
	expect(result.outcomes).toEqual(["saved", "saved", "saved", "waiting", "waiting"]);
	expect(result.concurrency).toEqual({ transfers: 2, verifications: 1, memberTransfers: 1 });
	const { disk } = result;
	expect(disk.budgetMiB).toBe(6340);
	// Retention admitted members in position order within its cap: 4 × 257 MiB fit, a fifth does not.
	expect(Object.values(disk.retainedMiB).sort()).toEqual([0, 514, 514]);
	expect(disk.peakRetainedMiB).toBeLessThanOrEqual(1200);
	// The links lapsed with 18 series members staged beside the 1,028 MiB retained, and the expiring
	// set published while both series still held nine each.
	expect(disk.lapsedAtMiB).toBe(18 * 257 + 1028);
	expect(disk.runningAtExpiryMiB).toBe(18 * 257);
	expect(disk.peakRunningMiB).toBeGreaterThanOrEqual(18 * 257);
	expect(disk.peakRunningMiB).toBeLessThanOrEqual(2 * 2570);
	expect(disk.peakStagedMiB).toBeLessThanOrEqual(disk.budgetMiB);
	// The expiring set published its two retained members with zero further requests.
	expect(disk.expiryRequests).toBe(0);
	expect(disk.expiredSaved).toBe(2);
	expect(result.peakMiB).toBeLessThanOrEqual(rssCeilingsMiB.saves67);
}, 120_000);

test("four Gallery reads of a 257 MiB 8K file hold two buffers within the ceiling", async () => {
	const { png67 } = bounds.files;
	const { result } = await measure("reads", "8k", [png67.path]);
	expect(result.outcomes).toEqual(["read", "read", "read", "read"]);
	expect(result.concurrency).toEqual({ reads: 2 });
	expect(result.peakMiB).toBeLessThanOrEqual(rssCeilingsMiB.reads);
}, 60_000);

// `combined` saves an 8K stored PNG and an Adam7 8K PNG; `combined16`, a diagnostic, saves a
// 16-bit 8K PNG in the Adam7 file's place, so a run shows whether Adam7 alone crosses a line.
test.each([
	["combined", "adam7at67"],
	["combined16", "png16at67"],
] as const)(
	"two 8K transfers, one verification, two held 8K reads, one cleanup and two finished reads' buffers stay within the %s ceiling",
	async (scenario, second) => {
		const { png67, cleanupJpeg } = bounds.files;
		const { result } = await measure("combined", "8k", [
			png67.path,
			bounds.files[second].path,
			png67.path,
			cleanupJpeg.path,
		]);
		expect(result.files).toEqual(["png67", second, "png67", "cleanupJpeg"]);
		// Two reads finished before the saves began, and their buffers were left for the
		// collector; two more were held throughout.
		expect(result.outcomes).toEqual(["saved", "saved", "read", "read", "read", "read", "prepared"]);
		// The cleanup decoded while a verification ran and both held read buffers were held.
		expect(result.concurrency).toEqual({
			transfers: 2,
			verifications: 1,
			reads: 2,
			overlapped: true,
		});
		expect(result.stagesMs).toHaveProperty("verify1");
		expect(result.stagesMs).toHaveProperty("verify2");
		expect(result.peakMiB).toBeLessThanOrEqual(rssCeilingsMiB[scenario]);
	},
	60_000,
);
