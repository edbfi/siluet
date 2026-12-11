import sharp from "sharp";
import { maxLocalWebpBytes } from "../../src/lib/shared/media-staging/limits";
import { riffWebp, vp8xFlags, webpChunks } from "./webp";

export const nearMetadataBytes = 8 * 1024 * 1024 - 4096;
export const nearEncodedBytes = 9_000_000;

export async function metadataWebp(edge = 4000) {
	const file = await sharp({
		create: {
			width: edge,
			height: edge,
			channels: 4,
			background: { r: 12, g: 34, b: 56, alpha: 0.5 },
		},
	})
		.webp({ effort: 0 })
		.toBuffer();
	const chunks = webpChunks(file);
	const header = chunks.find(({ type }) => type === "VP8X");
	if (!header) throw new Error("Expected an extended WebP fixture.");
	header.data[0] |= vp8xFlags.xmp;
	const lead =
		'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:description>';
	const tail = "</dc:description></rdf:Description></rdf:RDF></x:xmpmeta>";
	const xmp = Buffer.alloc(nearMetadataBytes, 65);
	xmp.write(lead, 0);
	xmp.write(tail, xmp.length - tail.length);
	return riffWebp([...chunks, { type: "XMP ", data: xmp }]);
}

/** A deterministic high-entropy region beside a flat region. Tune the area rather than
 * relying on one libwebp version's compression ratio near the admission limit. */
export async function nearCapWebp(lossless: boolean, edge = 4000) {
	const pixels = edge * edge;
	const input = Buffer.alloc(pixels * 4, 127);
	let random = 0x2e118b;
	let filled = 0;
	let lower = 0;
	let upper = pixels;
	const attempts: number[] = [];
	let count = lossless ? 2_500_000 : 4_000_000;
	for (let attempt = 0; attempt < 12; attempt++) {
		for (let index = filled; index < count * 4; index++) {
			random ^= random << 13;
			random ^= random >>> 17;
			random ^= random << 5;
			input[index] = random & 255;
		}
		if (count * 4 < filled) input.fill(127, count * 4, filled);
		filled = count * 4;
		const file = await sharp(input, { raw: { width: edge, height: edge, channels: 4 } })
			.webp({ lossless, effort: lossless ? 2 : 0, quality: 90, alphaQuality: 100 })
			.toBuffer();
		attempts.push(file.length);
		if (file.length >= nearEncodedBytes && file.length <= maxLocalWebpBytes) return file;
		if (file.length > maxLocalWebpBytes) upper = count;
		else lower = count;
		count = Math.floor((lower + upper) / 2);
	}
	throw new Error(
		`Could not encode the fixture within the local WebP budget. Sizes: ${attempts.join(", ")}`,
	);
}
