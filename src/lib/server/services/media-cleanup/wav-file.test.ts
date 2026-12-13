import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pcmFormat, pcmSamples, wave } from "../../../../../tests/fixtures/audio/wav";
import { prepareWav } from "./wav";
import { inspectWavFile, writeWavFile } from "./wav-file";

test.each([true, false])("disk preparation matches W1 bytes with cleaning %s", async (clean) => {
	const directory = await mkdtemp(join(tmpdir(), "siluet-wav-file-"));
	try {
		const bytes = wave([
			["JUNK", Buffer.from("private")],
			["fmt ", pcmFormat({ channels: 1, bits: 24, rate: 48_000 })],
			["data", pcmSamples(48_000 * 10 + 1, 1, 24)],
			["LIST", Buffer.from("INFOprivate")],
		]);
		const path = join(directory, "input");
		await Bun.write(path, bytes);
		await using file = await open(path, "r");
		await using output = await open(join(directory, "copy"), "wx+", 0o600);
		const source = {
			path,
			file,
			size: bytes.length,
			digest: createHash("sha256").update(bytes).digest("hex"),
			signal: new AbortController().signal,
		};
		const check = () => {};
		const layout = await inspectWavFile(source, check);
		const digest = await writeWavFile(source, output, layout, clean, check);
		const previous = prepareWav(bytes, { clean });
		expect(digest).toBe(previous.digest);
		expect(await Bun.file(output.fd).bytes()).toEqual(new Uint8Array(previous.bytes));
	} finally {
		await rm(directory, { force: true, recursive: true });
	}
});

test.each(["PCM", "metadata", "inspected format"])(
	"cleaning refuses %s bytes that differ from receipt",
	async (changed) => {
		const directory = await mkdtemp(join(tmpdir(), "siluet-wav-file-"));
		try {
			const bytes = wave([
				["fmt ", pcmFormat({ channels: 2, bits: 24, rate: 48_000 })],
				["data", pcmSamples(48_000 * 10, 2, 24)],
				["JUNK", Buffer.from("private!")],
			]);
			const path = join(directory, "input");
			await Bun.write(path, bytes);
			await using file = await open(path, "r+");
			await using output = await open(join(directory, "copy"), "wx+", 0o600);
			const source = {
				file,
				size: bytes.length,
				digest: createHash("sha256").update(bytes).digest("hex"),
			};
			const check = () => {};
			if (changed === "inspected format") {
				// Another valid fmt with the same sample layout, then restore it before copying.
				await file.write(pcmFormat({ channels: 2, bits: 24, rate: 40_000 }), 0, 16, 20);
			}
			const layout = await inspectWavFile(source, check);
			if (changed === "inspected format") await file.write(bytes, 20, 16, 20);
			let mutated = false;
			const target = changed === "metadata" ? bytes.length - 1 : bytes.length - 17;
			await expect(
				writeWavFile(
					source,
					{
						read: output.read.bind(output),
						async write(part, offset, length, position) {
							if (position > 0 && !mutated && changed !== "inspected format") {
								mutated = true;
								await file.write(Uint8Array.of(bytes[target] ^ 1), 0, 1, target);
							}
							return output.write(part, offset, length, position);
						},
					},
					layout,
					true,
					check,
				),
			).rejects.toMatchObject({ code: "verification" });
		} finally {
			await rm(directory, { force: true, recursive: true });
		}
	},
);
