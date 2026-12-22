import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, Page } from "@playwright/test";
import sharp from "sharp";
import manifest from "../../package.json";
import { wideSource } from "../../scripts/ci/wide-source";
import { report } from "../../scripts/gallery/measure-video-save";
import { runner } from "../../scripts/gallery/text-frame-measurement";
import { children, isolatedBrowser } from "./browser-memory";
import { startStudio } from "./built-studio";
import { test } from "./studio-test";

export async function wideBuild(mode: "shared-video" | "shared-control") {
	const { SILUET_WIDE_CONTROL: ordinary, SILUET_WIDE_CANDIDATE: candidate } = process.env;
	if (!ordinary || !candidate || (await realpath(ordinary)) === (await realpath(candidate)))
		throw new Error("Expected distinct guarded wide builds.");
	return stampedBuild(mode === "shared-control" ? ordinary : candidate, mode);
}

// Historical controls also run on Apple Silicon, without a wide candidate.
export async function ordinaryBuild() {
	const root = process.env.SILUET_WIDE_CONTROL;
	if (!root) throw new Error("Expected a guarded HappyWan control build.");
	return stampedBuild(root, "shared-control");
}

/** The single and pair must be separate, preloaded builds from the same source. */
export async function pairBuild() {
	const { SILUET_WIDE_CANDIDATE: single, SILUET_PAIR_CANDIDATE: pair } = process.env;
	if (!single || !pair || (await realpath(single)) === (await realpath(pair)))
		throw new Error("Expected distinct guarded HappyWan builds.");
	await stampedBuild(single, "shared-video");
	return { single, pair: await stampedBuild(pair, "pair-candidate") };
}

export async function pollBuild() {
	const root = process.env.SILUET_PAIR_POLL_CANDIDATE;
	if (!root) throw new Error("Expected a guarded HappyWan polling build.");
	return stampedBuild(root, "pair-poll-candidate");
}

export async function proBuild() {
	const root = process.env.SILUET_SEEDANCE_PRO_CANDIDATE;
	if (!root) throw new Error("Expected a guarded Seedance Pro build.");
	return stampedBuild(root, "seedance-pro-candidate");
}

async function stampedBuild(
	root: string,
	mode:
		| "shared-video"
		| "shared-control"
		| "pair-candidate"
		| "pair-poll-candidate"
		| "seedance-pro-candidate",
) {
	const stamp = await readFile(join(root, "wide-source"), "utf8");
	const { commit, tree } = wideSource();
	if (stamp !== `${commit} ${tree} ${mode}`) throw new Error("Wrong wide fixture build.");
	return root;
}

export function decoderSupport(page: Page) {
	return page.evaluate(() => {
		const video = document.createElement("video");
		return {
			baseline: video.canPlayType('video/mp4; codecs="avc1.42E01E"'),
			wide: video.canPlayType('video/mp4; codecs="avc1.42C02A"'),
		};
	});
}

export async function wideRun(browser: Browser) {
	const invocation = process.env.SILUET_WIDE_INVOCATION;
	// Standalone playback and delivery also run on macOS, where /proc is unavailable.
	const standaloneMac = process.platform === "darwin" && invocation === undefined;
	const { browserPid, sample } = standaloneMac
		? {
				browserPid: null,
				sample: async <T>(work: () => Promise<T>) => ({ result: await work(), browserRSS: null }),
			}
		: await isolatedBrowser();
	const serverPids: number[] = [];
	return {
		sample,
		async startStudio(...args: Parameters<typeof startStudio>) {
			const studio = await startStudio(...args);
			if (standaloneMac) return studio;
			try {
				const pids = studio.launcherPid ? await children(studio.launcherPid) : [];
				if (
					pids.length !== 1 ||
					!(await readFile(`/proc/${pids[0]}/cmdline`, "utf8")).split("\0").includes("--serve")
				)
					throw new Error("Expected one --serve child of the studio launcher.");
				serverPids.push(pids[0]);
				return studio;
			} catch (error) {
				await studio.stop(false);
				throw error;
			}
		},
		async reportWide(prefix: string, values: Record<string, unknown>) {
			const { title, workerIndex } = test.info();
			const record = {
				...values,
				...(invocation === undefined
					? { runner: runner(), commit: process.env.GITHUB_SHA ?? null }
					: wideSource()),
				platform: process.platform,
				arch: process.arch,
				bun: process.versions.bun,
				playwright: manifest.devDependencies["@playwright/test"],
				turso: manifest.dependencies["@tursodatabase/database"],
				sharp: sharp.versions.sharp,
				vips: sharp.versions.vips,
				journey: title,
				browserName: browser.browserType().name(),
				browserVersion: browser.version(),
				browserPid,
				serverPids,
				worker: process.pid,
				workerIndex,
				invocation,
			};
			await report(`${prefix} ${JSON.stringify(record)}`);
		},
	};
}
