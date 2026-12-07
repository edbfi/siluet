import sharp from "sharp";
import { localFilenameMarker, localImageMarker } from "./local-image";
import { riffWebp, vp8x, vp8xFlags, webpChunks } from "./webp";

export async function briaWebp(lossless: boolean) {
	const bare = await sharp({
		create: { width: 2, height: 1, channels: 4, background: { r: 12, g: 34, b: 56, alpha: 0.5 } },
	})
		.webp({ lossless })
		.toBuffer();
	const pixels = webpChunks(bare).filter(({ type }) => type !== "VP8X");
	const cleaned = riffWebp([vp8x(vp8xFlags.alpha, 2, 1), ...pixels]);
	const marker = Buffer.from(
		`<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:creator="${localImageMarker}"/></rdf:RDF></x:xmpmeta>`,
	);
	const buffer = riffWebp([
		vp8x(vp8xFlags.alpha | vp8xFlags.xmp, 2, 1),
		...pixels,
		{ type: "XMP ", data: marker },
	]);
	return { name: `${localFilenameMarker}.webp`, mimeType: "image/webp", buffer, cleaned };
}
