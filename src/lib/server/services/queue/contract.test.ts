import { expect, test } from "bun:test";
import { contractReader, imageJobContract, videoJobContract } from "./contract";

const key = (operation: string) => ({
	provider: "poyo",
	model: "fixture-model",
	route: "POST /api/generate/submit",
	operation,
});

test("contractReader reads image and video contracts separately and holds any other version", () => {
	const image = imageJobContract(key("text-to-image"), "a".repeat(64), "png");
	const video = videoJobContract(key("text-to-video"), "b".repeat(64));
	expect(JSON.parse(video)).toMatchObject({
		v: 1,
		adapter: "poyo-video-v1",
		rowDigest: "b".repeat(64),
		statusRoute: "GET /api/generate/status/{task_id}",
	});
	expect(contractReader(image, "image")).toBe("current");
	expect(contractReader(video, "video")).toBe("current");
	// An adapter is read only by its own media.
	expect(contractReader(image, "video")).toBe("held");
	expect(contractReader(video, "image")).toBe("held");
	// NULL keeps the shipped paths, H3 Max's included.
	expect(contractReader(null, "image")).toBe("shipped");
	expect(contractReader(null, "video")).toBe("shipped");
	for (const unknown of [
		JSON.stringify({ v: 2, adapter: "poyo-video-v1" }),
		JSON.stringify({ v: 1, adapter: "poyo-video-v2" }),
		"not json",
	])
		expect(contractReader(unknown, "video")).toBe("held");
});
