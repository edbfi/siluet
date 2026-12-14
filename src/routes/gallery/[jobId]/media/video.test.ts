import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import { serverOptions } from "../../../../../scripts/server-options";
import { GET, HEAD } from "./+server";

const jobId = "6b0e3f4a-3c2d-4e5f-8a9b-0c1d2e3f4a5b";
const path = new URL("../../../../../tests/fixtures/video/h3-max-widescreen.mp4", import.meta.url);
let server: ReturnType<typeof Bun.serve>;
let bytes: Buffer<ArrayBuffer>;

beforeAll(async () => {
	bytes = await readFile(path);
	server = Bun.serve({
		...serverOptions,
		port: 0,
		fetch(request) {
			const event = {
				locals: {
					studio: {
						origin: server.url,
						gallery: {
							openVideo: async () => ({
								handle: await open(path),
								size: bytes.length,
								digest: createHash("sha256").update(bytes).digest("hex"),
							}),
						},
					},
				},
				params: { jobId },
				url: new URL(request.url),
				request,
			};
			return (request.method === "HEAD" ? HEAD : GET)(event as never);
		},
	});
});
afterAll(() => server?.stop(true));

const media = (init?: RequestInit, query = "") =>
	fetch(new URL(`/gallery/${jobId}/media${query}`, server.url), init);

test("video GET streams the original bytes with its exact length and attachment name", async () => {
	const answer = await media(undefined, "?download=1");
	expect(answer.status).toBe(200);
	expect(answer.headers.get("x-siluet-length")).toBe(String(bytes.length));
	expect(answer.headers.has("content-range")).toBe(false);
	expect(answer.headers.get("accept-ranges")).toBe("bytes");
	expect(answer.headers.get("content-type")).toBe("video/mp4");
	expect(answer.headers.get("content-disposition")).toBe(
		`attachment; filename="siluet-video-${jobId.slice(0, 8)}.mp4"`,
	);
	expect(Buffer.from(await answer.arrayBuffer())).toEqual(bytes);
});

test("a ranged video download keeps the attachment name and returns just those bytes", async () => {
	const answer = await media({ headers: { range: "bytes=0-5" } }, "?download=1");
	expect(answer.status).toBe(206);
	expect(answer.headers.get("content-disposition")).toStartWith("attachment;");
	expect(answer.headers.get("content-range")).toBe(`bytes 0-5/${bytes.length}`);
	expect(Buffer.from(await answer.arrayBuffer())).toEqual(bytes.subarray(0, 6));
});

test.each([
	["bytes=3-20", 3, 21],
	["bytes=7-", 7, undefined],
	["bytes=-17", -17, undefined],
] as const)(
	"video GET with %s declares the range length and streams its bytes",
	async (range, start, end) => {
		const answer = await media({ headers: { range } });
		const expected = bytes.subarray(start, end);
		const first = start < 0 ? bytes.length + start : start;
		expect(answer.status).toBe(206);
		expect(answer.headers.get("content-range")).toBe(
			`bytes ${first}-${first + expected.length - 1}/${bytes.length}`,
		);
		expect(answer.headers.get("x-siluet-length")).toBe(String(expected.length));
		// Bun can supply Content-Length if it buffers the entire short range before sending.
		const transportLength = answer.headers.get("content-length");
		if (transportLength !== null) expect(transportLength).toBe(String(expected.length));
		expect(answer.headers.get("content-disposition")).toBe("inline");
		expect(Buffer.from(await answer.arrayBuffer())).toEqual(expected);
	},
);

test("video HEAD declares the full Content-Length even with a Range header", async () => {
	const answer = await media({ method: "HEAD", headers: { range: "bytes=3-20" } });
	expect(answer.status).toBe(200);
	expect(answer.headers.get("content-length")).toBe(String(bytes.length));
	expect(answer.headers.has("content-range")).toBe(false);
	expect(answer.headers.has("x-siluet-length")).toBe(false);
	expect(await answer.bytes()).toHaveLength(0);
});

test("an unsatisfiable range reports the video size and a zero Content-Length", async () => {
	const answer = await media({ headers: { range: `bytes=${bytes.length}-` } });
	expect(answer.status).toBe(416);
	expect(answer.headers.get("content-range")).toBe(`bytes */${bytes.length}`);
	expect(answer.headers.get("content-length")).toBe("0");
	expect(answer.headers.has("x-siluet-length")).toBe(false);
	expect(await answer.bytes()).toHaveLength(0);
});

test("an attachment never completes with the wrong video digest", async () => {
	const { videoResponse } = await import("#lib/server/services/gallery/video-response.ts");
	const url = new URL("http://127.0.0.1/media?download=1");
	const response = await videoResponse(
		new Request(url),
		url,
		{ handle: await open(path), size: bytes.length, digest: "0".repeat(64) },
		"video.mp4",
	);
	await expect(response.arrayBuffer()).rejects.toThrow();
});
