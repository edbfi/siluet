import { expect, test } from "bun:test";
import { createPoyoImage } from "./image";

const urls = ["https://cdn.example.net/z.png", "https://cdn.example.net/a.png"];
const files = urls.map((file_url) => ({ file_type: "image", file_url }));
const finished = (entries: unknown, task_id = "series-task") =>
	Response.json({
		code: 200,
		data: { task_id, status: "finished", credits_amount: 26, files: entries },
	});

// Poyo's task management status envelope, in the order documented for Kling 4.0 series.
test("ordered image status retains both links and ordinary Kling holds the same result", async () => {
	const image = createPoyoImage(async (url, init) => {
		expect(url).toBe("https://api.poyo.ai/api/generate/status/series-task");
		expect(init.method).toBe("GET");
		return finished(files);
	});
	expect(await image.status("fixture", "series-task", "ordered-png-pair")).toMatchObject({
		state: "completed",
		resultUrls: urls,
		expiresAt: null,
		billing: { status: "reported", credits: "26" },
	});
	expect(await image.status("fixture", "series-task")).toMatchObject({
		multipleImageResult: true,
		resultUrl: null,
	});
});

test.each([
	files.slice(0, 1),
	[...files, files[0]],
	[files[0], { ...files[1], file_type: "video" }],
])("an unexpected delivery shape holds the entire set", (...entries) => {
	const image = createPoyoImage(async () => finished(entries));
	return expect(image.status("fixture", "series-task", "ordered-png-pair")).resolves.toMatchObject({
		unsupportedImageSet: true,
		resultUrl: null,
		billing: { status: "reported", credits: "26" },
	});
});

test("invalid result URLs are unavailable and an unrelated task is ignored", async () => {
	const wrong = createPoyoImage(async () => finished(files, "unrelated"));
	expect(await wrong.status("fixture", "series-task", "ordered-png-pair")).toMatchObject({
		kind: "paused",
		reason: "unknown-status",
	});
	const missing = createPoyoImage(async () =>
		finished([files[0], { ...files[1], file_url: "http://cdn.example.net/a.png" }]),
	);
	const status = await missing.status("fixture", "series-task", "ordered-png-pair");
	expect(status).toMatchObject({ state: "completed", resultUrl: null });
	expect(status).not.toHaveProperty("resultUrls");
});
