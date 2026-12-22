// Runs the HappyWan pair and Seedance Pro journeys beside the local MP4 ones on Linux. Neither
// group records memory or timings, and qualify.sh runs nothing else meanwhile. Never add a
// measured journey here.
import { ok, strictEqual } from "node:assert";
import { closeSync, openSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkGuardedJourneys, guardedJourneys } from "./guarded-journeys";

const [commit, ...engines] = Bun.argv.slice(2);
strictEqual(process.platform, "linux");
strictEqual(commit, process.env.GITHUB_SHA);
strictEqual(commit, (await Bun.$`git rev-parse HEAD`.text()).trim());
ok(engines.length, "Pass the installed browsers for the MP4 journeys.");
for (const name of [
	"SILUET_WIDE_CANDIDATE",
	"SILUET_PAIR_CANDIDATE",
	"SILUET_SEEDANCE_PRO_CANDIDATE",
])
	ok(process.env[name], `${name} must name the archive built by qualify-wide.ts.`);

const scratch = await mkdtemp(join(tmpdir(), "journeys-"));
const running = new Set<Bun.Subprocess>();
let interrupted: string | undefined;
// Each lane has its own process group, so one INT reaches Playwright and the studio. Playwright
// closes its browsers. Stay alive until the lanes exit, then remove the scratch directory.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
	process.on(signal, () => {
		if (interrupted) return;
		interrupted = signal;
		for (const { pid } of running)
			try {
				process.kill(-pid, "SIGINT");
			} catch {
				// This group has just ended. Still stop the other one.
			}
	});

async function run(name: string, command: string[], env: object, log?: string) {
	if (interrupted) throw new Error(`${name} stopped by ${interrupted}.`);
	const started = performance.now();
	const output = log ? openSync(log, "a") : "inherit";
	const child = Bun.spawn([process.execPath, ...command], {
		env: { ...process.env, ...env },
		stdout: output,
		stderr: output,
		detached: true,
	});
	running.add(child);
	const code = await child.exited;
	running.delete(child);
	if (typeof output === "number") closeSync(output);
	const seconds = Math.round((performance.now() - started) / 1000);
	const line = `${name} finished in ${seconds}s with status ${code}`;
	console.log(log ? `${await Bun.file(log).text()}${line}` : line);
	if (interrupted) throw new Error(`${name} stopped by ${interrupted}.`);
	if (code) throw new Error(`${name} failed.`);
}

const playwright = (files: string[], projects: string[], reporter: string, output: string) => [
	...["run", "--bun", "test:browser", ...files.map((file) => `tests/browser/${file}`)],
	...projects.map((name) => `--project=${name}`),
	...["--workers=1", "--forbid-only", `--reporter=${reporter}`],
	`--output=test-results/${output}`,
];

async function guarded() {
	const polling = join(scratch, "pair-poll-candidate");
	const report = join(scratch, "guarded.json");
	const log = join(scratch, "pairs.log");
	await mkdir(polling);
	const builder = "tests/browser/prepare-capture-fixture-build.ts";
	await run("Pair polling build", [builder, polling, commit, "pair-poll-candidate"], {}, log);
	const files = Object.keys(guardedJourneys);
	await run(
		"Guarded journeys",
		[...playwright(files, ["chromium"], "list,json", "guarded-journeys"), "--retries=0"],
		{
			SILUET_PAIR_POLL_CANDIDATE: polling,
			SILUET_WIDE_TREE: (await Bun.$`git rev-parse HEAD^{tree}`.text()).trim(),
			PLAYWRIGHT_JSON_OUTPUT_NAME: report,
		},
		join(scratch, "guarded-journeys.log"),
	);
	checkGuardedJourneys(await Bun.file(report).json());
}

try {
	const mp4 = playwright(["seedance-local-mp4.spec.ts"], engines, "list", "mp4-production");
	// Let both finish, so one failure still shows the other's result.
	const results = await Promise.allSettled([run("MP4 journeys", mp4, {}), guarded()]);
	const failures = results.flatMap((result) =>
		result.status === "rejected" ? [result.reason] : [],
	);
	if (failures.length) throw new AggregateError(failures, "The ordinary Linux journeys failed.");
} finally {
	await rm(scratch, { recursive: true, force: true });
}
// A signal can also arrive after the last journey ends.
if (interrupted) throw new Error(`Stopped by ${interrupted}.`);
