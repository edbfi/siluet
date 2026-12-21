import { afterAll, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir, totalmem } from "node:os";
import { dirname, join, relative } from "node:path";
import * as runner from "./test.ts";

const scratch = mkdtempSync(join(tmpdir(), "siluet-runner-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let fixtures = 0;
/** A directory of synthetic test files, keyed by relative path. */
function fixture(files: Record<string, string>) {
	const dir = join(scratch, `f${fixtures++}`);
	for (const [path, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), body);
	}
	return dir;
}
const passing = `import { test } from "bun:test"; test("ok", () => {});`;
const failing = `import { expect, test } from "bun:test"; test("bad", () => expect(1).toBe(2));`;

async function run(dir: string, batches: string[][], workers = 1) {
	let output = "";
	const print = (text: string) => {
		output += text;
	};
	const { results } = await runner.runBatches({ cwd: dir, batches, workers, print }).done;
	return {
		results,
		print,
		get output() {
			return output;
		},
	};
}

test("discovers what bun test runs, without qualification tests, in a stable order", async () => {
	const names = [
		"a.test.ts",
		"b.test.js",
		"c.spec.tsx",
		"d_test.mjs",
		"e_spec.cts",
		"F.TEST.TS",
		".hidden.test.ts",
		"g.qualification.test.ts",
		"h.test.svelte.ts",
		"i.test.mjsx",
		"j.test.d.ts",
		"helper.ts",
		"node_modules/x/k.test.ts",
		".dir/l.test.ts",
		"deep/[id]/m.test.ts",
	];
	const dir = fixture(
		Object.fromEntries(
			names.flatMap((name) => [
				[`one/${name}`, passing],
				[`two/${name}`, passing],
			]),
		),
	);
	// Like Bun, discovery follows a link back to its root once, then stops at the cycle.
	symlinkSync(".", join(dir, "one/loop"));
	const report = join(dir, "report.xml");
	const bun = Bun.spawn(
		[process.execPath, "test", `--path-ignore-patterns=${runner.ignore}`, "./one", "./two"].concat([
			"--reporter=junit",
			`--reporter-outfile=${report}`,
			"--reporter-junit-suites=flat",
		]),
		{ cwd: dir, stdio: ["ignore", "ignore", "ignore"] },
	);
	expect(await bun.exited).toBe(0);
	const ran = [...readFileSync(report, "utf8").matchAll(/<testsuite\b[^>]* file="([^"]*)"/g)];
	const found = runner.discover(dir, ["./one", "./two"]);
	expect(found).toEqual([...found].sort());
	expect(found).toHaveLength(24);
	expect(found).toContain("./one/loop/deep/[id]/m.test.ts");
	expect(found).not.toContain("./one/loop/loop/a.test.ts");
	// Bun reports a file reached through a link by its real path.
	const real = (file: string) => `./${relative(realpathSync(dir), realpathSync(join(dir, file)))}`;
	expect(found.map(real).sort()).toEqual(ran.map(([, file]) => `./${file}`).sort());
});

test("the repository's discovery covers the four roots and the one .test.js", () => {
	const files = runner.discover(join(import.meta.dir, ".."));
	expect(files).toContain("./design/workspace/tests/state.test.js");
	expect(files).toContain("./scripts/test.test.ts");
	expect(files.some((file) => file.endsWith(".qualification.test.ts"))).toBe(false);
});

test("splits files into fixed batches and picks workers from total memory", () => {
	expect(runner.chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
	expect(runner.defaultWorkers(2 * 1024 ** 3)).toBe(1);
	expect(runner.defaultWorkers(4 * 1024 ** 3)).toBe(1);
	expect(runner.defaultWorkers(4 * 1024 ** 3 + 1)).toBe(2);
	// A container or cgroup limit below the machine's memory counts.
	const limit = process.constrainedMemory?.();
	expect(runner.usableMemory()).toBe(Math.min(totalmem(), limit || Number.POSITIVE_INFINITY));
});

test("each batch runs in a fresh isolated process", async () => {
	const probe = (name: string) =>
		`import { expect, test } from "bun:test"; import { appendFileSync } from "node:fs";
		test("${name}", () => {
			expect((globalThis as { leaked?: boolean }).leaked).toBeUndefined();
			(globalThis as { leaked?: boolean }).leaked = true;
			appendFileSync(${JSON.stringify(join(scratch, "pids"))}, process.pid + "\\n");
		});`;
	const dir = fixture({
		"a.test.ts": probe("a"),
		"b.test.ts": probe("b"),
		"c.test.ts": probe("c"),
	});
	const { results } = await run(
		dir,
		runner.chunk(["./a.test.ts", "./b.test.ts", "./c.test.ts"], 2),
		2,
	);
	expect(results.map((r) => [r.status, r.tests, r.problems])).toEqual([
		[0, 2, []],
		[0, 1, []],
	]);
	const pids = readFileSync(join(scratch, "pids"), "utf8").trim().split("\n");
	expect(pids).toHaveLength(3);
	expect(new Set(pids).size).toBe(2);
});

test("a failing batch fails the run with totals and a command that reproduces it", async () => {
	const dir = fixture({
		"a.test.ts": passing,
		"b.test.ts": passing,
		"[id]/c.test.ts": failing,
		"it's.test.ts": passing,
	});
	const ran = await run(dir, [
		["./a.test.ts", "./b.test.ts"],
		["./[id]/c.test.ts", "./it's.test.ts"],
	]);
	expect(ran.results.map((r) => [r.tests, r.failures, r.status === 0])).toEqual([
		[2, 0, true],
		[2, 1, false],
	]);
	const command = `bun test --isolate './[id]/c.test.ts' './it'\\''s.test.ts'`;
	expect(ran.output).toContain(`Batch 2 failed (exit 1). Reproduce with:\n  ${command}\n`);
	expect(ran.output).not.toContain("Batch 1 failed");
	expect(runner.summarize(ran.results, 4, undefined, ran.print)).toBe(1);
	expect(ran.output).toContain("3 pass, 0 skip, 1 fail across 4 of 4 files in 2 batches.");
	expect(ran.output).toContain("Failed batches: 2.");
	const shell = Bun.spawn(["sh", "-c", command.replace("bun", process.execPath)], {
		cwd: dir,
		stdio: ["ignore", "ignore", "pipe"],
	});
	expect(await shell.exited).toBe(1);
	expect(await new Response(shell.stderr).text()).toContain("Ran 2 tests across 2 files.");
});

test("a file reached through a link is verified against Bun's real path", async () => {
	const dir = fixture({ "real/a.test.ts": passing });
	symlinkSync("real", join(dir, "link"));
	const { results } = await run(dir, [["./link/a.test.ts"]]);
	expect(results.map((r) => [r.status, r.tests, r.ran, r.problems])).toEqual([[0, 1, 1, []]]);
});

test("a listed file that doesn't run exactly once fails its batch", async () => {
	const dir = fixture({ "a.test.ts": passing });
	const { results, output } = await run(dir, [["./a.test.ts", "./gone.test.ts"]]);
	expect(results[0].problems).toEqual(["./gone.test.ts ran 0 times"]);
	expect(output).toContain("Not verified: ./gone.test.ts ran 0 times");
	expect(runner.readReport("", ["./a.test.ts"]).problems).toEqual(["no JUnit report"]);
	const twice = `<testsuites tests="2" failures="0" skipped="0">
		<testsuite name="a" file="a.test.ts"></testsuite><testsuite name="a" file="a.test.ts">`;
	expect(runner.readReport(twice, ["./a.test.ts"]).problems).toEqual(["./a.test.ts ran 2 times"]);
	const suite = `<testsuite name="a" file="a.test.ts">`;
	const once = (attrs: string) =>
		runner.readReport(`<testsuites ${attrs}>${suite}`, ["./a.test.ts"]);
	expect(once(`tests="1" failures="0"`)).toMatchObject({ ran: 1, problems: [] });
	expect(once(`tests="1" failures="0" errors="2"`).problems).toEqual([
		"the report counts 2 errors",
	]);
	expect(once(`failures="0"`).problems).toEqual(["the report's tests count is missing or invalid"]);
	expect(once(`tests="1" failures="x"`).problems).toEqual([
		"the report's failures count is missing or invalid",
	]);
});

test("the summary counts files the reports verified, not files listed", async () => {
	const dir = fixture({ "a.test.ts": passing });
	const ran = await run(dir, [["./a.test.ts", "./gone.test.ts"]]);
	expect(ran.results[0].ran).toBe(1);
	expect(runner.summarize(ran.results, 2, undefined, ran.print)).toBe(1);
	expect(ran.output).toContain("across 1 of 2 files");
	expect(ran.output).toContain("Only 1 of 2 files ran.");
	// Peaks round up, so one just over a limit never prints as the limit.
	const over = [{ ...ran.results[0], peak: 768.2 * 1024 * 1024 }];
	expect(runner.summarize(over, 1, 768, ran.print)).toBe(1);
	expect(ran.output).toContain("Batch 1 peaked at 769 MiB, over SILUET_TEST_MAX_MB=768");
	// Errors are neither passes nor failures.
	const errored = [{ ...ran.results[0], tests: 3, failures: 1, errors: 1, skipped: 0 }];
	expect(runner.summarize(errored, 1, undefined, ran.print)).toBe(1);
	expect(ran.output).toContain("1 pass, 0 skip, 1 fail across");
});

test("a spawn or log failure stops the run, then waits for running batches before cleaning up", async () => {
	const pidFile = join(scratch, "cut.pid");
	const dir = fixture({
		// The first batch ends only once the slow one is running.
		"a.test.ts": `import { test } from "bun:test"; import { existsSync } from "node:fs";
			test("waits", async () => { while (!existsSync(${JSON.stringify(pidFile)})) await Bun.sleep(20); });`,
		"slow.test.ts": `import { test } from "bun:test"; import { writeFileSync } from "node:fs";
			test("slow", async () => { writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); await Bun.sleep(30_000); }, 60_000);`,
		"later.test.ts": passing,
	});
	const before = new Set(readdirSync(tmpdir()));
	let output = "";
	const print = (text: string) => {
		if (text.includes("Batch 1/3")) throw new Error("log failed");
		output += text;
	};
	const batches = [["./a.test.ts"], ["./slow.test.ts"], ["./later.test.ts"]];
	const started = performance.now();
	const { done } = runner.runBatches({ cwd: dir, batches, workers: 2, print });
	expect(await done.catch((error: Error) => error.message)).toBe("log failed");
	expect(performance.now() - started).toBeLessThan(20_000);
	expect(() => process.kill(Number(readFileSync(pidFile, "utf8")), 0)).toThrow();
	expect(output).toContain("--- Batch 2/3: 1 files, stopped after");
	expect(output).not.toContain("FAILED");
	expect(output).not.toContain("Batch 3/3");
	const left = readdirSync(tmpdir()).filter((name) => !before.has(name));
	expect(left.filter((name) => name.startsWith("siluet-test-"))).toEqual([]);
}, 30_000);

/** A tree of one slow test under `main`, run in its own process; resolves once the test runs. */
async function slowHarness(name: string, slow: string) {
	const pidFile = join(scratch, `${name}.pid`);
	const dir = fixture({
		"src/slow.test.ts": `import { test } from "bun:test"; import { writeFileSync } from "node:fs";
			${slow}
			test("slow", async () => { writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); await Bun.sleep(30_000); }, 60_000);`,
		"scripts/.keep": "",
		"design/workspace/tests/.keep": "",
		"tests/fixtures/.keep": "",
		"harness.ts": `import { main } from ${JSON.stringify(join(import.meta.dir, "test.ts"))};
			process.exit(await main([], import.meta.dir));`,
	});
	const harness = Bun.spawn([process.execPath, join(dir, "harness.ts")], {
		env: { ...process.env, SILUET_TEST_WORKERS: "1" },
		stdio: ["ignore", "ignore", "ignore"],
	});
	let exited = false;
	void harness.exited.then(() => {
		exited = true;
	});
	// An early exit or a hang fails here instead of at the test timeout.
	for (let i = 0; i < 200 && !exited && !existsSync(pidFile); i++) await Bun.sleep(50);
	expect(exited).toBe(false);
	expect(existsSync(pidFile)).toBe(true);
	return { harness, pid: Number(readFileSync(pidFile, "utf8")) };
}

test("forwards a termination signal to the running batch", async () => {
	const { harness, pid } = await slowHarness("slow", "");
	harness.kill("SIGTERM");
	expect(await harness.exited).toBe(143);
	expect(() => process.kill(pid, 0)).toThrow();
});

// `bun run test` runs heavy.ts and this runner in one process group, so one Ctrl-C arrives twice:
// from the terminal and forwarded by heavy.ts. Only a repeat 1.5 s later forces a kill.
test("a signal repeated at once still lets the batch clean up", async () => {
	const cleaned = join(scratch, "cleaned");
	const { harness, pid } = await slowHarness(
		"cleanup",
		`process.on("SIGTERM", async () => { await Bun.sleep(300); writeFileSync(${JSON.stringify(cleaned)}, "done"); process.exit(143); });`,
	);
	harness.kill("SIGTERM");
	await Bun.sleep(10);
	harness.kill("SIGTERM");
	expect(await harness.exited).toBe(143);
	expect(readFileSync(cleaned, "utf8")).toBe("done");
	expect(() => process.kill(pid, 0)).toThrow();
});

/** Whether `pid` is gone, polling up to 2 s while its new parent reaps it. */
async function gone(pid: number) {
	for (let i = 0; i < 40; i++) {
		try {
			process.kill(pid, 0);
		} catch {
			return true;
		}
		await Bun.sleep(50);
	}
	return false;
}

test.skipIf(!runner.sampled)(
	"stopping a batch also stops the processes its tests started",
	async () => {
		const sleepFile = join(scratch, "sleep.pid");
		const dir = fixture({
			"spawns.test.ts": `import { test } from "bun:test"; import { writeFileSync } from "node:fs";
			test("spawns", async () => {
				const sleep = Bun.spawn(["sleep", "30"], { stdio: ["ignore", "ignore", "ignore"] });
				writeFileSync(${JSON.stringify(sleepFile)}, String(sleep.pid));
				await sleep.exited;
			}, 60_000);`,
		});
		const { done, stop } = runner.runBatches({
			cwd: dir,
			batches: [["./spawns.test.ts"]],
			workers: 1,
			print: () => {},
		});
		for (let i = 0; i < 200 && !existsSync(sleepFile); i++) await Bun.sleep(50);
		const sleep = Number(readFileSync(sleepFile, "utf8"));
		try {
			stop("SIGTERM");
			expect((await done).stopped).toBe("SIGTERM");
			expect(await gone(sleep)).toBe(true);
		} finally {
			try {
				process.kill(sleep, "SIGKILL");
			} catch {}
		}
	},
	30_000,
);

test.skipIf(!runner.sampled)("the memory sampler sees Blob memory that RSS misses", async () => {
	// One large chunk puts the Blob in a memfd: shared memory outside the process's RSS. VmHWM is
	// the child's own RSS peak; its maxRSS would also count this test process's RSS at spawn.
	const hwm = join(scratch, "blob.hwm");
	const dir = fixture({
		"blob.test.ts": `import { expect, test } from "bun:test"; import { readFileSync, writeFileSync } from "node:fs";
			test("blob", async () => {
				const blob = new Blob([new Uint8Array(128 << 20)]);
				await Bun.sleep(1000);
				expect(blob.size).toBe(128 << 20);
				writeFileSync(${JSON.stringify(hwm)}, readFileSync("/proc/self/status", "utf8").match(/VmHWM:\\s+(\\d+)/)[1]);
			});`,
	});
	const ran = await run(dir, [["./blob.test.ts"]]);
	const { results } = ran;
	const MiB = 1024 * 1024;
	expect(results[0].status).toBe(0);
	expect(Number(readFileSync(hwm, "utf8")) * 1024).toBeLessThan(100 * MiB);
	expect(results[0].peak).toBeGreaterThan(128 * MiB);
	expect(runner.summarize(results, 1, 100, ran.print)).toBe(1);
	expect(ran.output).toContain(
		"over SILUET_TEST_MAX_MB=100:\n  bun test --isolate ./blob.test.ts\n",
	);
	expect(runner.summarize(results, 1, 1000, () => {})).toBe(0);
});

test("arguments that name paths or filters replace the default roots", () => {
	expect(runner.hasPaths(["./x.test.ts"])).toBe(true);
	expect(runner.hasPaths(["--bail", "media"])).toBe(true);
	expect(runner.hasPaths(["--parallel", "media"])).toBe(true);
	expect(runner.hasPaths(["-t", "name", "--timeout", "60000"])).toBe(false);
	expect(runner.hasPaths(["--timeout=60000"])).toBe(false);
	for (const flag of ["--retry", "--reporter-junit-suites", "--parallel-delay", "--env-file"])
		expect(runner.hasPaths([flag, "value"])).toBe(false);
	expect(runner.hasPaths(["--environment", "happy-dom", "--preload", "./setup.ts"])).toBe(false);
	expect(runner.hasPaths(["--files-from", "list.txt"])).toBe(true);
	expect(runner.hasPaths(["--files-from=list.txt"])).toBe(true);
	expect(runner.hasPaths(["--", "-odd.test.ts"])).toBe(true);
	expect(runner.hasPaths(["--timeout", "60000", "--"])).toBe(false);
});

test("a run that discovers no test files fails", async () => {
	const dir = fixture({
		"src/helper.ts": "",
		"scripts/.keep": "",
		"design/workspace/tests/.keep": "",
		"tests/fixtures/.keep": "",
	});
	let output = "";
	const print = (text: string) => {
		output += text;
	};
	const env = { ...process.env, SILUET_TEST_WORKERS: "1" };
	expect(await runner.main([], dir, env, { print, warn: print })).toBe(1);
	expect(output).toBe(
		"No test files found under ./src, ./scripts, ./design/workspace/tests, ./tests/fixtures.\n",
	);
});
