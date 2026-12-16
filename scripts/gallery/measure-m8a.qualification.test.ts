import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extensionContract } from "../../src/lib/server/services/queue/contracts/seedance-extension";
import { verifyVideoFile } from "../../src/lib/server/services/video-media/verify-video";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { locate, payload, retimeClip, setField } from "../../tests/fixtures/video/mp4-boxes";
import { writeTextFrameClip } from "../../tests/fixtures/video/text-frame-mp4";

const mib = 1024 * 1024;
const authored = join(import.meta.dir, "../../tests/fixtures/video/text-frames");
const portrait = { width: 1080, height: 1920, seconds: 31, fps: 60 } as const;

test("M8a portrait retimes the closed 24-frame GOP and indexes every sync sample", async () => {
	const directory = await mkdtemp(join(tmpdir(), "m8a-portrait-"));
	try {
		const path = join(directory, "portrait.mp4");
		await writeTextFrameClip(path, portrait, { bytes: 5 * mib });
		const bytes = Buffer.from(await Bun.file(path).arrayBuffer());
		expect(locate(bytes, "moov")[0].size).toBe(4 * mib);
		const table = "moov/trak/mdia/minf/stbl";
		const sync = payload(bytes, `${table}/stss`);
		expect(sync.readUInt32BE(4)).toBe(78);
		for (let i = 0; i < 78; i++) expect(sync.readUInt32BE(8 + i * 4)).toBe(1 + i * 24);
		const landscape = await Bun.file(join(authored, "1920x1080-60.mp4")).arrayBuffer();
		const config = `${table}/stsd/avc1/avcC`;
		expect(payload(bytes, config).subarray(18)).toEqual(
			payload(Buffer.from(landscape), config).subarray(18),
		);
		await expect(verifyVideoFile(path, 30)).resolves.toMatchObject({
			width: 1080,
			height: 1920,
			duration: 31,
			tracks: [
				{ type: "video", samples: 1860 },
				{ type: "audio", samples: 1567 },
			],
		});
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("ordinary M8a Save refuses the first extra sample under either AAC configuration", async () => {
	const directory = await mkdtemp(join(tmpdir(), "m8a-bounds-"));
	try {
		const path = join(directory, "over.mp4");
		for (const bounds of [
			{ videoSamples: 1861 },
			{ frameLength: 960, audioSamples: 1568 },
			{ frameLength: 1024, audioSamples: 1472 },
		] as const) {
			await writeTextFrameClip(path, portrait, { bytes: 5 * mib, ...bounds });
			await expect(verifyVideoFile(path, 30)).rejects.toThrow("sample count");
			await rm(path);
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("M8a refuses one extra movie tick with and without audio independently of sample counts", async () => {
	const directory = await mkdtemp(join(tmpdir(), "m8a-time-"));
	try {
		const silent = join(directory, "silent.mp4");
		const clip = Buffer.from(await Bun.file(join(authored, "1080x1920-24.mp4")).arrayBuffer());
		const edge = retimeClip(clip, 31);
		expect(payload(edge, "moov/mvhd").readUInt32BE(12)).toBe(1000);
		await Bun.write(silent, edge);
		await expect(verifyVideoFile(silent, 30)).resolves.toMatchObject({
			duration: 31,
			tracks: [{ type: "video", samples: 24 }],
		});
		await Bun.write(silent, setField(edge, "moov/trak/edts/elst", 8, 31_001));
		const audio = join(directory, "audio.mp4");
		// Extend only the AAC edit and movie by 1 ms. The video remains exactly 31 s.
		await writeTextFrameClip(
			audio,
			{ ...portrait, seconds: 31.001 },
			{ bytes: 5 * mib, frameLength: 1024, videoSamples: 1860, audioSamples: 1471 },
		);
		for (const path of [silent, audio]) {
			await expect(verifyVideoFile(path, 30)).rejects.toThrow("presented duration");
			await expect(verifyVideoFile(path, 31)).resolves.toMatchObject({ duration: 31.001 });
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("M8a grants no text-frame edge or area exceptions", async () => {
	for (const size of ["1920x1088", "1088x1920", "2176x928"]) {
		await expect(verifyVideoFile(join(authored, `${size}-24.mp4`), 30)).rejects.toThrow(
			"picture size",
		);
	}
});

test("M8a reports both ordinary D6 orientations and both AAC maxima for each extension contract", async () => {
	const script = join(import.meta.dir, "measure-video-save.ts");
	const output = await Bun.$`${process.execPath} ${script} --m8a`
		.env({ ...process.env, GITHUB_STEP_SUMMARY: "" })
		.text();
	const lines = output.trim().split("\n");
	expect(lines).toHaveLength(8);
	const seen = new Set<string>();
	const pids = new Set<number>();
	for (const line of lines) {
		expect(line.startsWith("GALLERY-M8A ")).toBe(true);
		const row = JSON.parse(line.slice("GALLERY-M8A ".length));
		const { model, fixture, video, maxRSS, stagesMs, transfer } = row;
		expect(["seedance-2-5", "seedance-2-5-flash"]).toContain(model);
		expect(row.save).toEqual({ seconds: 30, basis: "provider" });
		const contract = extensionContract(model);
		expect(row.rowDigest).toBe(contract.rowDigest);
		expect(row.digest).toBe(
			new Bun.CryptoHasher("sha256").update(canonicalJson(contract)).digest("hex"),
		);
		pids.add(row.pid);
		expect([1920, 1080]).toContain(fixture.width);
		expect([960, 1024]).toContain(fixture.frameLength);
		seen.add([model, fixture.width, fixture.frameLength].join("/"));
		expect(fixture).toMatchObject({ bytes: 64 * mib, moovBytes: 4 * mib, fps: 60, seconds: 31 });
		expect(video).toEqual({
			width: fixture.width,
			height: fixture.width === 1920 ? 1080 : 1920,
			duration: 31,
			tracks: [
				{ type: "video", samples: 1860 },
				{ type: "audio", samples: fixture.frameLength === 960 ? 1567 : 1471 },
			],
		});
		expect(transfer).toEqual({ size: 64 * mib, digest: fixture.sha256 });
		expect(row.scratchBytes).toBe(64 * mib);
		expect(maxRSS.after).toBeGreaterThan(0);
		expect(stagesMs.download).toBeGreaterThan(0);
		expect(stagesMs.verify).toBeGreaterThan(0);
	}
	expect(seen.size).toBe(8);
	expect(pids.size).toBe(8);
}, 60_000);
