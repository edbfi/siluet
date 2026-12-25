import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { claimStudio, test } from "./studio-test";

const model = { provider: "fixture", operation: "generate", id: "sketch-1" };

/** Ask the studio from the page itself, so the request carries the tab's session. */
const ask = (
	page: Page,
	method: string,
	path: string,
	{
		json,
		file,
		headers = {},
	}: { json?: unknown; file?: number[]; headers?: Record<string, string> } = {},
) =>
	page.evaluate(
		async ({ method, path, json, file, headers }) => {
			const body = file ? new Uint8Array(file) : json === undefined ? null : JSON.stringify(json);
			const response = await fetch(path, { method, headers, body });
			const text = await response.text();
			return { status: response.status, body: text ? JSON.parse(text) : null };
		},
		{ method, path, json, file, headers },
	);

test("a file and quick Sends reach the provider through the studio's routes", async ({
	page,
	start,
}) => {
	const studio = await start();
	await claimStudio(page, studio);
	await page.goto(`${studio.origin}/settings/providers`);
	// The page adds its session to requests once it has started.
	await expect(page.getByLabel("API key")).toBeVisible();
	const id = `attachment:${crypto.randomUUID()}`;
	const request = (sendId: string) => ({
		sendId,
		model,
		input: { prompt: "A harbour", image_urls: [id] },
		attachments: [id],
		jobs: 1,
		estimate: { known: false, text: "" },
	});
	const early = await ask(page, "POST", "/send", { json: request(crypto.randomUUID()) });
	expect(early).toMatchObject({ status: 409, body: { message: expect.stringContaining("key") } });
	await page.getByLabel("API key").fill("fixture-valid-key");
	await page.getByRole("button", { name: "Connect" }).click();
	await expect(page.getByText("Key accepted and saved.")).toBeVisible();

	const address = `/attachments/${encodeURIComponent(id)}`;
	const image = [...(await readFile("tests/fixtures/tide-study.webp"))];
	const wrong = await ask(page, "POST", address, {
		file: [1, 2, 3],
		headers: { "x-file-name": encodeURIComponent("Änderung.txt") },
	});
	expect(wrong).toMatchObject({
		status: 415,
		body: { message: "Änderung.txt is not an image, video or audio file." },
	});
	expect(await ask(page, "POST", address, { file: image })).toEqual({
		status: 200,
		body: { treatment: "cleaned" },
	});
	const large = await ask(page, "POST", "/send", { json: { padding: "x".repeat(600_000) } });
	expect(large.status).toBe(413);

	const sendId = crypto.randomUUID();
	const [first, repeated] = await Promise.all([
		ask(page, "POST", "/send", { json: request(sendId) }),
		ask(page, "POST", "/send", { json: request(sendId) }),
	]);
	expect(first).toMatchObject({ status: 200, body: { jobs: [expect.any(String)] } });
	expect(repeated).toEqual(first);
	const job = first.body.jobs[0];
	await expect
		.poll(async () => (await ask(page, "GET", "/activity")).body.items)
		.toMatchObject([{ job, title: "Sketch 1", provider: "Fixture Provider", state: "running" }]);
	expect((await ask(page, "POST", `/jobs/${job}/cancel`)).status).toBe(409);
	expect(await ask(page, "POST", `/jobs/${job}/check`)).toEqual({ status: 204, body: null });
	expect((await ask(page, "DELETE", address)).status).toBe(204);

	// Without the tab's session, none of it answers.
	const outside = await page.request.post(`${studio.origin}/send`, {
		headers: { origin: studio.origin },
		data: request(crypto.randomUUID()),
	});
	expect(outside.status()).toBe(401);
});

test("a poster made in the browser becomes the video's preview", async ({ page, studio }) => {
	await page.goto(`${studio.origin}/gallery`);
	await expect(page.getByRole("button", { name: "Open Tide study.webp" })).toBeVisible();
	const image = [...(await readFile("tests/fixtures/tide-study.webp"))];
	expect((await ask(page, "PUT", "/media/tide.webm/poster", { file: [1, 2] })).status).toBe(415);
	expect((await ask(page, "PUT", "/media/tide.webp/poster", { file: image })).status).toBe(404);
	expect((await ask(page, "PUT", "/media/tide.webm/poster", { file: image })).status).toBe(204);
	const preview = await page.evaluate(async () => {
		const response = await fetch("/media/tide.webm.preview");
		return [response.status, response.headers.get("content-type")];
	});
	expect(preview).toEqual([200, "image/webp"]);
});
