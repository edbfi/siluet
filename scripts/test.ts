// Runs the unit suite in fixed-size batches, each in a fresh `bun test` process, so peak memory
// depends on the batch size and worker count instead of the suite size. A long-lived worker keeps
// memory across files (see "Bounded local checks" in docs/decisions.md).
//
// With test paths or filters, it runs `bun test` directly with them instead.
import {
	closeSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { constants, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";

export const roots = ["./src", "./scripts", "./design/workspace/tests", "./tests/fixtures"];
export const ignore = "**/*.qualification.test.ts";
const MiB = 1024 * 1024;
const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
type Stop = (typeof signals)[number];

// Bun's own discovery: these names in any case, skipping node_modules and dot directories, and
// following symlinks except broken ones.
const testName = /[._](test|spec)\.([jt]sx?|[cm][jt]s)$/i;
const ignored = new Bun.Glob(ignore);

/** Test files under `roots`, relative to `cwd` with a `./` prefix, in a stable order. */
export function discover(cwd: string, from = roots) {
	const files: string[] = [];
	const walk = (dir: string) => {
		for (const entry of readdirSync(join(cwd, dir), { withFileTypes: true })) {
			const path = `${dir}/${entry.name}`;
			let isDir = entry.isDirectory();
			if (entry.isSymbolicLink())
				try {
					isDir = statSync(join(cwd, path)).isDirectory();
				} catch {
					continue;
				}
			if (isDir) {
				if (entry.name !== "node_modules" && !entry.name.startsWith(".")) walk(path);
			} else if (testName.test(entry.name) && !ignored.match(path.slice(2))) files.push(path);
		}
	};
	for (const root of from) walk(root);
	return files.sort();
}

export function chunk<T>(items: T[], size: number) {
	const batches: T[][] = [];
	for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
	return batches;
}

/** One batch at a time up to 4 GiB of RAM, else two. */
export const defaultWorkers = (bytes = totalmem()) => (bytes <= 4 * 1024 * MiB ? 1 : 2);

function count(env: NodeJS.ProcessEnv, name: string, fallback: number, max: number) {
	const value = Number(env[name] || fallback);
	if (!Number.isInteger(value) || value < 1 || value > max)
		throw new Error(`${name} must be an integer from 1 to ${max}.`);
	return value;
}

const quote = (arg: string) =>
	/^[\w./=-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;
/** A command that reruns exactly these files. */
export const reproduce = (files: string[]) => ["bun test --isolate", ...files.map(quote)].join(" ");

// Memory sampling (Linux). A batch's footprint is the sum over its process tree of private and
// file-backed resident pages, plus shared memory: the larger of mapped shmem (RssShmem) and memfd
// files the tree holds open. Bun keeps large Blobs in unmapped memfds, which RSS and
// `resourceUsage().maxRSS` never see. Attribution is per tree, so other processes on the machine
// and parallel batches don't skew it, unlike a /proc/meminfo delta.
//
// Limits: samples every 250 ms, so the peak also takes the child's maxRSS for short spikes. On
// Linux that maxRSS includes this runner's own RSS at spawn, which is small. Shared file pages
// count once per process. Tmpfs files, memfds the tree no longer holds open and page cache that
// a cgroup would charge are not counted. Elsewhere (macOS) only the child's maxRSS is available.
export const sampled = process.platform === "linux" && exists("/proc/self/status");
export const method = sampled
	? "process tree RSS plus memfd shared memory, sampled every 250 ms"
	: "the child's maxRSS only; Blob shared memory isn't counted on this platform";

function exists(path: string) {
	try {
		statSync(path);
		return true;
	} catch {
		return false;
	}
}

function childrenByParent() {
	const children = new Map<number, number[]>();
	for (const name of readdirSync("/proc")) {
		if (!/^\d+$/.test(name)) continue;
		try {
			const stat = readFileSync(`/proc/${name}/stat`, "utf8");
			const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
			children.set(parent, [...(children.get(parent) ?? []), Number(name)]);
		} catch {}
	}
	return children;
}

/** Bytes in use by `pid` and its descendants, as described above. */
export function treeBytes(pid: number, children = childrenByParent()) {
	let resident = 0;
	let mapped = 0;
	const memfds = new Map<string, number>();
	const stack = [pid];
	while (stack.length) {
		const current = stack.pop() as number;
		stack.push(...(children.get(current) ?? []));
		try {
			const status = readFileSync(`/proc/${current}/status`, "utf8");
			const kb = (field: string) =>
				Number(status.match(new RegExp(`${field}:\\s+(\\d+)`))?.[1] ?? 0);
			resident += (kb("RssAnon") + kb("RssFile")) * 1024;
			mapped += kb("RssShmem") * 1024;
			for (const fd of readdirSync(`/proc/${current}/fd`)) {
				const link = `/proc/${current}/fd/${fd}`;
				try {
					if (!readlinkSync(link).startsWith("/memfd:")) continue;
					const file = statSync(link);
					memfds.set(`${file.dev}:${file.ino}`, file.blocks * 512);
				} catch {}
			}
		} catch {}
	}
	const held = [...memfds.values()].reduce((sum, bytes) => sum + bytes, 0);
	return resident + Math.max(mapped, held);
}

export type Result = {
	index: number;
	files: string[];
	status: number;
	seconds: number;
	peak: number;
	maxRSS: number;
	tests: number;
	failures: number;
	skipped: number;
	/** Files that did not run exactly once, or why the run couldn't be checked. */
	problems: string[];
};

const decode = (text: string) =>
	text.replace(/&(#x?[\da-f]+|amp|lt|gt|quot|apos);/gi, (_, code: string) => {
		const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
		if (code in named) return named[code];
		return String.fromCodePoint(
			Number(code[1].toLowerCase() === "x" ? `0${code.slice(1)}` : code.slice(1)),
		);
	});

/** Totals and per-file problems from Bun's flat JUnit report for one batch. */
export function readReport(xml: string, files: string[]) {
	const attr = (tag: string, name: string) =>
		Number(tag.match(new RegExp(` ${name}="(\\d+)"`))?.[1]);
	const top = xml.match(/<testsuites\b[^>]*>/)?.[0];
	if (!top) return { tests: 0, failures: 0, skipped: 0, problems: ["no JUnit report"] };
	const seen = new Map<string, number>();
	for (const [, file] of xml.matchAll(/<testsuite\b[^>]* file="([^"]*)"/g)) {
		const path = `./${decode(file).replace(/^\.\//, "")}`;
		seen.set(path, (seen.get(path) ?? 0) + 1);
	}
	const problems = files.flatMap((file) => {
		const times = seen.get(file) ?? 0;
		seen.delete(file);
		return times === 1 ? [] : [`${file} ran ${times} times`];
	});
	for (const [file, times] of seen) problems.push(`${file} ran ${times} times but wasn't listed`);
	const [tests, failures, skipped] = ["tests", "failures", "skipped"].map((name) =>
		attr(top, name),
	);
	return { tests, failures, skipped, problems };
}

export type Options = {
	cwd: string;
	batches: string[][];
	workers: number;
	print?: (text: string) => void;
	env?: NodeJS.ProcessEnv;
};

/** Runs the batches, `workers` at a time. `stop` forwards a signal and starts nothing new. */
export function runBatches({ cwd, batches, workers, print = write, env = process.env }: Options) {
	const scratch = mkdtempSync(join(tmpdir(), "siluet-test-"));
	const running = new Map<Subprocess, { peak: number }>();
	const color = process.stdout.isTTY && !env.NO_COLOR ? { FORCE_COLOR: "1" } : {};
	let stopped: Stop | undefined;
	const timer = setInterval(() => {
		if (!sampled || !running.size) return;
		const children = childrenByParent();
		for (const [child, usage] of running)
			usage.peak = Math.max(usage.peak, treeBytes(child.pid, children));
	}, 250);

	async function run(index: number): Promise<Result> {
		const files = batches[index];
		const base = join(scratch, `batch-${index + 1}`);
		writeFileSync(`${base}.txt`, `${files.join("\n")}\n`);
		const log = openSync(`${base}.log`, "w");
		const started = performance.now();
		const child = Bun.spawn(
			[
				process.execPath,
				"test",
				"--isolate",
				`--files-from=${base}.txt`,
				"--reporter=junit",
				`--reporter-outfile=${base}.xml`,
				"--reporter-junit-suites=flat",
			],
			{ cwd, env: { ...env, ...color }, stdio: ["ignore", log, log] },
		);
		closeSync(log);
		const usage = { peak: 0 };
		running.set(child, usage);
		const status = await child.exited;
		running.delete(child);
		const seconds = (performance.now() - started) / 1000;
		const maxRSS = child.resourceUsage()?.maxRSS ?? 0;
		let report: ReturnType<typeof readReport>;
		try {
			report = readReport(readFileSync(`${base}.xml`, "utf8"), files);
		} catch {
			report = readReport("", files);
		}
		const result = { index, files, status, seconds, peak: Math.max(usage.peak, maxRSS), maxRSS };
		const done = { ...result, ...report };
		const ok = !status && !report.problems.length && !report.failures;
		print(
			`\n--- Batch ${index + 1}/${batches.length}: ${files.length} files, ${ok ? "passed" : "FAILED"} in ${seconds.toFixed(1)} s, peak ${mb(done.peak)}\n`,
		);
		print(readFileSync(`${base}.log`, "utf8"));
		if (!ok) {
			for (const problem of report.problems) print(`Not verified: ${problem}\n`);
			print(`Batch ${index + 1} failed (exit ${status}). Reproduce with:\n  ${reproduce(files)}\n`);
		}
		return done;
	}

	const done = (async () => {
		const results: Result[] = [];
		let next = 0;
		const lane = async () => {
			while (!stopped && next < batches.length) results.push(await run(next++));
		};
		try {
			await Promise.all(Array.from({ length: Math.min(workers, batches.length) }, lane));
		} finally {
			clearInterval(timer);
			rmSync(scratch, { recursive: true, force: true });
		}
		return { results: results.sort((a, b) => a.index - b.index), stopped };
	})();
	const stop = (signal: Stop) => {
		stopped = signal;
		for (const child of running.keys()) child.kill(signal);
	};
	return { done, stop };
}

function write(text: string) {
	process.stdout.write(text);
}

const mb = (bytes: number) => `${Math.round(bytes / MiB)} MB`;

/** The summary table, totals and guard. Returns the exit status. */
export function summarize(
	results: Result[],
	expected: number,
	limit: number | undefined,
	print = write,
) {
	const width = String(results.length).length;
	print("\nBatch  Files  Time      Peak\n");
	for (const r of results)
		print(
			`${String(r.index + 1).padEnd(Math.max(width, 5))}  ${String(r.files.length).padEnd(5)}  ${`${r.seconds.toFixed(1)} s`.padEnd(8)}  ${mb(r.peak)}\n`,
		);
	const sum = (key: "tests" | "failures" | "skipped") =>
		results.reduce((total, r) => total + (r[key] || 0), 0);
	const failed = results.filter((r) => r.status || r.problems.length || r.failures);
	const ran = results.reduce((total, r) => total + r.files.length, 0);
	const pass = sum("tests") - sum("failures") - sum("skipped");
	print(
		`\n${pass} pass, ${sum("skipped")} skip, ${sum("failures")} fail across ${ran} of ${expected} files in ${results.length} batches.\n`,
	);
	print(`Peak per batch: ${method}.\n`);
	let status = failed.length || ran !== expected ? 1 : 0;
	if (ran !== expected) print(`Only ${ran} of ${expected} files ran.\n`);
	if (failed.length) print(`Failed batches: ${failed.map((r) => r.index + 1).join(", ")}.\n`);
	if (limit !== undefined)
		for (const r of results.filter((r) => r.peak > limit * MiB)) {
			status = 1;
			print(
				`Batch ${r.index + 1} peaked at ${mb(r.peak)}, over SILUET_TEST_MAX_MB=${limit}:\n  ${reproduce(r.files)}\n`,
			);
		}
	return status;
}

// Flags whose value may follow as a separate argument; any other bare argument is a path or filter.
const valued = new Set([
	"-t",
	"--test-name-pattern",
	"--timeout",
	"--rerun-each",
	"--seed",
	"-r",
	"--preload",
	"--reporter",
	"--reporter-outfile",
	"--coverage-reporter",
	"--coverage-dir",
	"--path-ignore-patterns",
	"--shard",
	"--timings",
	"--files-from",
	"--max-concurrency",
]);
export const hasPaths = (args: string[]) =>
	args.some((arg, i) => !arg.startsWith("-") && !valued.has(args[i - 1]));

export async function main(args: string[], cwd: string, env = process.env) {
	const workers = count(env, "SILUET_TEST_WORKERS", defaultWorkers(), 64);
	let stop: (signal: Stop) => void = () => {};
	let stopped: Stop | undefined;
	for (const signal of signals)
		process.on(signal, () => {
			stopped = signal;
			stop(signal);
		});

	if (args.length) {
		const command = [process.execPath, "test", `--parallel=${workers}`];
		command.push(`--path-ignore-patterns=${ignore}`, ...(hasPaths(args) ? [] : roots), ...args);
		const child = Bun.spawn(command, { cwd, env, stdio: ["inherit", "inherit", "inherit"] });
		stop = (signal) => child.kill(signal);
		const status = await child.exited;
		return stopped ? 128 + constants.signals[stopped] : status;
	}

	const size = count(env, "SILUET_TEST_BATCH", 16, 10_000);
	const limit = env.SILUET_TEST_MAX_MB ? count(env, "SILUET_TEST_MAX_MB", 1, 1e6) : undefined;
	const files = discover(cwd);
	const batches = chunk(files, size);
	write(
		`Running ${files.length} test files in ${batches.length} batches of up to ${size}, ${workers} at a time.\n`,
	);
	const run = runBatches({ cwd, batches, workers, env });
	stop = run.stop;
	const { results } = await run.done;
	if (stopped) return 128 + constants.signals[stopped];
	return summarize(results, files.length, limit);
}

if (import.meta.main) process.exit(await main(Bun.argv.slice(2), join(import.meta.dir, "..")));
