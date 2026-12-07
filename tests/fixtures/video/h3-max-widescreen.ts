import { copyFile, mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Both synthetic clips use FFmpeg 9.1 with the color and sine sources. The small clip uses
// `color=c=0x203040:s=2200x942:r=2:d=5`, the 440 Hz, 48 kHz sine for five seconds,
// and `-c:v libx264 -profile:v high -pix_fmt yuv420p -g 10 -keyint_min 10`.
// The large scenario uses `color=c=0x203040:s=2200x942:r=24:d=15,drawbox=x=1060:y=430:w=80:h=80:color=0xe0b440:t=fill`,
// the same sine for 15 seconds, `-c:v libx264 -threads:v 2 -preset ultrafast
// -profile:v high -pix_fmt yuv420p -g 24 -keyint_min 24
// -color_primaries bt709 -color_trc bt709 -colorspace bt709`. The output is Constrained
// Baseline Level 4.0, limited-range 8-bit 4:2:0, with a BT.709 matrix and unspecified
// transfer and primaries in the SPS. Both use
// `-map 0:v -map 1:a -c:a aac -b:a 64k -movflags +faststart -shortest`.
export const widescreenTransferBytes = 64 * 1024 * 1024;

export async function withWidescreenTransferFixture<T>(
	run: (fixture: { path: string; encodedBytes: number }) => Promise<T>,
) {
	const directory = await mkdtemp(join(tmpdir(), "siluet-widescreen-"));
	try {
		const path = join(directory, "h3-max-widescreen-64mib.mp4");
		await copyFile(join(import.meta.dir, "h3-max-widescreen-24fps.mp4"), path);
		const file = await open(path, "r+");
		let encodedBytes: number;
		try {
			encodedBytes = (await file.stat()).size;
			// A top-level free box preserves every sample and offset. The sparse zero-filled tail
			// becomes actual bytes in transit and exercises the whole encoded download limit.
			const header = Buffer.alloc(8);
			header.writeUInt32BE(widescreenTransferBytes - encodedBytes);
			header.write("free", 4, "ascii");
			const { bytesWritten } = await file.write(header, 0, header.length, encodedBytes);
			if (bytesWritten !== header.length) throw new Error("Incomplete MP4 free-box header.");
			await file.truncate(widescreenTransferBytes);
		} finally {
			await file.close();
		}
		return await run({ path, encodedBytes });
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}
