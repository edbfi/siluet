import { expect, test } from "bun:test";
import { load } from "./+layout.server";

test("Gallery loads only the verified pair projection, including a frame on its own", async () => {
	const request = new Request("https://studio.test/gallery/pair");
	const frame = {
		position: 2,
		status: "verified",
		revision: "a".repeat(32),
		size: 12,
		mime: "image/jpeg",
		width: 400,
		height: 600,
		savedAt: 100,
	};
	const projection = {
		members: [{ position: 1, status: "unsupported" }, frame],
		comparison: "video-unavailable",
	};
	let available = true;
	const gallery = {
		get: async () => null,
		async pairDetail(id: string, signal: AbortSignal) {
			expect([id, signal]).toEqual(["pair", request.signal]);
			return { jobs: [{ revision: "private" }], gallery: available ? projection : null };
		},
	};
	const open = async () =>
		load({ locals: { studio: { gallery } }, params: { jobId: "pair" }, request } as never);
	expect(await open()).toEqual({ pair: { jobId: "pair", ...projection } });
	available = false;
	await expect(open()).rejects.toMatchObject({ status: 404 });
});
