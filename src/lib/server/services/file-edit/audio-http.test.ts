import { expect, test } from "bun:test";
import type { RequestEvent } from "@sveltejs/kit";
import {
	parseStageDescriptor,
	parseWavStageDescriptor,
	stageGenerationHeader,
} from "../../../shared/media-staging/descriptor";
import { stageFile } from "../media-staging/http";

const draft = crypto.randomUUID();
const descriptor = {
	mime: "audio/wav",
	transform: "none",
	draft,
	handle: crypto.randomUUID(),
	digest: "a".repeat(64),
	size: 32_000,
	deadline: 1_800_000_000_000,
} as const;

test("a WAV descriptor enters only the WAV parser", () => {
	expect(parseStageDescriptor(descriptor)).toBeNull();
	expect(parseWavStageDescriptor(descriptor)).toEqual(descriptor);
	expect(parseWavStageDescriptor({ ...descriptor, mime: "image/png" })).toBeNull();
	expect(parseWavStageDescriptor({ ...descriptor, transform: "reencoded-rotation" })).toBeNull();
	expect(parseWavStageDescriptor({ ...descriptor, size: 32_000_001 })).toBeNull();
});

test.each([undefined, "0", "no", "32000001"])(
	"the audio route refuses declaration %s before starting preparation",
	async (length) => {
		const headers = new Headers({
			"content-type": "application/octet-stream",
			[stageGenerationHeader]: "1",
		});
		if (length !== undefined) headers.set("content-length", length);
		const response = await stageFile(
			{
				request: new Request(`https://studio.test/video/files/${draft}/audio`, {
					method: "POST",
					headers,
					body: new Uint8Array([0]),
				}),
				params: { draft },
				locals: { session: { username: "creator", digest: "fixture" } },
			} as unknown as RequestEvent,
			"audio",
		);
		expect(response.status).toBe(length === undefined ? 411 : 413);
	},
);
