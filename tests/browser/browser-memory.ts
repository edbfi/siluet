import { readdir, readFile } from "node:fs/promises";

/**
 * On Linux, the peak resident memory of the browser this worker launched and of every
 * process in its tree (renderers, GPU and utility processes, whatever their names), read from
 * `/proc`, largest first. Recorded, never gated.
 */
export async function recordBrowserMemory() {
	if (process.platform !== "linux") return null;
	const proc = (path: string) => readFile(`/proc/${path}`, "utf8").catch(() => "");
	// Each thread lists the children it started, so read every thread's list.
	const children = async (parent: number) => {
		const threads = await readdir(`/proc/${parent}/task`).catch(() => []);
		const lists = await Promise.all(threads.map((task) => proc(`${parent}/task/${task}/children`)));
		return lists.join(" ").split(/\s+/).filter(Boolean).map(Number);
	};
	const peaks: number[] = [];
	// The browser's root is the first Chromium, WebKit or Firefox process below this worker; below it, every
	// descendant belongs to the browser.
	const walk = async (parent: number, inBrowser: boolean): Promise<void> => {
		for (const pid of await children(parent)) {
			const browser =
				inBrowser || /chrom|headless|firefox|MiniBrowser|WebKit/i.test(await proc(`${pid}/comm`));
			const kib = browser && (await proc(`${pid}/status`)).match(/^VmHWM:\s+(\d+) kB$/m)?.[1];
			if (kib) peaks.push(Math.ceil(Number(kib) / 1024));
			await walk(pid, browser);
		}
	};
	await walk(process.pid, false);
	return peaks.sort((a, b) => b - a);
}
