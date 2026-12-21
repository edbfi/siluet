import { expect, spyOn, test } from "bun:test";
import sharp from "sharp";
import { GET, POST } from "../../../../routes/gallery/[jobId]/poster/[position]/[revision]/+server";
import { createGallery } from "./gallery";
import { openDelivery } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { captured, frame, offlineGallery } from "./pair-verification.fixture";

test("the poster route admits just the current video and shows its cover without changing Jobs", async () => {
	await using f = await openDelivery();
	const { h, save, finish } = await captured(f);
	await save(1);
	await finish(1);
	const [video] = await originalStorage(f.db).list(h.id);
	const gallery = offlineGallery(f, h);
	const signal = new AbortController().signal;
	const origin = new URL("http://studio.test");
	const call = async (
		method: "GET" | "POST",
		position = "1",
		options: RequestInit = {},
		source = gallery,
	) =>
		(method === "GET" ? GET : POST)({
			locals: { studio: { gallery: source, origin } },
			params: { jobId: h.id, position, revision: video.revision },
			request: new Request(origin, { method, ...options }),
		} as never);
	const upload = {
		headers: { "x-siluet-revision": video.revision, "content-type": "image/jpeg" },
		body: new Uint8Array(frame),
	};
	const before = await gallery.pairDetail?.(h.id, signal);
	await expect(call("GET")).rejects.toMatchObject({ status: 404 });
	await expect(call("POST", "1", upload, createGallery(f.db))).rejects.toMatchObject({
		status: 404,
	});
	h.controls.enabled = false;
	const disabled = new Request(origin, { method: "POST", ...upload });
	await expect(
		POST({
			locals: { studio: { gallery, origin } },
			params: { jobId: h.id, position: "1", revision: video.revision },
			request: disabled,
		} as never),
	).rejects.toMatchObject({ status: 404 });
	expect(disabled.bodyUsed).toBe(false);
	h.controls.enabled = true;
	await expect(call("POST", "2", upload)).rejects.toMatchObject({ status: 404 });
	await expect(
		call("POST", "1", { headers: { "sec-fetch-site": "cross-site" } }),
	).rejects.toMatchObject({ status: 403 });
	await expect(
		call("POST", "1", {
			...upload,
			headers: { ...upload.headers, "x-siluet-revision": "a".repeat(64) },
		}),
	).rejects.toMatchObject({ status: 400 });
	await expect(
		call("POST", "1", { ...upload, body: new Uint8Array(512 * 1024 + 1) }),
	).rejects.toMatchObject({ status: 413 });
	await expect(
		call("POST", "1", {
			...upload,
			headers: { ...upload.headers, "content-type": "garbage" },
		}),
	).rejects.toMatchObject({ status: 400 });
	await expect(call("POST", "1", { ...upload, body: "invalid" })).rejects.toMatchObject({
		status: 422,
	});
	{
		using _busy = spyOn(sharp.prototype, "metadata").mockRejectedValueOnce(
			Object.assign(Error("busy"), { code: "EAGAIN" }),
		);
		await expect(call("POST", "1", upload)).rejects.toMatchObject({ status: 503 });
	}
	expect((await call("POST", "1", upload)).status).toBe(204);
	await expect(call("POST", "1", upload)).rejects.toMatchObject({ status: 409 });
	const response = await call("GET");
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toBe("image/webp");
	expect(response.headers.get("x-siluet-revision")).toBe(video.revision);
	expect((await gallery.pairTiles?.(signal))?.[0]).toMatchObject({
		posterRevision: video.revision,
	});
	const after = await gallery.pairDetail?.(h.id, signal, true);
	expect((await gallery.pairDetail?.(h.id, signal))?.gallery?.members[0]).not.toHaveProperty(
		"poster",
	);
	expect(after?.gallery?.members[0]).toMatchObject({ poster: true });
	expect(after?.jobs).toEqual(before?.jobs);
	await h.jobs.close();
});
