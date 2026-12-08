import { expect, test } from "bun:test";
import { createPoyoImage } from "./image";

const urls = ["https://cdn.example.net/z.png", "https://cdn.example.net/a.png"];
const files = urls.map((file_url) => ({ file_type: "image", file_url }));
const series = { kind: "ordered-image-set", count: 2 } as const;
const finished = (entries: unknown, task_id = "series-task") =>
	Response.json({
		code: 200,
		data: { task_id, status: "finished", credits_amount: 26, files: entries },
	});

// Poyo's task management status envelope, in the order documented for Kling 4.0 series.
test("ordered image status retains each link by position and ordinary Kling holds the same result", async () => {
	const image = createPoyoImage(async (url, init) => {
		expect(url).toBe("https://api.poyo.ai/api/generate/status/series-task");
		expect(init.method).toBe("GET");
		return finished(files);
	});
	expect(await image.status("fixture", "series-task", series)).toMatchObject({
		state: "completed",
		resultSet: urls.map((url) => ({ url })),
		expiresAt: null,
		billing: { status: "reported", credits: "26" },
	});
	expect(await image.status("fixture", "series-task")).toMatchObject({
		multipleImageResult: true,
		resultUrl: null,
	});
});

test("a short delivery keeps the delivered positions in order", async () => {
	const image = createPoyoImage(async () => finished(files.slice(0, 1)));
	const status = await image.status("fixture", "series-task", series);
	expect(status).toMatchObject({ state: "completed", resultSet: [{ url: urls[0] }] });
	expect(status).not.toHaveProperty("unsupportedImageSet");
});

test.each([
	[[...files, files[0]]],
	[[files[0], { ...files[1], file_type: "video" }]],
	[[files[0], "not an entry"]],
	[{ file_type: "image" }],
])("more than N entries or a non-image entry holds the entire set", (entries) => {
	const image = createPoyoImage(async () => finished(entries));
	return expect(image.status("fixture", "series-task", series)).resolves.toMatchObject({
		unsupportedImageSet: true,
		resultUrl: null,
		billing: { status: "reported", credits: "26" },
	});
});

test("a link that fails the URL policy stays at its position, and an unrelated task is ignored", async () => {
	const wrong = createPoyoImage(async () => finished(files, "unrelated"));
	expect(await wrong.status("fixture", "series-task", series)).toMatchObject({
		kind: "paused",
		reason: "unknown-status",
	});
	const insecure = createPoyoImage(async () =>
		finished([files[0], { ...files[1], file_url: "http://cdn.example.net/a.png" }]),
	);
	expect(await insecure.status("fixture", "series-task", series)).toMatchObject({
		state: "completed",
		resultUrl: null,
		resultSet: [{ url: urls[0] }, { url: null }],
	});
	const empty = createPoyoImage(async () => finished([]));
	const none = await empty.status("fixture", "series-task", series);
	expect(none).toMatchObject({ state: "completed", resultUrl: null });
	expect(none).not.toHaveProperty("resultSet");
});
