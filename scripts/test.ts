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
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { constants, tmpdir, totalmem } from "node:os";
import { join, relative } from "node:path";
import type { Subprocess } from "bun";

export const roots = [
	"./src",
	"./pipeline",
	"./scripts",
	"./design/workspace/tests",
	"./tests/fixtures",
];
export const ignore = "**/*.qualification.test.ts";
const MiB = 1024 * 1024;
const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
type Stop = (typeof signals)[number];

// Bun's own discovery: these names in any case, skipping node_modules and dot directories, and
// following symlinks except broken ones. Like Bun, it stops at a directory already open on the
// way down from the root, so a symlink cycle is walked at most once.
const testName = /[._](test|spec)\.([jt]sx?|[cm][jt]s)$/i;
const ignored = new Bun.Glob(ignore);

/** Test files under `roots`, relative to `cwd` with a `./` prefix, in a stable order. */
export function discover(cwd: string, from = roots) {
	const files: string[] = [];
	const walk = (dir: string, open: Set<string>) => {
		for (const entry of readdirSync(join(cwd, dir), { withFileTypes: true })) {
			const path = `${dir}/${entry.name}`;
			if (!entry.isDirectory() && !entry.isSymbolicLink()) {
				if (testName.test(entry.name) && !ignored.match(path.slice(2))) files.push(path);
				continue;
			}
			let stat: ReturnType<typeof statSync>;
			try {
				stat = statSync(join(cwd, path));
			} catch {
				continue;
			}
			if (!stat.isDirectory()) {
				if (testName.test(entry.name) && !ignored.match(path.slice(2))) files.push(path);
				continue;
			}
			const id = `${stat.dev}:${stat.ino}`;
			if (entry.name === "node_modules" || entry.name.startsWith(".") || open.has(id)) continue;
			walk(path, new Set(open).add(id));
		}
	};
	// Bun doesn't count the root itself, so a link back to it is followed once.
	for (const root of from) walk(root, new Set());
	return files.sort();
}

export function chunk<T>(items: T[], size: number) {
	const batches: T[][] = [];
	for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
	return batches;
}

/** Memory this process may use: the machine's, or a lower container or cgroup limit. */
export const usableMemory = () =>
	Math.min(totalmem(), process.constrainedMemory?.() || Number.POSITIVE_INFINITY);
/** One batch at a time up to 4 GiB of usable memory, else two. */
export const defaultWorkers = (bytes = usableMemory()) => (bytes <= 4 * 1024 * MiB ? 1 : 2);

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

// Memory sampling (Linux). The peak is a sampled estimate, not an exact high-water mark. A
// batch's footprint is the sum over its process tree, found through each thread's `children`
// file, of private and file-backed resident pages, plus shared memory: the larger of mapped shmem
// (RssShmem) and memfd files the tree holds open. Bun keeps large Blobs in unmapped memfds, which
// RSS and `resourceUsage().maxRSS` never see. Attribution is per tree, so other processes on the
// machine and parallel batches don't skew it, unlike a /proc/meminfo delta.
//
// Limits: samples every 250 ms, so the peak also takes the child's maxRSS for short spikes. On
// Linux that maxRSS includes this runner's own RSS at spawn, which is small. Shared file pages
// count once per process. Tmpfs files, memfds the tree no longer holds open, a child that
// reparents away from the tree and page cache that a cgroup would charge are not counted.
// Elsewhere (macOS) only the child's maxRSS is available.
export const sampled =
	process.platform === "linux" && exists(`/proc/self/task/${process.pid}/children`);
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

/** Direct children of `pid`, across all its threads. */
function childrenOf(pid: number) {
	const children: number[] = [];
	try {
		for (const task of readdirSync(`/proc/${pid}/task`))
			try {
				for (const child of readFileSync(`/proc/${pid}/task/${task}/children`, "utf8").split(" "))
					if (child.trim()) children.push(Number(child));
			} catch {}
	} catch {}
	return children;
}

/**
 * Signal a running batch's whole process tree on Linux, found as above, then the batch itself, so
 * processes its tests started don't outlive it. The tree stays in the runner's process group, so a
 * harness's group kill still reaches it. Elsewhere only the batch is signalled.
 */
function signalTree(child: Subprocess, signal: NodeJS.Signals) {
	if (sampled && child.exitCode === null && child.signalCode === null) {
		const stack = childrenOf(child.pid);
		while (stack.length) {
			const pid = stack.pop() as number;
			stack.push(...childrenOf(pid));
			try {
				process.kill(pid, signal);
			} catch {}
		}
	}
	child.kill(signal);
}

/** Bytes in use by `pid` and its descendants, as described above. */
export function treeBytes(pid: number) {
	let resident = 0;
	let mapped = 0;
	const memfds = new Map<string, number>();
	const stack = [pid];
	while (stack.length) {
		const current = stack.pop() as number;
		stack.push(...childrenOf(current));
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
	errors: number;
	skipped: number;
	/** Listed files the report shows ran exactly once. */
	ran: number;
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

/**
 * Totals and per-file problems from Bun's flat JUnit report for one batch. Bun reports a file
 * reached through a link by its real path, so with `cwd` both the listed and the reported paths
 * compare by real path relative to it; a path that doesn't resolve compares as written.
 */
export function readReport(xml: string, files: string[], cwd?: string) {
	const top = xml.match(/<testsuites\b[^>]*>/)?.[0];
	if (!top)
		return { tests: 0, failures: 0, errors: 0, skipped: 0, ran: 0, problems: ["no JUnit report"] };
	/** A count on the report, `undefined` when absent and NaN when malformed. */
	const attr = (name: string) => {
		const value = top.match(new RegExp(` ${name}="([^"]*)"`))?.[1];
		return value === undefined ? undefined : /^\d+$/.test(value) ? Number(value) : Number.NaN;
	};
	const root = cwd === undefined ? undefined : realpathSync(cwd);
	const canonical = (file: string) => {
		const path = `./${file.replace(/^\.\//, "")}`;
		if (root === undefined) return path;
		try {
			return `./${relative(root, realpathSync(join(root, path)))}`;
		} catch {
			return path;
		}
	};
	const tally = (paths: string[]) => {
		const counts = new Map<string, number>();
		for (const path of paths) counts.set(path, (counts.get(path) ?? 0) + 1);
		return counts;
	};
	const seen = tally(
		[...xml.matchAll(/<testsuite\b[^>]* file="([^"]*)"/g)].map(([, file]) =>
			canonical(decode(file)),
		),
	);
	// Two listed paths to one real file expect it twice.
	const listed = files.map(canonical);
	const expected = tally(listed);
	let ran = 0;
	const problems = files.flatMap((file, i) => {
		const times = seen.get(listed[i]) ?? 0;
		if (times === expected.get(listed[i])) {
			ran++;
			return [];
		}
		return [`${file} ran ${times} times`];
	});
	for (const [file, times] of seen)
		if (!expected.has(file)) problems.push(`${file} ran ${times} times but wasn't listed`);
	// Bun writes no `errors`; a report that does must have none.
	const [tests, failures, errors = 0, skipped = 0] = ["tests", "failures", "errors", "skipped"].map(
		attr,
	);
	const counts = { tests, failures, errors, skipped };
	for (const [name, value] of Object.entries(counts))
		if (!Number.isSafeInteger(value))
			problems.push(`the report's ${name} count is missing or invalid`);
	if ((errors as number) > 0) problems.push(`the report counts ${errors} errors`);
	const count = (value: number | undefined) =>
		Number.isSafeInteger(value) ? (value as number) : 0;
	return {
		tests: count(tests),
		failures: count(failures),
		errors: count(errors),
		skipped: count(skipped),
		ran,
		problems,
	};
}

export type Options = {
	cwd: string;
	batches: string[][];
	workers: number;
	print?: (text: string) => void;
	env?: NodeJS.ProcessEnv;
};

/**
 * Runs the batches, `workers` at a time. `stop` forwards a signal, or SIGKILL when `force`, to
 * each running batch's process tree and starts nothing new. If spawning or logging a batch
 * throws, the run stops the same way and `done` rejects once every child has exited.
 * The runner removes its `scratch` directory before `done` settles.
 */
export function runBatches({ cwd, batches, workers, print = write, env = process.env }: Options) {
	const scratch = mkdtempSync(join(tmpdir(), "siluet-test-"));
	const running = new Map<Subprocess, { peak: number }>();
	const color = process.stdout.isTTY && !env.NO_COLOR ? { FORCE_COLOR: "1" } : {};
	let stopped: Stop | undefined;
	let failure: { error: unknown } | undefined;
	const cut = () => stopped !== undefined || failure !== undefined;
	const timer = setInterval(() => {
		if (!sampled) return;
		for (const [child, usage] of running) usage.peak = Math.max(usage.peak, treeBytes(child.pid));
	}, 250);

	async function run(index: number): Promise<Result> {
		const files = batches[index];
		const base = join(scratch, `batch-${index + 1}`);
		writeFileSync(`${base}.txt`, `${files.join("\n")}\n`);
		const log = openSync(`${base}.log`, "w");
		const started = performance.now();
		const usage = { peak: 0 };
		let child: Subprocess;
		try {
			child = Bun.spawn(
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
			running.set(child, usage);
		} finally {
			closeSync(log);
		}
		const status = await child.exited.finally(() => running.delete(child));
		const seconds = (performance.now() - started) / 1000;
		const maxRSS = child.resourceUsage()?.maxRSS ?? 0;
		let report: ReturnType<typeof readReport>;
		try {
			report = readReport(readFileSync(`${base}.xml`, "utf8"), files, cwd);
		} catch {
			report = readReport("", files);
		}
		const result = { index, files, status, seconds, peak: Math.max(usage.peak, maxRSS), maxRSS };
		const done = { ...result, ...report };
		const header = `\n--- Batch ${index + 1}/${batches.length}: ${files.length} files`;
		// A batch the run cut short failed because it was stopped; its output would only mislead.
		if (cut()) {
			print(`${header}, stopped after ${seconds.toFixed(1)} s\n`);
			return done;
		}
		const ok = !status && !report.problems.length && !report.failures;
		print(
			`${header}, ${ok ? "passed" : "FAILED"} in ${seconds.toFixed(1)} s, peak ${mib(done.peak)}\n`,
		);
		print(readFileSync(`${base}.log`, "utf8"));
		if (!ok) {
			for (const problem of report.problems) print(`Not verified: ${problem}\n`);
			print(`Batch ${index + 1} failed (exit ${status}). Reproduce with:\n  ${reproduce(files)}\n`);
		}
		return done;
	}

	const kill = (signal: NodeJS.Signals) => {
		for (const child of running.keys()) signalTree(child, signal);
	};
	const done = (async () => {
		const results: Result[] = [];
		let next = 0;
		const lane = async () => {
			while (!cut() && next < batches.length)
				try {
					results.push(await run(next++));
				} catch (error) {
					failure ??= { error };
					kill("SIGTERM");
				}
		};
		try {
			await Promise.all(Array.from({ length: Math.min(workers, batches.length) }, lane));
		} finally {
			clearInterval(timer);
			await Promise.all([...running.keys()].map((child) => child.exited));
			rmSync(scratch, { recursive: true, force: true });
		}
		if (failure) throw failure.error;
		return { results: results.sort((a, b) => a.index - b.index), stopped };
	})();
	const stop = (signal: Stop, force = false) => {
		stopped = signal;
		kill(force ? "SIGKILL" : signal);
	};
	return { done, stop, scratch };
}

type Sink = (text: string) => void;
function write(text: string) {
	process.stdout.write(text);
}
function writeError(text: string) {
	process.stderr.write(text);
}

/** Rounded up, so a peak just over a limit never prints as the limit. */
const mib = (bytes: number) => `${Math.ceil(bytes / MiB)} MiB`;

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
			`${String(r.index + 1).padEnd(Math.max(width, 5))}  ${String(r.files.length).padEnd(5)}  ${`${r.seconds.toFixed(1)} s`.padEnd(8)}  ${mib(r.peak)}\n`,
		);
	const sum = (key: "tests" | "failures" | "errors" | "skipped") =>
		results.reduce((total, r) => total + (r[key] || 0), 0);
	const failed = results.filter((r) => r.status || r.problems.length || r.failures);
	const ran = results.reduce((total, r) => total + r.ran, 0);
	const pass = sum("tests") - sum("failures") - sum("errors") - sum("skipped");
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
				`Batch ${r.index + 1} peaked at ${mib(r.peak)}, over SILUET_TEST_MAX_MB=${limit}:\n  ${reproduce(r.files)}\n`,
			);
		}
	return status;
}

// Flags whose value may follow as a separate argument; any other bare argument is a path or filter.
// Checked against `bun test` 1.5.0: `--parallel`, `--bail`, `--isolate`, `--changed`, `--globals`
// and `-c`/`--config` take a value only after `=`, so a bare argument after them is a filter.
const valued = new Set([
	"-t",
	"--test-name-pattern",
	"--timeout",
	"--rerun-each",
	"--retry",
	"--seed",
	"--coverage-reporter",
	"--coverage-dir",
	"--reporter",
	"--reporter-outfile",
	"--reporter-junit-suites",
	"--max-concurrency",
	"--path-ignore-patterns",
	"--parallel-delay",
	"--files-from",
	"--shard",
	"--timings",
	"--environment",
	"-r",
	"--preload",
	"--require",
	"--import",
	"--env-file",
	"--cwd",
	"--conditions",
	"-d",
	"--define",
	"-l",
	"--loader",
	"--drop",
	"--feature",
	"--tsconfig-override",
	"--main-fields",
	"--extension-order",
	"--jsx-factory",
	"--jsx-fragment",
	"--jsx-import-source",
	"--jsx-runtime",
	"--console-depth",
	"--unhandled-rejections",
	"--title",
	"--user-agent",
	"--dns-result-order",
	"--max-http-header-size",
	"--fetch-preconnect",
	"--install",
	"--port",
	"--disable-warning",
	"--redirect-warnings",
]);
/** Whether `args` choose the files, so the default roots must not be added. */
export function hasPaths(args: string[]) {
	const end = args.indexOf("--");
	if (end >= 0 && end < args.length - 1) return true;
	const flags = end < 0 ? args : args.slice(0, end);
	return flags.some(
		(arg, i) =>
			arg === "--files-from" ||
			arg.startsWith("--files-from=") ||
			(!arg.startsWith("-") && !valued.has(flags[i - 1])),
	);
}

/** Focused runs skip Playwright specs, which filters could otherwise match. */
const browserSpecs = "tests/browser/**";

/** A repeat of the same signal this long after the first kills at once. */
const escalateMs = 1500;

export async function main(
	args: string[],
	cwd: string,
	env = process.env,
	{ print = write, warn = writeError }: { print?: Sink; warn?: Sink } = {},
) {
	const workers = count(env, "SILUET_TEST_WORKERS", defaultWorkers(), 64);
	let stop: (signal: Stop, force: boolean) => void = () => {};
	let stopped: Stop | undefined;
	let since = 0;
	// `bun run test` runs heavy.ts and this script in one process group, so one Ctrl-C arrives
	// twice: from the terminal and forwarded by heavy.ts. Only a later repeat kills at once.
	const listeners = signals.map((signal) => {
		const listener = () => {
			const now = performance.now();
			if (stopped === signal && now - since < escalateMs) return;
			const force = stopped === signal;
			if (stopped !== signal) since = now;
			stopped = signal;
			stop(signal, force);
		};
		process.on(signal, listener);
		return [signal, listener] as const;
	});
	const status = () => (stopped ? 128 + constants.signals[stopped] : undefined);
	try {
		if (args.length) {
			const command = [process.execPath, "test", `--parallel=${workers}`];
			command.push(`--path-ignore-patterns=${ignore}`, `--path-ignore-patterns=${browserSpecs}`);
			command.push(...(hasPaths(args) ? [] : roots), ...args);
			if (stopped) return status() as number;
			const child = Bun.spawn(command, { cwd, env, stdio: ["inherit", "inherit", "inherit"] });
			stop = (signal, force) => signalTree(child, force ? "SIGKILL" : signal);
			const exit = await child.exited;
			return status() ?? exit;
		}

		const size = count(env, "SILUET_TEST_BATCH", 16, 10_000);
		const limit = env.SILUET_TEST_MAX_MB ? count(env, "SILUET_TEST_MAX_MB", 1, 1e6) : undefined;
		const files = discover(cwd);
		if (!files.length) {
			warn(`No test files found under ${roots.join(", ")}.\n`);
			return 1;
		}
		const batches = chunk(files, size);
		print(
			`Running ${files.length} test files in ${batches.length} batches of up to ${size}, ${workers} at a time.\n`,
		);
		if (stopped) return status() as number;
		const run = runBatches({ cwd, batches, workers, print, env });
		stop = run.stop;
		const { results } = await run.done;
		return status() ?? summarize(results, files.length, limit, print);
	} finally {
		for (const [signal, listener] of listeners) process.off(signal, listener);
	}
}

if (import.meta.main) process.exit(await main(Bun.argv.slice(2), join(import.meta.dir, "..")));
