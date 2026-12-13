import { downloadVideo } from "../../src/lib/server/services/video-media/download";
import type { VideoProfile } from "../../src/lib/server/services/video-media/limits";
import { verifyVideoFile } from "../../src/lib/server/services/video-media/verify-video";

export async function measureTransfer(path: string, unit: number, profile: VideoProfile) {
	const downloaded = `${path}.download`;
	const fixture = Bun.file(path);
	const peak = () => process.resourceUsage().maxRSS * unit;
	const before = peak();
	const started = performance.now();
	const transfer = await downloadVideo(
		{ url: "https://images.example.org/g14c.mp4", fallback: null },
		downloaded,
		{
			resolve: async () => "93.184.216.34",
			request: async () =>
				new Response(fixture.stream(), { headers: { "content-length": String(fixture.size) } }),
		},
	);
	const transferred = performance.now();
	const downloadPeak = peak();
	if (transfer.size !== fixture.size) throw new Error("Incomplete qualification fixture transfer.");
	const video = await verifyVideoFile(downloaded, profile);
	const verified = performance.now();
	return {
		scratchBytes: Bun.file(downloaded).size,
		transfer,
		video,
		maxRSS: { unit, before, downloadPeak, after: peak() },
		stagesMs: {
			download: transferred - started,
			verify: verified - transferred,
			total: verified - started,
		},
	};
}
