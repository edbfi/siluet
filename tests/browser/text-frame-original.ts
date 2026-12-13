import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { expect } from "@playwright/test";
import { videoByteLimit } from "../../src/lib/shared/video-studio/frame-limits";
import { fileIdentity } from "../fixtures/video/text-frame-mp4";

async function streamIdentity(response: Response) {
	const hash = createHash("sha256");
	let bytes = 0;
	if (!response.body) throw new Error("Missing streamed body.");
	for await (const chunk of response.body) {
		hash.update(chunk);
		bytes += chunk.length;
	}
	return { sha256: hash.digest("hex"), bytes };
}

export async function originalVideo(
	path: string,
	url: string,
	bearer: string,
	origin: string,
	expectedBytes = videoByteLimit,
) {
	const get = (init: RequestInit = {}, suffix = "") =>
		fetch(url + suffix, {
			...init,
			headers: { authorization: `Bearer ${bearer}`, ...init.headers },
		});
	const identity = await fileIdentity(path);
	expect(identity.bytes).toBe(expectedBytes);
	expect((await fetch(url)).status).toBe(401);
	const invalid = await get({ headers: { authorization: "Bearer invalid-fixture-bearer" } });
	expect(invalid.status).toBe(401);
	expect(invalid.headers.get("www-authenticate")).toContain("invalid_token");
	expect(
		(await get({ headers: { origin: origin.replace("127.0.0.1", "localhost") } })).status,
	).toBe(403);
	const head = await get({ method: "HEAD" });
	expect(head.status).toBe(200);
	expect(head.headers.get("content-length")).toBe(String(identity.bytes));
	expect(head.headers.get("accept-ranges")).toBe("bytes");
	expect(head.headers.get("content-type")).toBe("video/mp4");
	expect(head.headers.get("x-siluet-length")).toBeNull();
	expect(await head.text()).toBe("");
	const start = 32;
	const length = 257;
	const range = await get({ headers: { range: `bytes=${start}-${start + length - 1}` } });
	expect(range.status).toBe(206);
	expect(range.headers.get("content-type")).toBe("video/mp4");
	expect(range.headers.get("accept-ranges")).toBe("bytes");
	expect(range.headers.get("x-siluet-length")).toBe(String(length));
	expect(range.headers.get("content-range")).toBe(
		`bytes ${start}-${start + length - 1}/${identity.bytes}`,
	);
	const file = await open(path, "r");
	try {
		const expected = Buffer.alloc(length);
		await file.read(expected, 0, length, start);
		expect(Buffer.from(await range.arrayBuffer())).toEqual(expected);
	} finally {
		await file.close();
	}
	const refused = await get({ headers: { range: `bytes=${identity.bytes}-` } });
	expect(refused.status).toBe(416);
	expect(refused.headers.get("content-range")).toBe(`bytes */${identity.bytes}`);
	expect(refused.headers.get("content-length")).toBe("0");
	expect(refused.headers.get("x-siluet-length")).toBeNull();
	expect(await refused.text()).toBe("");
	const full = await get();
	expect(full.status).toBe(200);
	expect(full.headers.get("content-type")).toBe("video/mp4");
	expect(full.headers.get("content-range")).toBeNull();
	expect(full.headers.get("x-siluet-length")).toBe(String(identity.bytes));
	expect(full.headers.get("content-disposition")).toBe("inline");
	expect(await streamIdentity(full)).toEqual(identity);
	const attachment = await get({}, "?download=1");
	expect(attachment.status).toBe(200);
	expect(attachment.headers.get("x-siluet-length")).toBe(String(identity.bytes));
	expect(attachment.headers.get("content-type")).toBe("video/mp4");
	const name = new URL(url).pathname.split("/").at(-2)?.slice(0, 8);
	expect(attachment.headers.get("content-disposition")).toBe(
		`attachment; filename="siluet-video-${name}.mp4"`,
	);
	expect(await streamIdentity(attachment)).toEqual(identity);
}
