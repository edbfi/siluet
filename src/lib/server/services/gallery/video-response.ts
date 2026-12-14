import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { byteRange } from "../../../shared/media/range";
import { mediaHeaders } from "../../http/security-headers";
export async function videoResponse(
	request: Request,
	url: URL,
	{ handle, size, digest }: { handle: FileHandle; size: number; digest: string },
	filename: string,
) {
	const download = url.searchParams.get("download") === "1";
	const headers = new Headers({
		"Content-Type": "video/mp4",
		...mediaHeaders("video"),
		"Accept-Ranges": "bytes",
		"Content-Disposition": download ? `attachment; filename="${filename}"` : "inline",
	});
	if (request.method === "HEAD") {
		headers.set("Content-Length", String(size));
		await handle.close();
		return new Response(null, { headers });
	}
	const range = request.headers.has("if-range")
		? null
		: byteRange(request.headers.get("range"), size);
	if (range === "unsatisfiable") {
		await handle.close();
		headers.set("Content-Range", `bytes */${size}`);
		headers.set("Content-Length", "0");
		return new Response(null, { status: 416, headers });
	}
	const [start, end] = range ?? [0, size - 1];
	// Like image GET, declare the body size for the tab even when Bun sends it chunked.
	headers.set("X-Siluet-Length", String(end - start + 1));
	if (range) {
		headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
	}
	const hash = download && !range ? createHash("sha256") : null;
	let offset = start;
	const stream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const bytes = new Uint8Array(Math.min(65536, end - offset + 1));
				const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
				if (!bytesRead) throw new Error("Saved file unavailable.");
				const chunk = bytes.subarray(0, bytesRead);
				hash?.update(chunk);
				offset += bytesRead;
				// Withhold the last chunk so even a transport that ends early cannot
				// present a full-length but corrupt attachment as a completed download.
				if (hash && offset > end && hash.digest("hex") !== digest)
					throw new Error("Saved file unavailable.");
				controller.enqueue(chunk);
				if (offset > end) {
					controller.close();
					await handle.close();
				}
			} catch {
				controller.error(new Error("Saved file unavailable."));
				await handle.close();
			}
		},
		async cancel() {
			await handle.close();
		},
	});
	return new Response(stream, { status: range ? 206 : 200, headers });
}
