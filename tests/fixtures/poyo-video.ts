export const task = "poyo_derived_video_1";
const resultUrl = "https://93.184.216.34/result/video?signature=derived-private";

/** Offline Poyo.ai fixtures: one acknowledged submit, a finished task, then the clip itself. */
export function poyoVideoProvider(bytes: Uint8Array<ArrayBuffer> | Bun.BunFile, sent: unknown[]) {
	return async (request: Request, path: string) => {
		if (path === "/poyo/submit") {
			sent.push(await request.json());
			return Response.json({ code: 200, data: { task_id: task, status: "not_started" } });
		}
		if (path === `/poyo/status/${task}`)
			return Response.json({
				code: 200,
				data: {
					task_id: task,
					status: "finished",
					files: [{ file_type: "video", file_url: resultUrl }],
				},
			});
		if (path === "/media/video") return new Response(bytes);
		return null;
	};
}
