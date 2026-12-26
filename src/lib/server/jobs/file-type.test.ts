import { expect, test } from "bun:test";
import { detectType, extensionOf } from "./file-type";

test.each([
	["\x89PNG\r\n\x1a\n....", "image/png", "png"],
	["\xff\xd8\xff\xe0....", "image/jpeg", "jpg"],
	["GIF89a....", "image/gif", "gif"],
	["RIFF....WEBPVP8 ", "image/webp", "webp"],
	["RIFF....WAVEfmt ", "audio/wav", "wav"],
	["\0\0\0\x1cftypavif", "image/avif", "avif"],
	["\0\0\0\x1cftypheic", "image/heic", "heic"],
	["\0\0\0\x1cftypXXXX\0\0\0\0miafheic", "image/heic", "heic"],
	["\0\0\0\x1cftypisom\0\0\0\0isomavc1", "video/mp4", "mp4"],
	["\0\0\0\x1cftypqt  ", "video/quicktime", "mov"],
	["\x1a\x45\xdf\xa3....B\x82\x84webm", "video/webm", "webm"],
	["\x1a\x45\xdf\xa3....B\x82\x88matroska", "video/x-matroska", "mkv"],
	["ID3\x04....", "audio/mpeg", "mp3"],
	["\xff\xfb\x90....", "audio/mpeg", "mp3"],
	["\xff\xf1\x50....", "audio/aac", "aac"],
	["\n <!DOCTYPE html><svg>", "text/html", "html"],
	["<?xml version='1.0'?>\n<!-- a --><svg xmlns=''>", "image/svg+xml", "svg"],
	["PNG but only by name", "application/octet-stream", "bin"],
	["", "application/octet-stream", "bin"],
])("%j is %s", (head, type, extension) => {
	expect(detectType(Buffer.from(head, "latin1"))).toBe(type);
	expect(extensionOf(type)).toBe(extension);
});
