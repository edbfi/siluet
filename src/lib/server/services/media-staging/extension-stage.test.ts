import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import {
	fixtureLayout,
	fixtureSamples,
	m1Clip,
	mdia,
	trak,
} from "../../../../../tests/fixtures/video/m1-mp4";
import { budgetAnchorPath } from "../../../../../tests/fixtures/video/m1-mp4-bounds";
import { m2Clip, trimmedLowRateClip } from "../../../../../tests/fixtures/video/m2-mp4";
import { box, retimeClip, setField } from "../../../../../tests/fixtures/video/mp4-boxes";
import {
	flashMp4ProfileHeader,
	miniMp4ProfileHeader,
	stageGenerationHeader,
} from "../../../shared/media-staging/descriptor";
import {
	type ExtensionModel,
	extensionTotals,
} from "../../../shared/video-studio/seedance-extension";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { measuredClip } from "../file-edit/local-mp4";
import { createStreamedMp4Preparation } from "../media-cleanup/mp4-preparation";
import { reviewExtensionSource } from "./extension-stage";
import { stageFile } from "./http";
import { createScratchPool } from "./scratch";
import { stageChunkBytes } from "./stage-readers";
import { createStages, type StageOptions } from "./stages";

const editions = ["seedance-2-5", "seedance-2-5-flash"] as const;
const request = (clip: Buffer, header?: string) =>
	new Request("https://studio.test/", {
		method: "POST",
		headers: { "content-length": String(clip.length), ...(header && { [header]: "1" }) },
		body: new Uint8Array(clip),
	});

async function setup(model: ExtensionModel, enabled = true, stageOptions: StageOptions = {}) {
	const root = await createOwnerDirectory();
	const installation = await openRuntimeInstallation(root);
	const scratch = createScratchPool(installation);
	await scratch.reclaim();
	const av = await scratch.streamed();
	const stages = createStages(await scratch.scope("image"), { ...stageOptions, streamed: av });
	const scope = { owner: "creator", session: "session", draft: crypto.randomUUID() };
	const setting = { enabled, revision: 3 };
	const options = { readCleaning: async () => ({ ...setting }) };
	const prepare = await createStreamedMp4Preparation(installation, scratch, {
		...options,
		extension: model,
	});
	return {
		av,
		scratch,
		stages,
		scope,
		setting,
		prepare,
		installation,
		options,
		async stage(clip: Buffer, generation = 1) {
			return prepare(
				request(clip),
				async (media, stop) => {
					const stage = await stages.put(scope, media, { generation, ...stop });
					if (!media.mp4) throw new Error("Missing clip facts");
					return { stage, mp4: media.mp4 };
				},
				() => {},
			);
		},
		async [Symbol.asyncDispose]() {
			await stages.close();
			await installation.close();
			await rm(root, { force: true, recursive: true });
		},
	};
}

test.each(editions)("extension preparation binds %s and cannot satisfy an edit", async (model) => {
	let now = 10;
	await using f = await setup(model, true, { now: () => now });
	const { stage, mp4 } = await f.stage(m2Clip());
	expect(measuredClip(mp4, true)).toBeFalse();
	expect(mp4).toMatchObject({
		duration: 4,
		audio: "aac-lc",
		extension: {
			profile: "extension-mp4-avc1-optional-aac-lc-v1",
			model,
			counted: { numerator: "4", denominator: "1" },
			displayRatio: { numerator: "427", denominator: "240" },
		},
	});
	now++;
	expect(await f.stages.reviewAll(f.scope, [stage], f.setting.revision)).toEqual({ stale: [0] });
	now = stage.deadline;
	expect(f.stages.inspectExtension(f.scope, stage)).toBeNull();
});

const key = (model: ExtensionModel) => ({
	provider: "toapis",
	route: "POST /v1/videos/generations",
	model,
	operation: "video-extension",
});
function reviewer(f: Awaited<ReturnType<typeof setup>>, model: ExtensionModel) {
	return (stage: unknown, total: unknown, operation = key(model), scope = f.scope) =>
		reviewExtensionSource(f.stages, f.options.readCleaning, scope, operation, stage, total);
}

// Use the two synthetic IDRs and the 60 fps sample tables, then adjust all three clocks.
async function eightSeconds() {
	const source = await readFile(budgetAnchorPath);
	const pair = fixtureSamples(source);
	const samples = Array.from({ length: 480 }, (_, i) => pair[i % 2]);
	const { ftyp, moov } = fixtureLayout({
		source,
		sizes: samples.map((s) => s.length),
		chunkCounts: [480],
		fullTables: true,
	});
	let bytes = Buffer.concat([ftyp, moov, box("mdat", ...samples)]);
	bytes = setField(bytes, "moov/mvhd", 16, 8000);
	bytes = setField(bytes, `${trak}/tkhd`, 20, 8000);
	bytes = setField(bytes, `${trak}/edts/elst`, 8, 8000);
	return setField(bytes, `${mdia}/mdhd`, 16, 96000);
}

for (const model of editions) {
	test.each([true, false])(
		`${model} checks the prepared eight-second source before Review, cleaning %s`,
		async (enabled) => {
			await using f = await setup(model, enabled);
			const review = reviewer(f, model);
			const source = await eightSeconds();
			const { stage, mp4 } = await f.stage(source);
			const path = join(f.av.directory, stage.handle);
			const bytes = await readFile(path);
			expect((await stat(path)).mode & 0o777).toBe(0o600);
			expect(await readdir(f.av.sourceDirectory)).toEqual([]);
			expect(bytes.equals(source)).toBe(!enabled);
			expect(stage.digest).toBe(createHash("sha256").update(bytes).digest("hex"));
			expect(await f.stages.openPreview(f.scope, stage.handle)).toBeNull();
			const totals = extensionTotals(mp4.extension?.counted);
			expect(totals).toEqual({
				minimum: 9,
				selected: 9,
				choices: Array.from({ length: 22 }, (_, i) => i + 9),
			});
			for (const total of [undefined, null, -1, 7, 8, 8.5, "9", 31])
				expect(await review(stage, total)).toBeNull();
			for (const total of [9, 30]) {
				const bound = await review(stage, total);
				expect(bound).toMatchObject({
					scope: f.scope,
					key: key(model),
					role: "reference_video",
					total,
					cleaning: f.setting,
					stage: {
						handle: stage.handle,
						digest: stage.digest,
						generation: 1,
						transform: enabled ? "none" : "original",
					},
					mp4: {
						duration: 8,
						extension: {
							model,
							counted: { numerator: "8", denominator: "1" },
							displayRatio: { numerator: "427", denominator: "240" },
						},
					},
				});
			}
			await f.stages.discardDraft(f.scope);
			expect(await review(stage, 9)).toBeNull();
			expect(f.scratch.used).toBe(0);
			expect(await readdir(f.av.directory)).toEqual([]);
		},
	);

	test(`${model} checks every replacement against exact measured seconds`, async () => {
		await using f = await setup(model);
		const review = reviewer(f, model);
		const first = await f.stage(retimeClip(m1Clip(), 1, 2));
		expect(await review(first.stage, 4)).toMatchObject({ total: 4 });
		const next = await f.stage(retimeClip(m1Clip(), 3999, 4000), 2);
		expect(await review(first.stage, 4)).toBeNull();
		expect(extensionTotals(next.mp4.extension?.counted, 4)?.selected).toBe(4);
		expect(await review(next.stage, 4)).toMatchObject({ total: 4 });
		const equal = await f.stage(m2Clip(), 3);
		expect(extensionTotals(equal.mp4.extension?.counted, 4)?.selected).toBeNull();
		expect(await review(equal.stage, 4)).toBeNull();
		expect(await review(equal.stage, 5)).toMatchObject({ mp4: { audio: "aac-lc" } });
		const over = await f.stage(setField(m1Clip(), "moov/mvhd", 16, 4001), 4);
		expect(await review(over.stage, 4)).toBeNull();
		expect(await review(over.stage, 5)).toMatchObject({
			mp4: { extension: { counted: { numerator: "4001", denominator: "1000" } } },
		});
		const last = await f.stage(trimmedLowRateClip(), 5);
		expect(await review(last.stage, 15)).toBeNull();
		for (const total of [16, 30])
			expect(await review(last.stage, total)).toMatchObject({
				total,
				mp4: {
					duration: 2,
					extension: { counted: { numerator: "15", denominator: "1", longer: true } },
				},
			});
		await expect(f.stage(m1Clip(), 5)).rejects.toThrow("unavailable");
		expect(await readdir(f.av.directory)).toEqual([last.stage.handle]);
		expect(f.scratch.used).toBe(last.stage.size);
	});
}

test("only the original owner, session, draft, generation, edition and extension operation can use the stage", async () => {
	await using f = await setup(editions[0]);
	const review = reviewer(f, editions[0]);
	const { stage, mp4 } = await f.stage(m1Clip());
	for (const change of [{ owner: "other" }, { session: "other" }, { draft: crypto.randomUUID() }])
		expect(await review(stage, 5, undefined, { ...f.scope, ...change })).toBeNull();
	for (const change of [
		{ provider: "poyo" },
		{ model: editions[1] },
		{ operation: "video-edit" },
		{ route: "POST /v1/other" },
	])
		expect(await review(stage, 5, { ...key(editions[0]), ...change })).toBeNull();
	for (const value of [
		null,
		[stage],
		[stage, stage],
		"https://studio.test/movie.mp4",
		{ ...stage, mp4 },
		{ ...stage, generation: 2 },
		{ ...stage, digest: "f".repeat(64) },
	])
		expect(await review(value, 5)).toBeNull();
	if (!mp4.extension) throw new Error("Missing extension facts");
	mp4.extension.counted.numerator = "2";
	mp4.extension.displayRatio.numerator = "1";
	expect(await review(stage, 4)).toBeNull();
	const bound = await review(stage, 5);
	expect(bound?.mp4.extension?.displayRatio.numerator).toBe("427");
	f.setting.enabled = false;
	expect(await review(stage, 5)).toBeNull();
	f.setting.enabled = true;
	f.setting.revision += 2;
	expect(await review(stage, 5)).toBeNull();
	await f.stages.retireAll(f.setting.revision);
	expect(f.scratch.used).toBe(0);
});

test("edit and Mini headers cannot select or override extension and their stages cannot satisfy it", async () => {
	await using f = await setup(editions[1]);
	const normal = await createStreamedMp4Preparation(f.installation, f.scratch, f.options);
	let generation = 0;
	for (const [header, profile] of [
		[undefined, "standard"],
		[flashMp4ProfileHeader, "flash"],
		[miniMp4ProfileHeader, "mini"],
	] as const) {
		if (header) {
			const body = request(m1Clip(), header);
			await expect(
				f.prepare(
					body,
					async () => {},
					() => {},
				),
			).rejects.toThrow("profile unavailable");
			expect(body.bodyUsed).toBeFalse();
		}
		const stage = await normal(
			request(m1Clip(), header),
			async (media, stop) => {
				const result = await f.stages.put(f.scope, media, { generation: ++generation, ...stop });
				expect(media.mp4 && measuredClip(media.mp4, true, profile)).toBeTrue();
				return result;
			},
			() => {},
		);
		expect(await reviewer(f, editions[1])(stage, 5)).toBeNull();
	}
});

test("failed preparation releases both reservations and leaves the generation available", async () => {
	await using f = await setup(editions[1]);
	const moreAudio = setField(
		setField(trimmedLowRateClip(), "moov/trak#1/mdia/mdhd", 16, 120001),
		"moov/trak#1/mdia/minf/stbl/stts",
		20,
		193,
	);
	for (const bytes of [
		retimeClip(m1Clip(), 1999, 4000),
		moreAudio,
		setField(m1Clip(), "moov/mvhd", 36, 0),
	]) {
		await expect(f.stage(bytes)).rejects.toThrow("outside the supported MP4 profile");
		expect(await readdir(f.av.sourceDirectory)).toEqual([]);
		expect(await readdir(f.av.directory)).toEqual([]);
		expect(f.scratch.used).toBe(0);
	}
	const { stage } = await f.stage(m1Clip());
	await f.stages.revoke(f.scope.session);
	expect(await reviewer(f, editions[1])(stage, 5)).toBeNull();
	expect(f.scratch.used).toBe(0);
});

test("stageFile uses the injected extension profile only while the owner stays signed in", async () => {
	await using f = await setup(editions[1], false);
	const { owner: username, session: digest, draft } = f.scope;
	const receive = (live: () => Promise<string | null>) => {
		const body = request(m2Clip());
		body.headers.set("content-type", "application/octet-stream");
		body.headers.set(stageGenerationHeader, "1");
		return stageFile(
			{
				request: body,
				params: { draft },
				locals: {
					session: { username, digest },
					studio: { stages: f.stages, prepareLocalMp4: f.prepare, access: { live } },
				},
			} as unknown as Parameters<typeof stageFile>[0],
			"video",
		);
	};
	let live = true;
	const lost = await receive(async () => {
		const owner = live ? username : null;
		live = false;
		return owner;
	});
	expect(lost.status).toBe(422);
	expect(f.scratch.used).toBe(0);
	const accepted = await receive(async () => username);
	expect(accepted.status).toBe(200);
	const reply = await accepted.json();
	expect(reply).toMatchObject({
		...f.setting,
		mp4: { audio: "aac-lc", extension: { model: editions[1] } },
	});
	expect(await reviewer(f, editions[1])(reply.stage, 5)).toMatchObject({ mp4: reply.mp4 });
});

test("a replacement during Review invalidates the first handle even for identical bytes", async () => {
	await using f = await setup(editions[0]);
	const { stage } = await f.stage(m1Clip());
	const replace = async () => {
		const next = await f.stage(m1Clip(), 2);
		expect(next.stage.digest).toBe(stage.digest);
		expect(next.stage.handle).not.toBe(stage.handle);
		return f.setting;
	};
	expect(
		await reviewExtensionSource(f.stages, replace, f.scope, key(editions[0]), stage, 5),
	).toBeNull();
});

test.each(["rewrite", "replacement"])(
	"Review refuses a same-size %s during the cleaning check",
	async (change) => {
		await using f = await setup(editions[0], false);
		const { stage } = await f.stage(m1Clip());
		const path = join(f.av.directory, stage.handle);
		const readCleaning = async () => {
			if (change === "rewrite") {
				const bytes = await readFile(path);
				bytes[bytes.length - 1] ^= 1;
				await writeFile(path, bytes);
			} else {
				await copyFile(path, `${path}.copy`);
				await rename(`${path}.copy`, path);
			}
			expect((await stat(path)).size).toBe(stage.size);
			return f.setting;
		};
		expect(
			await reviewExtensionSource(f.stages, readCleaning, f.scope, key(editions[0]), stage, 5),
		).toBeNull();
		expect(f.stages.inspectExtension(f.scope, stage)).toBeNull();
		expect(f.scratch.used).toBe(0);
		expect(await readdir(f.av.directory)).toEqual([]);
	},
);

test("Review hashes the clip in bounded chunks only after checking cleaning", async () => {
	let reads = 0;
	let clock = 10;
	await using f = await setup(editions[1], true, {
		now: () => clock,
		pace: async () => {
			reads++;
		},
	});
	const { stage } = await f.stage(await eightSeconds());
	expect(stage.size).toBeGreaterThan(stageChunkBytes);
	reads = 0;
	const checks: number[] = [];
	const readCleaning = async () => {
		checks.push(reads);
		clock++;
		return f.setting;
	};
	const result = await reviewExtensionSource(
		f.stages,
		readCleaning,
		f.scope,
		key(editions[1]),
		stage,
		9,
	);
	expect(result?.stage.deadline).toBe(stage.deadline + 2);
	expect(checks).toEqual([0, Math.ceil(stage.size / stageChunkBytes)]);
	expect(f.stages.buffered).toBe(0);
});

test.each(["file", "directory"])(
	"Review rechecks a parent replaced by a %s before renewal",
	async (replacement) => {
		let swap: (() => Promise<void>) | undefined;
		await using f = await setup(editions[0], true, { retryDelays: [], pace: async () => swap?.() });
		const { stage } = await f.stage(m1Clip());
		swap = async () => {
			swap = undefined;
			// Moving the directory leaves the opened inode and its timestamps intact.
			const dir = f.av.directory;
			await rename(dir, `${dir}.old`);
			if (replacement === "file") return writeFile(dir, "changed");
			await mkdir(dir, { mode: 0o700 });
			await copyFile(join(`${dir}.old`, stage.handle), join(dir, stage.handle));
		};
		expect(await reviewer(f, editions[0])(stage, 5)).toBeNull();
		expect(f.stages.inspectExtension(f.scope, stage)).toBeNull();
		if (replacement === "directory") expect(f.scratch.used).toBe(0);
	},
);

test("Review cannot renew after a cleaning commit while Privacy is still deleting prompts", async () => {
	let clock = 10;
	let commit: (() => void) | undefined;
	await using f = await setup(editions[1], true, {
		now: () => clock,
		pace: async () => commit?.(),
	});
	const { stage } = await f.stage(m1Clip());
	commit = () => {
		commit = undefined;
		clock++;
		f.setting.enabled = false;
		f.setting.revision++;
	};
	expect(await reviewer(f, editions[1])(stage, 5)).toBeNull();
	clock = stage.deadline;
	expect(f.stages.inspectExtension(f.scope, stage)).toBeNull();
	await f.stages.retireAll(f.setting.revision);
	expect(f.scratch.used).toBe(0);
});
