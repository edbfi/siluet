import sharp from "sharp";
import { startProviderFixtures } from "./provider-connections";

export const layerTextSentinel = "Siluet-Layers-Fixture-Text-417";
export const layerNameSentinel = "Siluet-Layers-Fixture-Name-263";
export const linkSentinel = "Siluet-Layers-Fixture-Link-552";
export const sourceLink = `https://fixture-source.example.com/source.png?signature=${linkSentinel}`;
export const taskId = "fixture-positioned-task";

export async function positionedImages() {
	const image = (background: string, width: number, height: number, channels: 3 | 4) =>
		sharp({ create: { width, height, channels, background } });
	return Promise.all([
		image("#123456", 240, 160, 3).png().toBuffer(),
		image("rgba(0,255,0,0.5)", 32, 16, 4).png().toBuffer(),
		image("rgba(255,0,0,0.75)", 16, 32, 4).png().toBuffer(),
	]);
}

export function positionedFixtures(
	bytes: Awaited<ReturnType<typeof positionedImages>>,
	count: 1 | 3,
	baseFormat: "png" | "jpeg" = "png",
) {
	const submissions: unknown[] = [];
	const uploads: File[] = [];
	const hosted = `https://fixture-hosted.example.com/input.png?signature=${linkSentinel}`;
	const positions = [0, 2, 1].slice(0, count);
	const basePath = "/result/positioned/";
	const format = (position: number) => (position === 0 ? baseFormat : "png");
	const mime = (position: number) => `image/${format(position)}`;
	const suffix = (position: number) => (format(position) === "jpeg" ? "jpg" : "png");
	const fixture = startProviderFixtures(async (request, path) => {
		if (path === "/poyo/upload" && request.method === "POST") {
			const file = (await request.formData()).get("file");
			if (!(file instanceof File)) return new Response(null, { status: 400 });
			uploads.push(file);
			return Response.json({
				code: 200,
				success: true,
				data: {
					file_id: "fixture-layer-upload",
					file_url: hosted,
					mime_type: file.type,
					file_size: file.size,
				},
			});
		}
		if (path === "/poyo/submit" && request.method === "POST") {
			submissions.push(await request.json());
			return Response.json({ code: 200, data: { task_id: taskId, status: "not_started" } });
		}
		if (path === `/poyo/status/${taskId}`)
			return Response.json({
				code: 200,
				data: {
					task_id: taskId,
					status: "finished",
					credits_amount: count * 7 + 1.6,
					model: "seedream-5.5-layerize",
					files: positions.map((position) => ({
						file_url: `https://93.184.216.34${basePath}${position}.${suffix(position)}?sig=${linkSentinel}`,
						file_type: "image",
						format: format(position),
						content_type: mime(position),
						file_size: bytes[position].length,
						layer: {
							z_index: position,
							...(position !== 0 && {
								bounding_box: {
									absolute: position === 1 ? [30, 20, 150, 100] : [100, 60, 220, 140],
								},
							}),
							...(position === 2 && {
								name: layerNameSentinel,
								text_recognition: {
									text: layerTextSentinel,
									lines: [
										{
											bounding_box: { absolute: [110, 75, 181, 91] },
											runs: [{ text: layerTextSentinel, style: { foreground_color: "#434351" } }],
										},
									],
								},
							}),
						},
					})),
				},
			});
		if (path.startsWith(basePath)) {
			const position = Number(path.slice(basePath.length, -4));
			return new Response(bytes[position], { headers: { "content-type": mime(position) } });
		}
		return null;
	});
	return { ...fixture, submissions, uploads, hosted };
}
