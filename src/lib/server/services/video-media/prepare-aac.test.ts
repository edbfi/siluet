import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { m2Clip } from "../../../../../tests/fixtures/video/m2-mp4";
import { payload } from "../../../../../tests/fixtures/video/mp4-boxes";
import { prepareMp4 } from "./prepare-mp4";
import { verifyVideoFile } from "./verify-video";

test.each(["video", "audio"] as const)(
	"M2 remux preserves track and chunk order, %s track first",
	async (first) => {
		const audioFirst = first === "audio";
		const directory = await mkdtemp(join(tmpdir(), "m2-"));
		try {
			const source = join(directory, "source.mp4");
			const cleanedPath = join(directory, "clean.mp4");
			const bytes = m2Clip(audioFirst);
			await writeFile(source, bytes);
			const tracks = [
				{ type: "video", samples: 96 },
				{ type: "audio", samples: 95 },
			];
			if (audioFirst) tracks.reverse();
			const expected = { duration: 4, width: 854, height: 480, tracks };
			expect(await prepareMp4(source, { audio: true })).toMatchObject({
				...expected,
				bytes: bytes.length,
			});
			expect(await prepareMp4(source, { audio: true, cleanedPath })).toMatchObject(expected);
			expect(await verifyVideoFile(cleanedPath, 15)).toMatchObject(expected);
			const copy = await readFile(cleanedPath);
			expect(await readFile(source)).toEqual(bytes);
			const data = payload(copy, "mdat");
			expect(data.readUInt16BE()).toBe(0xdc00);
			expect(data.includes("Lavc")).toBe(false);
			expect(data.includes("x264")).toBe(false);
			const audio = audioFirst ? "moov/trak" : "moov/trak#1";
			const table = `${audio}/mdia/minf/stbl`;
			for (const type of ["stsz", "stts", "stsc", "stsd"])
				expect(payload(copy, `${table}/${type}`)).toEqual(payload(bytes, `${table}/${type}`));
			if (audioFirst) {
				const offsets = payload(copy, `${table}/stco`);
				const video = payload(copy, "moov/trak#1/mdia/minf/stbl/stco").readUInt32BE(8);
				expect(offsets.readUInt32BE(offsets.length - 8)).toBeLessThan(video);
				expect(offsets.readUInt32BE(offsets.length - 4)).toBeGreaterThan(video);
			}
		} finally {
			await rm(directory, { force: true, recursive: true });
		}
	},
);

test("M2 rejects a changed AAC fill byte on disk even when the file still parses", async () => {
	const directory = await mkdtemp(join(tmpdir(), "m2-changed-"));
	const source = join(directory, "source.mp4");
	const path = join(directory, "clean.mp4");
	try {
		await writeFile(source, m2Clip());
		const file = await open(path, "wx+");
		try {
			// The verifier stats the destination before reading it back. Restore a
			// single bit of EXT_FILL without changing the box or access unit lengths.
			const inspect = file.stat.bind(file);
			const tamper = async () => {
				const bytes = await readFile(path);
				const start = bytes.indexOf("mdat") + 4;
				expect(bytes.readUInt16BE(start)).toBe(0xdc00);
				await file.write(Buffer.of(1), 0, 1, start + 2);
				return inspect();
			};
			const output = new Proxy(file, {
				get(target, key) {
					if (key === "stat") return tamper;
					const value = Reflect.get(target, key);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			await expect(
				prepareMp4(source, {
					audio: true,
					stage: {
						source: await stat(source, { bigint: true }),
						check: () => {},
						cleaned: { file: output, digest: createHash("sha256") },
					},
				}),
			).rejects.toThrow("prepared audio sample differs from source");
			expect(await verifyVideoFile(path, 15)).toMatchObject({ duration: 4 });
		} finally {
			await file.close();
		}
	} finally {
		await rm(directory, { force: true, recursive: true });
	}
});
