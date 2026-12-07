import sharp from "sharp";

// Model guide checked 2026-12-07 (Markdown a6728387ab8f2a4f2d4350c2014af0cd7522348d6ff356049c93a71164901b86).
// https://docs.poyo.ai/api-manual/image-series/kling-4-0-image
// https://docs.poyo.ai/api-manual/task-management/status
export const seriesTask = "kling-series-fixture";
export const seriesPrompt =
	"A paper boat leaves a rainy street and reaches a calm lake, in two panels.";
export const seriesSubmit = {
	model: "kling-4.0-image",
	input: { prompt: seriesPrompt, enable_sequential: true, n: 2, resolution: "2K", size: "1:1" },
};
// Deliberately reverse lexical path order. Signed query values are kept out of local storage.
export const seriesPaths = ["/result/kling-set/z.png", "/result/kling-set/a.png"] as const;
export const seriesUrls = seriesPaths.map(
	(path) => `https://93.184.216.34${path}?sig=private-series-fixture`,
) as [string, string];
export const seriesFiles = seriesUrls.map((file_url) => ({ file_type: "image", file_url }));
export const seriesAck = () => Response.json({ code: 200, data: { task_id: seriesTask } });
export const seriesRejected = () =>
	Response.json({ code: 400, error: { type: "validation_error" } }, { status: 400 });
export const seriesUncertain = () => new Response(null, { status: 502 });
export const seriesThrottled = () =>
	Response.json(
		{ code: 429, error: { type: "rate_limit_error" } },
		{ status: 429, headers: { "retry-after": "15" } },
	);
export const seriesStatus = (
	status = "finished",
	files: unknown = seriesFiles,
	task_id = seriesTask,
) => Response.json({ code: 200, data: { task_id, status, files, credits_amount: 26 } });
export const seriesUnavailable = () => Response.json({ code: 404 }, { status: 404 });
export const expiredDownload = () => new Response(null, { status: 410 });

export const seriesPanels = async () => {
	const panel = (background: string) =>
		sharp({ create: { width: 2048, height: 2048, channels: 3, background } })
			.png()
			.toBuffer();
	return [await panel("#c7c9da"), await panel("#45899a")] as const;
};
export const panelDelivery = (panel: Buffer, mime = "image/png") =>
	new Response(new Uint8Array(panel), {
		headers: { "content-type": mime, "content-length": String(panel.length) },
	});
