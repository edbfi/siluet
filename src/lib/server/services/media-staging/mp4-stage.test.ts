import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { m1Clip, words } from "../../../../../tests/fixtures/video/m1-mp4";
import { m2Clip, trimmedLowRateClip } from "../../../../../tests/fixtures/video/m2-mp4";
import { h264Aac, replaceBox, retimeClip } from "../../../../../tests/fixtures/video/mp4-boxes";
import { DELETE, POST } from "../../../../routes/video/files/[draft]/video/+server";
import {
	flashMp4ProfileHeader,
	miniMp4ProfileHeader,
	parseMp4StageDescriptor,
	parseStageDescriptor,
	parseWavStageDescriptor,
	stageGenerationHeader,
} from "../../../shared/media-staging/descriptor";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { createStreamedMp4Preparation } from "../media-cleanup/mp4-preparation";
import { verifyVideoFile } from "../video-media/verify-video";
import { createScratchPool } from "./scratch";
import { createStages, type StageOptions } from "./stages";

test("only the MP4 parser accepts a video descriptor within the prepared file limit", () => {
	const stage = {
		draft: crypto.randomUUID(),
		generation: 1,
		handle: crypto.randomUUID(),
		digest: "a".repeat(64),
		size: 50_000_000,
		deadline: 1_800_000_000_000,
		mime: "video/mp4",
		transform: "none",
	} as const;
	expect(parseStageDescriptor(stage)).toBeNull();
	expect(parseWavStageDescriptor(stage)).toBeNull();
	expect(parseMp4StageDescriptor(stage)).toEqual(stage);
	const original = { ...stage, transform: "original" } as const;
	expect(parseMp4StageDescriptor(original)).toEqual(original);
	for (const change of [
		{ mime: "audio/wav" },
		{ mime: "image/png" },
		{ transform: "reencoded-rotation" },
		{ size: 50_000_001 },
		{ generation: 0 },
		{ mp4: {} },
	])
		expect(parseMp4StageDescriptor({ ...stage, ...change })).toBeNull();
});

function videoEvent(
	body: BodyInit,
	length: number | string | null,
	generation: number | null,
	draft: string = crypto.randomUUID(),
	signal?: AbortSignal,
) {
	const headers = new Headers({ "content-type": "application/octet-stream" });
	if (length !== null) headers.set("content-length", String(length));
	if (generation !== null) headers.set(stageGenerationHeader, String(generation));
	return {
		request: new Request(`https://studio.test/video/files/${draft}/video`, {
			method: "POST",
			headers,
			body,
			signal,
		}),
		params: { draft },
		locals: { session: { username: "creator", digest: "fixture" } },
	};
}

test("video requires a generation and declared length before reading any bytes", async () => {
	for (const [length, generation, status] of [
		[null, 1, 411],
		["bad", 1, 413],
		[0, 1, 413],
		[60_000_001, 1, 413],
		[1, 0, 400],
		[1, null, 400],
	] as const) {
		const event = videoEvent(new Uint8Array([0]), length, generation);
		const response = await POST(event as unknown as Parameters<typeof POST>[0]);
		expect(response.status).toBe(status);
		expect(event.request.bodyUsed).toBe(false);
	}
});

test("the Standard staging route discards its draft and releases the reservation", async () => {
	await using fixture = await setup(true);
	expect((await fixture.stage(m1Clip())).status).toBe(200);
	expect(fixture.scratch.used).toBeGreaterThan(0);
	const { owner: username, session: digest, draft } = fixture.scope;
	const response = await DELETE({
		params: { draft },
		locals: { session: { username, digest }, studio: { stages: fixture.stages } },
	} as unknown as Parameters<typeof DELETE>[0]);
	expect(response.status).toBe(204);
	expect(fixture.scratch.used).toBe(0);
	expect(await readdir(fixture.av.directory)).toEqual([]);
});

async function setup(
	enabled: boolean,
	{
		audio,
		mini,
		flash,
		...options
	}: StageOptions & { audio?: boolean; mini?: boolean; flash?: boolean } = {},
	beforePrepare?: (directory: string) => Promise<void>,
) {
	const root = await createOwnerDirectory();
	const installation = await openRuntimeInstallation(root);
	const scratch = createScratchPool(installation);
	await scratch.reclaim();
	const av = await scratch.streamed();
	const stages = createStages(await scratch.scope("image"), {
		streamed: av,
		buffers: 1,
		...options,
	});
	const prepareLocalMp4 = await createStreamedMp4Preparation(installation, scratch, {
		audio,
		mini,
		flash,
		readCleaning: async () => {
			await beforePrepare?.(av.sourceDirectory);
			return { enabled, revision: 3 };
		},
	});
	const scope = { owner: "creator", session: "fixture", draft: crypto.randomUUID() };
	return {
		scratch,
		av,
		stages,
		scope,
		prepareLocalMp4,
		async stage(
			body: Buffer | { stream: ReadableStream<Uint8Array>; length: number },
			signal?: AbortSignal,
			miniHeader?: string,
			flashHeader?: string,
		) {
			const event = videoEvent(
				Buffer.isBuffer(body) ? new Uint8Array(body) : body.stream,
				body.length,
				2,
				scope.draft,
				signal,
			);
			if (miniHeader !== undefined) event.request.headers.set(miniMp4ProfileHeader, miniHeader);
			if (flashHeader !== undefined) event.request.headers.set(flashMp4ProfileHeader, flashHeader);
			const timings: number[] = [];
			const response = await POST({
				...event,
				locals: {
					...event.locals,
					studio: { stages, prepareLocalMp4, access: { live: async () => scope.owner } },
				},
				platform: {
					server: {
						timeout(request: Request, seconds: number) {
							expect(request).toBe(event.request);
							timings.push(seconds);
						},
					},
				},
			} as unknown as Parameters<typeof POST>[0]);
			expect(timings).toEqual([35, 65]);
			expect(await readdir(av.sourceDirectory)).toEqual([]);
			return response;
		},
		async [Symbol.asyncDispose]() {
			await stages.close();
			await installation.close();
			await rm(root, { force: true, recursive: true });
		},
	};
}

test.each([true, false])(
	"M1 stages verified private bytes and facts, cleaning %s",
	async (clean) => {
		await using fixture = await setup(clean);
		const { scratch, av, stages, scope } = fixture;
		const source = m1Clip();
		const response = await fixture.stage(source);
		const reply = await response.json();
		expect(response.status).toBe(200);
		const stage = parseMp4StageDescriptor(reply.stage);
		if (!stage) throw new Error("Missing stage");
		const mp4 = { duration: 4, width: 854, height: 480, codec: "avc1" } as const;
		expect(reply).toEqual({ stage, mp4, enabled: clean, revision: 3 });
		const path = join(av.directory, stage.handle);
		expect((await stat(path)).mode & 0o777).toBe(0o600);
		const staged = await readFile(path);
		if (clean) expect(staged.includes("x264")).toBe(false);
		else expect(staged).toEqual(source);
		expect(stage).toMatchObject({
			transform: clean ? "none" : "original",
			size: staged.length,
			digest: createHash("sha256").update(staged).digest("hex"),
			generation: 2,
		});
		expect(scratch.used).toBe(staged.length);
		expect(await stages.openPreview(scope, stage.handle)).toBeNull();
		expect(await stages.review(scope, stage.handle, stage)).toMatchObject({ mp4, revision: 3 });
		expect((await fixture.stage(source)).status).toBe(422);
		const claim = await stages.claimAll(scope, [stage], "mp4", async (_live, _durable, modes) => {
			expect(modes[0].mp4).toEqual(mp4);
			return true;
		});
		if (!("held" in claim)) throw new Error("Missing claim");
		try {
			expect(claim.held.bufferBytes).toBe(0);
			expect(await claim.held.check?.()).toBeNull();
			const attempt = claim.held.stream?.(0);
			if (!attempt) throw new Error("Missing stream");
			const stream = await attempt();
			try {
				const buffer = new Uint8Array(65_536);
				expect(await stream.next(buffer)).toEqual(staged.subarray(0, buffer.length));
			} finally {
				await stream.close();
			}
			await writeFile(path, new Uint8Array(staged.length));
			await expect(attempt()).rejects.toThrow("changed");
		} finally {
			await claim.held.release();
		}
		expect(scratch.used).toBe(0);
	},
);

test.each([true, false])(
	"M1 rejects wrong kind, duration, frame size, audio and truncation with cleaning %s",
	async (clean) => {
		await using fixture = await setup(clean);
		for (const bytes of [
			Buffer.from("RIFFxxxxWAVEprivate"),
			retimeClip(m1Clip(), 39, 40),
			retimeClip(m1Clip(), 151, 40),
			replaceBox(retimeClip(h264Aac(), 2), "moov/trak#1", null),
			retimeClip(h264Aac(), 2),
			m1Clip().subarray(0, -1),
		]) {
			const response = await fixture.stage(bytes);
			expect(response.status).toBe(422);
			const reply = await response.json();
			expect(reply.code).toBe("declined");
			expect(reply.error).not.toContain("private");
			if (bytes.length === m1Clip().length - 1) expect(reply.error).toContain("incomplete");
			expect(fixture.scratch.used).toBe(0);
			expect(await readdir(fixture.av.directory)).toEqual([]);
		}
	},
);

test.each([true, false])("M2 stages optional AAC-LC, cleaning %s", async (clean) => {
	const source = m2Clip();
	expect(source.includes("Lavc")).toBeTrue();
	await using m1 = await setup(clean);
	const held = await m1.stage(source);
	expect(held.status).toBe(422);
	expect((await held.json()).error).toContain("without audio");
	expect(m1.scratch.used).toBe(0);

	await using m2 = await setup(clean, { audio: true });
	const invalid = Buffer.from(source);
	// Change the AAC fill extension type to an unsupported extension.
	invalid[invalid.lastIndexOf("Lavc") - 1] |= 0x40;
	const declined = await m2.stage(invalid);
	expect(declined.status).toBe(422);
	expect((await declined.json()).error).toContain("AAC-LC");
	expect(m2.scratch.used).toBe(0);
	const response = await m2.stage(source);
	expect(response.status).toBe(200);
	const { stage, mp4 } = await response.json();
	expect(mp4).toEqual({ duration: 4, width: 854, height: 480, codec: "avc1", audio: "aac-lc" });
	expect(parseMp4StageDescriptor(stage)).toEqual(stage);
	expect(await m2.stages.review(m2.scope, stage.handle, stage)).toMatchObject({ mp4 });
	const bytes = await readFile(join(m2.av.directory, stage.handle));
	if (clean) expect(bytes.includes("Lavc")).toBeFalse();
	else expect(bytes).toEqual(source);
	expect(stage.digest).toBe(createHash("sha256").update(bytes).digest("hex"));
	expect(m2.scratch.used).toBe(bytes.length);
});

test("Mini and Flash require their prerequisites and an exclusive opt-in before receipt", async () => {
	for (const [audio, mini, value, flash, flashHeader] of [
		[true, true, "1", true, "1"],
		[true, true, null, true, "01"],
		[false, false, null, false, "1"],
		[false, false, "1"],
		[true, false, "1"],
		[false, true, "1"],
		[true, true, ""],
		[true, true, "01"],
		[true, true, "1, 1"],
	] as const) {
		await using fixture = await setup(false, { audio, mini, flash });
		const body = Uint8Array.of(0);
		const { request } = videoEvent(body, body.length, 1);
		if (value !== null) request.headers.set("x-siluet-mini-mp4", value);
		if (flashHeader) request.headers.set(flashMp4ProfileHeader, flashHeader);
		await expect(
			fixture.prepareLocalMp4(
				request,
				async () => {},
				() => {},
			),
		).rejects.toThrow("profile unavailable");
		expect(request.bodyUsed).toBeFalse();
		expect(fixture.scratch.used).toBe(0);
	}
});

test.each([true, false])(
	"Mini binds exact counted seconds to the stage, cleaning %s",
	async (clean) => {
		await using fixture = await setup(clean, { audio: true, mini: true });
		const source = retimeClip(m1Clip(), 1, 2);
		const standard = await fixture.stage(source);
		expect(standard.status).toBe(422);
		expect((await standard.json()).error).toContain("4–15");
		const short = await fixture.stage(retimeClip(m1Clip(), 1999, 4000), undefined, "1");
		expect(short.status).toBe(422);
		expect((await short.json()).error).toContain("2–15");
		const response = await fixture.stage(source, undefined, "1");
		expect(response.status).toBe(200);
		const { stage, mp4 } = await response.json();
		const expected = {
			duration: 2,
			width: 854,
			height: 480,
			codec: "avc1",
			miniDuration: { numerator: "2", denominator: "1" },
		} as const;
		expect(mp4).toEqual(expected);
		expect(parseMp4StageDescriptor(stage)).toEqual(stage);
		const review = await fixture.stages.review(fixture.scope, stage.handle, stage);
		expect(review?.mp4).toEqual(expected);
		if (!review?.mp4?.miniDuration) throw new Error("Missing Mini duration");
		review.mp4.miniDuration.numerator = "99";
		const claim = await fixture.stages.claimAll(
			fixture.scope,
			[stage],
			"mini",
			async (_live, _durable, modes) => {
				expect(modes[0].mp4).toEqual(expected);
				return true;
			},
		);
		if (!("held" in claim)) throw new Error("Missing Mini claim");
		await claim.held.release();
	},
);

test("Mini keeps the full 8 kHz audio timeline through cleaning and stage readback", async () => {
	const source = trimmedLowRateClip();
	await using fixture = await setup(true, { audio: true, mini: true });
	const response = await fixture.stage(source, undefined, "1");
	expect(response.status).toBe(200);
	const { stage, mp4 } = await response.json();
	const expected = { duration: 2, miniDuration: { numerator: "15", denominator: "1" } };
	expect(mp4).toMatchObject({ ...expected, audio: "aac-lc" });
	const path = join(fixture.av.directory, stage.handle);
	expect(
		await verifyVideoFile(path, {
			kind: "mp4-input",
			layout: "cleaned",
			audio: true,
			mini: true,
		}),
	).toMatchObject(expected);
});

test("failed, cancelled and corrupted remuxes roll back the file and generation", async () => {
	const controller = new AbortController();
	let writes = 0;
	await using fixture = await setup(true, {
		async writeStreamed(file, write) {
			if (++writes === 1) {
				await file.writeFile("partial");
				throw Object.assign(new Error("private"), { code: "ENOSPC" });
			}
			if (writes === 2) controller.abort();
			const digest = await write(file);
			if (writes === 3) await file.write(Buffer.of(0xff), 0, 1, 0);
			return digest;
		},
	});
	for (const code of ["stage", "cancelled", "stage"]) {
		const response = await fixture.stage(
			m1Clip(),
			code === "cancelled" ? controller.signal : undefined,
		);
		expect(response.status).toBe(422);
		expect((await response.json()).code).toBe(code);
		expect(fixture.scratch.used).toBe(0);
		expect(await readdir(fixture.av.directory)).toEqual([]);
	}
	expect((await fixture.stage(m1Clip())).status).toBe(200);
});

test("a header changed while waiting for preparation is not a profile refusal", async () => {
	const bytes = m1Clip();
	await using fixture = await setup(true, {}, async (directory) => {
		const [name] = await readdir(directory);
		const changed = Buffer.from(bytes);
		changed[4] ^= 1;
		await writeFile(join(directory, name), changed);
	});
	const response = await fixture.stage(bytes);
	expect(response.status).toBe(422);
	expect(await response.json()).toMatchObject({ error: "Staged file changed." });
	expect(fixture.scratch.used).toBe(0);
	expect(await readdir(fixture.av.directory)).toEqual([]);
});

test("the receipt digest covers even the source bytes a remux removes", async () => {
	await using fixture = await setup(true);
	const bytes = Buffer.concat([m1Clip(), words(9), Buffer.from("free!")]);
	// Change the discarded byte after the write, before EOF establishes file identity.
	const stream = new ReadableStream<Uint8Array>(
		{
			start(controller) {
				controller.enqueue(bytes);
			},
			async pull(controller) {
				const directory = fixture.av.sourceDirectory;
				const [name] = await readdir(directory);
				const changed = Buffer.from(bytes);
				changed[changed.length - 1] ^= 1;
				await writeFile(join(directory, name), changed);
				controller.close();
			},
		},
		{ highWaterMark: 0 },
	);
	const response = await fixture.stage({ stream, length: bytes.length });
	expect(response.status).toBe(422);
	expect(await response.json()).toMatchObject({ error: "Staged file changed." });
	expect(fixture.scratch.used).toBe(0);
	expect(await readdir(fixture.av.directory)).toEqual([]);
});

function paddedClip(length: number) {
	const clip = m1Clip();
	const head = Buffer.concat([clip, words(length - clip.length), Buffer.from("free")]);
	const padding = new Uint8Array(1024 * 1024);
	let left = length - head.length;
	return {
		length,
		stream: new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(head);
			},
			pull(controller) {
				if (!left) return controller.close();
				const chunk = padding.subarray(0, left);
				controller.enqueue(chunk);
				left -= chunk.length;
			},
		}),
	};
}

test("MP4 limits apply independently to the attachment and the staged copy", async () => {
	await using clean = await setup(true);
	const remux = await clean.stage(paddedClip(60_000_000));
	expect(remux.status).toBe(200);
	expect((await remux.json()).stage.size).toBeLessThan(m1Clip().length);
	await using original = await setup(false);
	expect((await original.stage(paddedClip(50_000_001))).status).toBe(422);
	expect(original.scratch.used).toBe(0);
	const accepted = await original.stage(paddedClip(50_000_000));
	expect(accepted.status).toBe(200);
	const { stage } = await accepted.json();
	expect(stage.size).toBe(50_000_000);
	const claim = await original.stages.claimAll(original.scope, [stage], "limit", async () => true);
	if (!("held" in claim)) throw new Error("Missing claim");
	try {
		expect(claim.held.bufferBytes).toBe(0);
		expect(claim.held.tryBuffer()).toBe(true);
		expect(original.stages.buffered).toBe(0);
	} finally {
		await claim.held.release();
	}
	expect(original.scratch.used).toBe(0);
}, 20_000);

test.each([true, false])(
	"Flash stages a distinct video-only profile with cleaning %s",
	async (clean) => {
		await using fixture = await setup(clean, { audio: true, mini: true, flash: true });
		const stage = (source: Buffer, flash = "1", mini?: string) =>
			fixture.stage(source, undefined, mini, flash);
		expect((await stage(m2Clip())).status).toBe(422);

		expect((await stage(retimeClip(m1Clip(), 3999, 4000))).status).toBe(422);
		const response = await stage(m1Clip());
		expect(response.status).toBe(200);
		expect((await response.json()).mp4).toEqual({
			duration: 4,
			width: 854,
			height: 480,
			codec: "avc1",
			flash: true,
		});
	},
);
