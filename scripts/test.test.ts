import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
	expect(found).toEqual(ran.map(([, file]) => `./${file}`).sort());
	expect(found).toEqual([...found].sort());
	expect(found).toHaveLength(16);
});

test("the repository's discovery covers the four roots and the one .test.js", () => {
	const files = runner.discover(join(import.meta.dir, ".."));
	expect(files).toContain("./design/workspace/tests/state.test.js");
	expect(files).toContain("./scripts/test.test.ts");
	expect(files.some((file) => file.endsWith(".qualification.test.ts"))).toBe(false);
	expect(files.every((file) => runner.roots.some((root) => file.startsWith(`${root}/`)))).toBe(
		true,
	);
});

test("splits files into fixed batches and picks workers from total memory", () => {
	expect(runner.chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
	expect(runner.defaultWorkers(2 * 1024 ** 3)).toBe(1);
	expect(runner.defaultWorkers(4 * 1024 ** 3)).toBe(1);
	expect(runner.defaultWorkers(4 * 1024 ** 3 + 1)).toBe(2);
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

test("a listed file that doesn't run exactly once fails its batch", async () => {
	const dir = fixture({ "a.test.ts": passing });
	const { results, output } = await run(dir, [["./a.test.ts", "./gone.test.ts"]]);
	expect(results[0].problems).toEqual(["./gone.test.ts ran 0 times"]);
	expect(output).toContain("Not verified: ./gone.test.ts ran 0 times");
	expect(runner.readReport("", ["./a.test.ts"]).problems).toEqual(["no JUnit report"]);
	const twice = `<testsuites tests="2" failures="0" skipped="0">
		<testsuite name="a" file="a.test.ts"></testsuite><testsuite name="a" file="a.test.ts">`;
	expect(runner.readReport(twice, ["./a.test.ts"]).problems).toEqual(["./a.test.ts ran 2 times"]);
});

test("forwards a termination signal to the running batch", async () => {
	const pidFile = join(scratch, "slow.pid");
	const dir = fixture({
		"src/slow.test.ts": `import { test } from "bun:test"; import { writeFileSync } from "node:fs";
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
	while (!existsSync(pidFile)) await Bun.sleep(50);
	const pid = Number(readFileSync(pidFile, "utf8"));
	harness.kill("SIGTERM");
	expect(await harness.exited).toBe(143);
	expect(() => process.kill(pid, 0)).toThrow();
});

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
	expect(runner.hasPaths(["-t", "name", "--timeout", "60000"])).toBe(false);
	expect(runner.hasPaths(["--timeout=60000"])).toBe(false);
});
