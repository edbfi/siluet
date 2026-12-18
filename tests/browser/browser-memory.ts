import { readdir, readFile } from "node:fs/promises";

const proc = (path: string) => readFile(`/proc/${path}`, "utf8").catch(() => "");
// Each thread lists the children it started, so read every thread's list.
export async function children(parent: number) {
	const threads = await readdir(`/proc/${parent}/task`).catch(() => []);
	const lists = await Promise.all(threads.map((task) => proc(`${parent}/task/${task}/children`)));
	return lists.join(" ").split(/\s+/).filter(Boolean).map(Number);
}

async function browserRoots(parent: number): Promise<number[]> {
	const roots: number[] = [];
	for (const pid of await children(parent)) {
		if (/chrom|headless|firefox|MiniBrowser|WebKit/i.test(await proc(`${pid}/comm`)))
			roots.push(pid);
		else roots.push(...(await browserRoots(pid)));
	}
	return roots;
}

async function memory(roots: number[], field: "VmRSS" | "VmHWM") {
	const readings: number[] = [];
	const seen = new Set(roots);
	// Set iteration includes descendants added during the walk, even if they reparent.
	for (const pid of seen) {
		const kib = (await proc(`${pid}/status`)).match(
			new RegExp(`^${field}:\\s+(\\d+) kB$`, "m"),
		)?.[1];
		if (kib) readings.push(Number(kib) * 1024);
		for (const child of await children(pid)) seen.add(child);
	}
	return readings;
}

/** Diagnostic lifetime highs of surviving processes, in MiB. Never sum them. */
export async function recordBrowserMemory() {
	if (process.platform !== "linux") return null;
	const peaks = await memory(await browserRoots(process.pid), "VmHWM");
	return peaks.map((value) => Math.ceil(value / 2 ** 20)).sort((a, b) => b - a);
}

/** Identify the one browser before launching the server. Shared pages count once per process. */
export async function isolatedBrowser() {
	const roots = await browserRoots(process.pid);
	if (roots.length !== 1) throw new Error(`Expected one isolated browser, found ${roots.length}.`);
	const intervalMs = 100;
	let samples = 0;
	let peakBytes = 0;
	let stopped = false;
	async function sample() {
		while (!stopped) {
			const start = performance.now();
			const live = await memory(roots, "VmRSS");
			const bytes = live.reduce((sum, value) => sum + value, 0);
			if (!bytes || live.length < 2) throw new Error("Missing live browser tree RSS.");
			peakBytes = Math.max(peakBytes, bytes);
			samples++;
			await Bun.sleep(Math.max(0, intervalMs - (performance.now() - start)));
		}
	}
	async function measure<T>(work: () => Promise<T>) {
		const running = sample().catch((error: unknown) => error);
		try {
			const result = await work();
			stopped = true;
			const error = await running;
			if (error) throw error;
			if (samples < 2) throw new Error("Missing browser samples across the workload.");
			return {
				result,
				browserRSS: { intervalMs, samples, peakBytes, sharedPagesCountedPerProcess: true },
			};
		} finally {
			stopped = true;
			await running;
		}
	}
	return { browserPid: roots[0], sample: measure };
}

export async function browserSampler() {
	if (process.platform === "darwin") return null;
	return (await isolatedBrowser()).sample;
}
