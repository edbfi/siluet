import { expect, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { h3MaxShape } from "../../../../../tests/fixtures/video/real-clips";
import type { DeliveryFixture } from "../gallery/original-delivery.fixture";
import { tenSeconds, writeClip } from "../gallery/video-limits.fixture";
import { capture } from "../queue/contracts/original-delivery";
import { day, due, openDelivery, stampedSuite } from "./seedance-pro.fixture";
import {
	type Command,
	type CrashPoint,
	crashPoints,
	digest,
	marker,
	type Report,
	type Snapshot,
} from "./seedance-pro-crash.fixture";
import { completedTrial, otherStamp } from "./seedance-pro-save.fixture";

const hour = 3_600_000;
const good = h3MaxShape();
const damaged = good.subarray(0, -5000);
const cutoff = JSON.stringify({ retryUntil: due + day });

async function build(command: Command, temporary = command.directory) {
	const child = Bun.spawn(
		[
			process.execPath,
			join(import.meta.dir, "seedance-pro-crash.fixture.ts"),
			JSON.stringify(command),
		],
		{
			stdout: "pipe",
			stderr: "pipe",
			// A killed process leaves its temporary database behind. Keep it in the fixture.
			env: { ...process.env, TMPDIR: temporary },
			timeout: 30_000,
		},
	);
	const [out, error] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	await child.exited;
	const lines: { type: string; value: unknown }[] = out
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
	const said = (type: string) => lines.filter((line) => line.type === type).map((l) => l.value);
	return { signal: child.signalCode, code: child.exitCode, error, said };
}
async function finish(command: Command) {
	const { code, error, said } = await build(command);
	expect(code, error).toBe(0);
	return said("report")[0] as Report;
}

/** A completed trial in a closed directory, ready for another process. */
async function closedTrial(f: DeliveryFixture) {
	const { link, stamp } = await completedTrial(f);
	const refused = await writeClip(f, tenSeconds(2206, 946), { bytes: 1024 * 1024 });
	const paths = {
		good: join(f.db.directory, "good.mp4"),
		damaged: join(f.db.directory, "damaged.mp4"),
	};
	await Bun.write(paths.good, good);
	await Bun.write(paths.damaged, damaged);
	await Bun.write(join(f.db.directory, marker), "");
	await f.db.close();
	const command = { directory: f.db.directory, stamp, now: due + 10_000, media: [paths.good] };
	return { command, link, paths: { ...paths, refused } };
}

const builds = ["this build", "another build", "an unstamped build"] as const;
type Build = (typeof builds)[number];
const stampOf = (name: Build, stamp: string) =>
	name === "this build" ? stamp : name === "another build" ? otherStamp(stamp) : null;

/** Kill the owning build at `point`, then start `name` on what it left behind. */
async function restartAfter(f: DeliveryFixture, point: CrashPoint, name: Build) {
	const { command, link, paths } = await closedTrial(f);
	const replacing = /^(replace|promotion)/.test(point);
	const media = replacing
		? [paths.damaged, paths.good]
		: [/^refusal/.test(point) ? paths.refused : paths.good];
	const remove = /^remov/.test(point);
	// Without its link, the Save first has to read the task again.
	const reading = point === "status read reserved";
	const crashed = await build({
		...command,
		media,
		link: reading ? undefined : link,
		crash: point,
		remove,
	});
	if (reading) expect(crashed.said("request")).toEqual([]);
	expect(crashed.said("crash"), crashed.error).toEqual([point]);
	expect(crashed.signal).toBe("SIGKILL");
	const names = await readdir(command.directory);
	const left = names.flatMap((file) => /^(capture|original|gallery)(?=-)/.exec(file)?.[0] ?? []);
	if (point === "part of the body written") {
		const [part = ""] = names.filter((file) => file.startsWith("capture-"));
		const { size } = Bun.file(join(command.directory, part));
		expect(size).toBeGreaterThan(0);
		expect(size).toBeLessThan(good.length);
	}
	const now = command.now + 4 * hour;
	const report = await finish({ ...command, stamp: stampOf(name, command.stamp), now });
	return {
		left: left.sort(),
		now,
		/** Restart once more in the owning build, after `name` has tidied up. */
		back: () => finish({ ...command, now: now + 4 * hour }),
		refused: digest(await Bun.file(paths.refused).bytes()),
		...report,
	};
}

const files = (kinds: string[], bytes: string) => kinds.map((kind) => ({ kind, bytes }));
const whole = digest(good);
const partial = digest(damaged);
const row = (classification: string, candidate: number, bytes: Uint8Array | null) => ({
	classification,
	candidate,
	available: 1,
	size: bytes ? bytes.length : expect.any(Number),
});
const idle = { save_due: null, save_hold: null, save_tries: 0, claimed: false };
const saved = {
	job: { ...idle, save_outcome: null },
	charges: [],
	originals: [row("verified", 0, good)],
	removals: 0,
	gallery: ["saved"],
	files: files(["gallery", "original"], whole),
};
const nothing = { originals: [], removals: 0, gallery: [], files: [] };
const reserved = [{ attempt: 1, bytes: capture.bytes }];
const place = [{ attempt: 0, bytes: 0 }];
const removedRow = {
	...nothing,
	job: { ...idle, save_hold: "removed" as const, save_outcome: null },
	charges: [],
};
const refusedFile = (bytes: string) => ({
	...nothing,
	job: saved.job,
	charges: [],
	originals: [row("unsupported", 0, null)],
	files: files(["original"], bytes),
});
/** How the owning build ends every case, at once or after another build started first. */
function ending(point: CrashPoint, refused: string) {
	if (/^remov/.test(point) && point !== "removal uncommitted") return removedRow;
	return /^refusal/.test(point) ? refusedFile(refused) : saved;
}

stampedSuite("Seedance Pro crash recovery", () => {
	const covered = new Set<CrashPoint>();
	function crash(
		points: readonly (readonly [CrashPoint, string[]])[],
		title: string,
		check: (run: Awaited<ReturnType<typeof restartAfter>>, name: Build, point: CrashPoint) => void,
	) {
		for (const [point, left] of points) {
			covered.add(point);
			test.each(builds)(`${title}: ${point}, then %s`, async (name) => {
				await using f = await openDelivery();
				const run = await restartAfter(f, point, name);
				expect(run.left).toEqual(left);
				check(run, name, point);
				const own = name === "this build";
				const { finished, requests } = own ? run : await run.back();
				expect(finished).toEqual(ending(point, run.refused));
				// Another build never downloads, so the owner still has to when no file was committed.
				if (!own)
					expect(requests).toEqual(run.recovered.job.save_due ? ["status", "download"] : []);
				await f.reopenInstallation();
			});
		}
	}

	crash(
		[["reservation uncommitted", []]],
		"a claim that never committed costs nothing",
		({ recovered, finished, requests }, name) => {
			const waiting = {
				...nothing,
				job: { ...idle, save_due: due, save_outcome: cutoff },
				charges: place,
			};
			expect(recovered).toEqual(waiting);
			const own = name === "this build";
			expect(finished).toEqual(own ? saved : waiting);
			expect(requests).toEqual(own ? ["status", "download"] : []);
		},
	);

	crash(
		[
			["reservation committed", []],
			["status read reserved", []],
			["part of the body written", ["capture"]],
			["whole body written", ["capture"]],
			["original linked", ["capture", "original"]],
			["capture uncommitted", ["original"]],
		],
		"an interrupted transfer is repeated only by its own build",
		({ recovered, settled, finished, requests, now }, name) => {
			// Another build returns the claim as it was. The other two count the crash.
			const foreign = name === "another build";
			const job = {
				save_due: foreign ? due : expect.any(Number),
				save_hold: null,
				save_tries: foreign ? 0 : 1,
				save_outcome: cutoff,
				claimed: false,
			};
			expect(recovered).toEqual({ ...nothing, job, charges: reserved });
			if (!foreign) expect(recovered.job.save_due).toBeGreaterThan(now);
			// The bytes are gone, so only the place in the line remains.
			expect(settled).toEqual({ ...recovered, charges: place });
			const own = name === "this build";
			expect(finished).toEqual(own ? saved : settled);
			expect(requests).toEqual(own ? ["status", "download"] : []);
		},
	);

	crash(
		[
			["capture committed", ["original"]],
			["preview linked", ["gallery", "original"]],
			["publication uncommitted", ["gallery", "original"]],
			["refusal uncommitted", ["original"]],
		],
		"a committed file is checked without a request and without a try",
		({ recovered, finished, requests, refused }, name, point) => {
			const refusal = point === "refusal uncommitted";
			const bytes = refusal ? refused : whole;
			const waiting = {
				...nothing,
				job: { ...idle, save_outcome: cutoff },
				originals: [row("pending", 0, refusal ? null : good)],
				files: files(["original"], bytes),
			};
			expect(recovered).toMatchObject(waiting);
			expect(requests).toEqual([]);
			if (name !== "this build") expect(finished).toEqual({ ...waiting, charges: [] });
			else if (!refusal) expect(finished).toEqual(saved);
			else expect(finished).toEqual(refusedFile(refused));
		},
	);

	crash(
		[["replacement uncommitted", ["original", "original"]]],
		"an interrupted replacement keeps the damaged file",
		({ recovered, finished, requests }, name) => {
			const foreign = name === "another build";
			expect(recovered).toEqual({
				...nothing,
				job: {
					...idle,
					save_due: expect.any(Number),
					save_tries: foreign ? 1 : 2,
					save_outcome: cutoff,
				},
				charges: reserved,
				originals: [row("damaged", 0, damaged)],
				files: files(["original"], partial),
			});
			const own = name === "this build";
			expect(finished).toEqual(own ? saved : { ...recovered, charges: place });
			expect(requests).toEqual(own ? ["status", "download"] : []);
		},
	);

	crash(
		[
			["replacement committed", ["original", "original"]],
			["promotion uncommitted", ["gallery", "original", "original"]],
		],
		"a committed replacement is promoted only by its own build",
		({ recovered, finished, requests }, name) => {
			const own = name === "this build";
			const both = {
				...nothing,
				job: { ...idle, save_tries: 1, save_outcome: cutoff },
				originals: [row("damaged", 0, damaged), row("pending", 1, good)],
				files: expect.arrayContaining([
					...files(["original"], partial),
					...files(["original"], whole),
				]),
			};
			// Other builds can never write it again, so they release its reservation at once.
			expect(recovered).toEqual({ ...both, charges: own ? reserved : place });
			expect(recovered.files).toHaveLength(2);
			expect(finished).toEqual(own ? saved : { ...both, charges: [] });
			expect(finished.files).toHaveLength(2);
			expect(requests).toEqual([]);
		},
	);

	crash(
		[
			["publication committed", ["gallery", "original"]],
			["promotion committed", ["gallery", "original", "original"]],
			["replaced file deleted", ["gallery", "original"]],
			["removal uncommitted", ["gallery", "original"]],
		],
		"a published file survives any restart",
		({ recovered, finished, requests }) => {
			expect(recovered).toMatchObject({ ...saved, charges: expect.anything() });
			expect(finished).toEqual(saved);
			expect(requests).toEqual([]);
		},
	);

	crash(
		[["refusal committed", ["original"]]],
		"a refused file is kept by any restart",
		({ finished, requests, refused }) => {
			expect(finished).toEqual(refusedFile(refused));
			expect(requests).toEqual([]);
		},
	);

	crash(
		[
			["removal committed", ["gallery", "original"]],
			["removed original deleted", ["gallery"]],
			["removed preview deleted", []],
			["removal finish uncommitted", []],
		],
		"startup finishes a removal in any build",
		({ recovered, finished, requests }) => {
			expect(recovered).toEqual(removedRow);
			expect(finished).toEqual(removedRow);
			expect(requests).toEqual([]);
		},
	);

	test("every named crash point is covered", () => {
		expect([...covered].sort()).toEqual([...crashPoints].sort());
	});

	test("three crashes in a row end in Retry, not in a loop", async () => {
		await using f = await openDelivery();
		const { command, link } = await closedTrial(f);
		for (const attempt of [0, 1, 2]) {
			const now = command.now + attempt * hour;
			const crash = "whole body written";
			const { signal, said, error } = await build({ ...command, now, link, crash });
			expect(said("crash"), error).toEqual([crash]);
			expect(signal).toBe("SIGKILL");
		}
		const now = command.now + 4 * hour;
		const held = await finish({ ...command, now });
		const failed = { ...idle, save_hold: "failed", save_tries: 3 };
		expect(held.finished).toMatchObject({ ...nothing, job: failed });
		expect(held.requests).toEqual([]);
		const retried = await finish({ ...command, now, retry: "download" });
		expect(retried).toMatchObject({ retried: true, requests: ["status", "download"] });
		expect(retried.finished).toEqual(saved);
		await f.reopenInstallation();
	});

	test("a crash just before the cutoff never extends it", async () => {
		await using f = await openDelivery();
		const { command } = await closedTrial(f);
		const crash = "status read reserved";
		const crashed = await build({ ...command, now: due + day - 1000, crash });
		expect(crashed.said("crash"), crashed.error).toEqual([crash]);
		expect(crashed.said("request")).toEqual([]);
		const ended = await finish({ ...command, now: due + day - 500 });
		expect(ended.recovered.job).toMatchObject({ save_tries: 1, save_outcome: cutoff });
		expect(ended.requests).toEqual([]);
		const failed = { ...idle, save_hold: "failed", save_tries: 1 };
		expect(ended.finished).toMatchObject({ ...nothing, job: failed });
		// The result itself lasts longer, so an explicit Retry still works.
		const retried = await finish({ ...command, now: due + day + 4 * hour, retry: "download" });
		expect(retried).toMatchObject({ retried: true, requests: ["status", "download"] });
		expect(retried.finished).toEqual(saved);
		await f.reopenInstallation();
	});

	test("the crash fixture refuses any other directory", async () => {
		await using f = await openDelivery();
		const { command } = await closedTrial(f);
		const refuses = async (temporary?: string) => {
			const { code, error } = await build(command, temporary);
			expect(code).toBe(1);
			expect(error).toContain("Not a crash fixture directory.");
		};
		await refuses(tmpdir());
		await rm(join(command.directory, marker));
		await refuses();
	});

	/** Save once, damage the files while nothing runs, then restart. */
	async function lose(f: DeliveryFixture, names: RegExp) {
		const { command, link } = await closedTrial(f);
		expect((await finish({ ...command, link })).finished).toEqual(saved);
		for (const name of await readdir(command.directory))
			if (names.test(name)) await rm(join(command.directory, name));
		return { ...command, now: command.now + 4 * hour };
	}
	test.each(["preview", "download"] as const)(
		"a lost Gallery file is restored locally after a restart by %s Retry",
		async (retry) => {
			await using f = await openDelivery();
			const command = await lose(f, /^gallery-/);
			for (const name of ["another build", "an unstamped build"] as const) {
				const stamp = stampOf(name, command.stamp);
				const other = await finish({ ...command, stamp, retry });
				expect(other, name).toMatchObject({ retried: false, requests: [] });
				// It may only record the loss.
				expect(other.finished, name).toEqual({
					...saved,
					gallery: ["unavailable"],
					files: files(["original"], whole),
				});
			}
			const restored = await finish({ ...command, retry });
			expect(restored).toMatchObject({ retried: true, requests: [] });
			expect(restored.settled.gallery).toEqual(["unavailable"]);
			expect(restored.finished).toEqual(saved);
			await f.reopenInstallation();
		},
	);

	test("Retry downloads again after both files are lost", async () => {
		await using f = await openDelivery();
		const command = await lose(f, /^(gallery|original)-/);
		for (const name of ["another build", "an unstamped build"] as const) {
			const stamp = stampOf(name, command.stamp);
			const other = await finish({ ...command, stamp, retry: "download" });
			expect(other, name).toMatchObject({ retried: false, requests: [] });
			expect(other.finished, name).toEqual({
				...saved,
				originals: [{ ...row("verified", 0, good), available: 0 }],
				gallery: ["unavailable"],
				files: [],
			});
		}
		const restored = await finish({ ...command, retry: "download" });
		expect(restored).toMatchObject({ retried: true, requests: ["status", "download"] });
		expect(restored.finished).toEqual(saved);
		await f.reopenInstallation();
	});

	const disk = { ...idle, save_hold: "failed" as const };
	const fault = (operation: "rm" | "link", name: string, code: string) => ({
		operation,
		name,
		code,
	});
	type Fault = {
		name: string;
		fail: ReturnType<typeof fault>[];
		media?: "damaged";
		remove?: boolean;
		before: Partial<Snapshot>;
		after: object;
		retry?: "download" | "preview";
		requests: string[];
		finished: Snapshot;
	};
	const faults: Fault[] = [
		{
			name: "a full disk before capture, with a partial file that cannot be deleted",
			fail: [fault("link", "original-", "ENOSPC"), fault("rm", "capture-", "EACCES")],
			before: {
				job: { ...disk, save_outcome: '{"reason":"disk"}' },
				charges: reserved,
				files: files(["capture"], whole),
			},
			after: { ...nothing, job: disk },
			retry: "download",
			requests: ["status", "download"],
			finished: saved,
		},
		{
			name: "a full disk before preview",
			fail: [fault("link", "gallery-", "ENOSPC")],
			before: { originals: [row("verified", 0, good)], files: files(["original"], whole) },
			after: { job: disk, originals: [row("verified", 0, good)], gallery: [] },
			retry: "preview",
			requests: [],
			finished: saved,
		},
		{
			name: "a replaced file that cannot be deleted",
			fail: [fault("rm", "original-", "EACCES")],
			media: "damaged",
			before: { removals: 1, gallery: ["saved"], originals: [row("verified", 0, good)] },
			after: { removals: 0, files: saved.files },
			requests: [],
			finished: saved,
		},
		{
			name: "a removal that cannot delete its file",
			fail: [fault("rm", "original-", "EACCES")],
			remove: true,
			before: { removals: 1, gallery: ["deleting"], files: saved.files },
			after: removedRow,
			requests: [],
			finished: removedRow,
		},
	];
	for (const { name, fail, media, remove, before, after, retry, requests, finished } of faults)
		test.each(builds)(`${name} continues after a restart in %s`, async (next) => {
			await using f = await openDelivery();
			const { command, link, paths } = await closedTrial(f);
			const served = media ? [paths[media], paths.good] : [paths.good];
			const first = await finish({ ...command, media: served, link, fail, remove });
			expect(first.finished).toMatchObject(before);
			const again = { ...command, now: command.now + 4 * hour, retry };
			const restarted = await finish({ ...again, stamp: stampOf(next, command.stamp) });
			expect(restarted.recovered).toMatchObject(after);
			// Any build may clean up. Only this one may save or publish.
			if (next === "this build" || !retry) {
				expect(restarted).toMatchObject({ requests, ...(retry && { retried: true }) });
				expect(restarted.finished).toEqual(finished);
			} else {
				expect(restarted).toMatchObject({ requests: [], retried: false });
				expect(restarted.finished).toMatchObject(after);
			}
			await f.reopenInstallation();
		});
});
