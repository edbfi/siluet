import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, firefox, webkit } from "@playwright/test";
import sharp from "sharp";
import manifest from "../../package.json";
import { writePairJpegs } from "../../tests/fixtures/video/pair-jpegs";
import { checkWideJourney, wideCases, wideRecord } from "./wide-measurement";
import { wideSource } from "./wide-source";
import { checkWideVerifier } from "./wide-verifier";

const [commit, ...engines] = Bun.argv.slice(2);
strictEqual(process.platform, "linux");
ok(process.arch === "x64" || process.arch === "arm64");
deepStrictEqual(engines, process.arch === "x64" ? ["chromium", "firefox", "webkit"] : ["chromium"]);
strictEqual(commit, process.env.GITHUB_SHA);
strictEqual(commit, (await Bun.$`git rev-parse HEAD`.text()).trim());
strictEqual((await Bun.$`git status --porcelain`.text()).trim(), "");
process.env.SILUET_WIDE_TREE = (await Bun.$`git rev-parse HEAD^{tree}`.text()).trim();
const source = wideSource();

const started = performance.now();
const scratch = await mkdtemp(join(tmpdir(), "wide-"));
const pids = new Set<number>();
async function run(browserName: "chromium" | "firefox" | "webkit") {
	const browser = await { chromium, firefox, webkit }[browserName].launch();
	const browserVersion = browser.version();
	await browser.close();
	const versions = {
		...source,
		browserName,
		browserVersion,
		arch: process.arch,
		platform: process.platform,
		bun: Bun.version,
		playwright: manifest.devDependencies["@playwright/test"],
		turso: manifest.dependencies["@tursodatabase/database"],
		sharp: sharp.versions.sharp,
		vips: sharp.versions.vips,
	};
	const journeys = wideCases(browserName);
	const expected = browserName === "chromium" ? 26 : 17;
	strictEqual(journeys.length, expected);
	strictEqual(new Set(journeys.map(({ title }) => title)).size, expected);
	for (const journey of journeys) {
		const invocation = crypto.randomUUID();
		const path = join(scratch, `${invocation}.json`);
		const child = Bun.spawn(
			[
				process.execPath,
				"run",
				"--bun",
				"test:browser",
				`tests/browser/${journey.file}`,
				`--project=${browserName}`,
				"--grep",
				` ${journey.title}$`,
				"--workers=1",
				"--forbid-only",
				"--retries=0",
				"--reporter=list,json",
				`--output=test-results/wide-${invocation}`,
			],
			{
				env: {
					...process.env,
					...journey.env,
					SILUET_WEBKIT: "1",
					SILUET_WIDE_INVOCATION: invocation,
					PLAYWRIGHT_JSON_OUTPUT_NAME: path,
				},
				stdout: "inherit",
				stderr: "inherit",
			},
		);
		if (await child.exited) throw new Error(`Failed ${browserName}: ${journey.title}.`);
		const data = wideRecord(await Bun.file(path).json(), journey, browserName);
		checkWideJourney(data, journey, versions, invocation, pids);
	}
}

try {
	const invocation = crypto.randomUUID();
	const log = await Bun.$`bun scripts/gallery/measure-wide.ts --qualification`
		.env({ ...process.env, SILUET_WIDE_INVOCATION: invocation })
		.text();
	console.log(log.trimEnd());
	checkWideVerifier(log, source, invocation);
	for (const [mode, name] of [
		["shared-control", "SILUET_WIDE_CONTROL"],
		["shared-video", "SILUET_WIDE_CANDIDATE"],
		["pair-candidate", "SILUET_PAIR_CANDIDATE"],
		["seedance-pro-candidate", "SILUET_SEEDANCE_PRO_CANDIDATE"],
	] as const) {
		// Standalone runs also need the ordinary build normally supplied by qualify.sh.
		if (mode === "shared-control" && process.env[name]) continue;
		// qualify.sh names the others so the unmeasured journeys can reuse them.
		const target = process.env[name] || join(scratch, mode);
		process.env[name] = target;
		await mkdir(target);
		await Bun.$`bun tests/browser/prepare-capture-fixture-build.ts ${target} ${commit} ${mode}`;
	}
	const frames = join(scratch, "frames");
	await mkdir(frames);
	await writePairJpegs(frames);
	process.env.SILUET_PAIR_JPEGS = frames;
	await run("chromium");
	if (process.arch === "x64") {
		await run("firefox");
		await run("webkit");
	}
} finally {
	await rm(scratch, { recursive: true, force: true });
	console.log(
		`Wide qualification took ${Math.round((performance.now() - started) / 1000)} seconds.`,
	);
}
