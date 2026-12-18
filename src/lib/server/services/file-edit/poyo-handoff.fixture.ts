import { poyoVideoSubmitUrl } from "../../providers/poyo/video";
import { videoJobContract } from "../queue/contract";
import type { FileDispatch } from "./request";

const key = {
	provider: "poyo",
	model: "pixverse-v7",
	operation: "first-frame-to-video",
	route: "POST /api/generate/submit",
} as const;

// A staged frame at the send boundary, independent of live catalog admission.
export const openingFrame = {
	...key,
	contract: videoJobContract(key, "a".repeat(64), { frames: ["start"] }),
};
export const accepted = "b".repeat(64);
export const receipt = {
	kind: "ready",
	url: "https://storage.example.org/frame?sig=private",
	expiresAt: 100,
} as const;

export function frameDispatch(
	stage: FileDispatch["files"][number]["stage"],
	prompt: string,
): FileDispatch {
	return {
		input: { provider: "poyo" },
		video: true,
		slots: [{ kind: "file", stage }],
		files: [{ position: 1, stage }],
		build: (urls) => ({
			url: poyoVideoSubmitUrl,
			body: { model: key.model, input: { prompt, image_urls: urls } },
		}),
	};
}
