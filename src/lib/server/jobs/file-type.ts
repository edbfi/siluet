const extensions: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/gif": "gif",
	"image/webp": "webp",
	"image/avif": "avif",
	"image/heic": "heic",
	"image/tiff": "tiff",
	"image/svg+xml": "svg",
	"video/mp4": "mp4",
	"video/webm": "webm",
	"video/quicktime": "mov",
	"video/x-matroska": "mkv",
	"video/x-msvideo": "avi",
	"audio/mp4": "m4a",
	"audio/mpeg": "mp3",
	"audio/aac": "aac",
	"audio/wav": "wav",
	"audio/ogg": "ogg",
	"audio/flac": "flac",
	"text/html": "html",
};
export const extensionOf = (type: string) =>
	(Object.hasOwn(extensions, type) && extensions[type]) || "bin";

const ascii = (bytes: Uint8Array, start: number, end: number) =>
	String.fromCharCode(...bytes.subarray(start, end));

const stillBrands = /^(?:heic|heix|heim|heis|hevc|hevx|mif1|msf1|miaf)$/;

/** The first brand is the main one. The others can still tell a photo from a video. */
function ofContainer(brands: string[]): string {
	const [brand] = brands;
	if (brands.some((name) => name === "avif" || name === "avis")) return "image/avif";
	if (brands.some((name) => stillBrands.test(name))) return "image/heic";
	if (brand === "qt  ") return "video/quicktime";
	if (brand === "M4A " || brand === "M4B ") return "audio/mp4";
	return "video/mp4";
}

function ofText(text: string): string | undefined {
	const start = text
		.replace(/^\uFEFF/, "")
		.trimStart()
		.toLowerCase();
	if (/^<(?:!doctype html|html|head|body)\b/.test(start)) return "text/html";
	if (start.startsWith("<") && /<svg[\s>]/.test(start)) return "image/svg+xml";
}

/** What a file is, from its first kilobyte. What anyone calls it does not count. */
export function detectType(head: Uint8Array): string {
	const first = ascii(head, 0, 4);
	if (ascii(head, 0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
	if (first.startsWith("\xff\xd8\xff")) return "image/jpeg";
	if (/^GIF8[79]a$/.test(ascii(head, 0, 6))) return "image/gif";
	if (first === "RIFF") {
		const form = ascii(head, 8, 12);
		if (form === "WEBP") return "image/webp";
		if (form === "WAVE") return "audio/wav";
		if (form === "AVI ") return "video/x-msvideo";
	}
	if (ascii(head, 4, 8) === "ftyp") {
		const end = Math.min(new DataView(head.buffer, head.byteOffset).getUint32(0), head.length);
		const others = ascii(head, 16, Math.max(end, 16)).match(/.{4}/gs) ?? [];
		return ofContainer([ascii(head, 8, 12), ...others]);
	}
	if (first === "\x1a\x45\xdf\xa3")
		return ascii(head, 0, 64).includes("webm") ? "video/webm" : "video/x-matroska";
	if (first === "II*\0" || first === "MM\0*") return "image/tiff";
	if (first === "OggS") return "audio/ogg";
	if (first === "fLaC") return "audio/flac";
	if (first.startsWith("ID3")) return "audio/mpeg";
	if (head[0] === 0xff && ((head[1] ?? 0) & 0xf6) === 0xf0) return "audio/aac";
	if (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0) return "audio/mpeg";
	return ofText(new TextDecoder().decode(head)) ?? "application/octet-stream";
}
