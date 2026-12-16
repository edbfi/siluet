import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkJourneys } from "./gallery-results";

const [tree, ...engines] = Bun.argv.slice(2);
if (!tree || !engines.length || Bun.spawnSync(["git", "diff", "--quiet", tree, "--", "."]).exitCode)
	throw new Error("Extension qualification needs the matching checkout and installed browsers.");

const scratch = await mkdtemp(join(tmpdir(), "extension-"));
const build = join(scratch, "fixture");
const standard = "M8a seedance-2-5 keyboard extension at ";
const flash = "M8a seedance-2-5-flash keyboard extension at ";
const desktop = `${standard}1100px saves and reopens offline`;
const mobile = `${flash}320px saves and reopens offline`;

async function journeys(
	group: "holds" | "keyboard" | "playback",
	browsers: string[],
	titles: string[],
) {
	if (!browsers.length) return;
	const report = join(scratch, `${group}.json`);
	const holds = group === "holds";
	const child = Bun.spawn(
		[
			process.execPath,
			"run",
			"--bun",
			"test:browser",
			holds
				? "tests/browser/video-extension-holds.spec.ts"
				: "tests/browser/seedance-extension.spec.ts",
			...browsers.map((name) => `--project=${name}`),
			"--workers=1",
			"--forbid-only",
			"--reporter=list,json",
			`--output=test-results/extension-${group}`,
		],
		{
			stdout: "inherit",
			stderr: "inherit",
			env: {
				...process.env,
				SILUET_WEBKIT: "1",
				SILUET_EXTENSION_BUILD: holds ? "" : build,
				SILUET_EXTENSION_MAX_PLAYBACK: group === "playback" ? "1" : "",
				PLAYWRIGHT_JSON_OUTPUT_NAME: report,
			},
		},
	);
	if (await child.exited) throw new Error(`Extension qualification failed in ${group}`);
	const result = await Bun.file(report).json();
	if (result.stats.skipped !== 0) throw new Error("Skipped an extension journey.");
	checkJourneys(result.suites, browsers, titles, tree);
}

try {
	// Build ordinary Studio from the checked tree here, including on standalone runs.
	await Bun.$`bun run --bun build`;
	await journeys("holds", engines, [
		"the built Video Studio shows all M8 holds and refuses direct extension claims",
	]);
	await mkdir(build);
	await Bun.$`bun tests/browser/prepare-extension-fixture-build.ts ${build} ${tree} --extension`;
	// WebKit lacks native arrow-key seeking. Linux Firefox exercises the H.264 fallback.
	await journeys(
		"keyboard",
		engines.filter((name) => name !== "webkit"),
		[desktop, `${standard}320px saves and reopens offline`, mobile],
	);
	await journeys(
		"playback",
		engines.filter((name) => name !== "firefox"),
		[desktop, mobile].map((title) => `${title} with maximum D6 playback`),
	);
} finally {
	await rm(scratch, { recursive: true, force: true });
}
