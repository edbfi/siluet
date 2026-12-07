import { copyFile, mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// FFmpeg and ffprobe were used only to author and inspect the checked-in fixtures. Reproduce
// with `color=c=0x203040:s=1664x1248:r=24:d=15,drawbox=x=24:y=24:w=80:h=80:color=0xe0b440:t=fill`
// and repeat with 1248x1664. Add `sine=frequency=440:sample_rate=48000:duration=15`.
// Use `-map 0:v -map 1:a -c:v libx264 -threads:v 1 -preset ultrafast -profile:v baseline
// -pix_fmt yuv420p -g 24 -keyint_min 24 -color_primaries bt709 -color_trc bt709
// -colorspace bt709 -color_range tv -c:a aac -threads:a 1 -b:a 64k -movflags +faststart -shortest`.
export const seedanceFixtures = {
	"4:3": { width: 1664, height: 1248, file: "seedance-2-4x3.mp4" },
	"3:4": { width: 1248, height: 1664, file: "seedance-2-3x4.mp4" },
} as const;
export type SeedanceFixtureRatio = keyof typeof seedanceFixtures;
export const seedanceTransferBytes = 64 * 1024 * 1024;

export function seedanceFixture(ratio: SeedanceFixtureRatio) {
	return Bun.file(join(import.meta.dir, seedanceFixtures[ratio].file));
}

export async function withSeedanceTransferFixture<T>(
	ratio: SeedanceFixtureRatio,
	run: (path: string) => Promise<T>,
) {
	const directory = await mkdtemp(join(tmpdir(), "siluet-seedance-frame-"));
	try {
		const path = join(directory, "seedance-2-64mib.mp4");
		await copyFile(join(import.meta.dir, seedanceFixtures[ratio].file), path);
		const file = await open(path, "r+");
		try {
			const { size } = await file.stat();
			// A top-level free box preserves the playable samples and their offsets.
			const header = Buffer.alloc(8);
			header.writeUInt32BE(seedanceTransferBytes - size);
			header.write("free", 4, "ascii");
			const { bytesWritten } = await file.write(header, 0, header.length, size);
			if (bytesWritten !== header.length) throw new Error("Incomplete MP4 free-box header.");
			await file.truncate(seedanceTransferBytes);
		} finally {
			await file.close();
		}
		return await run(path);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}
