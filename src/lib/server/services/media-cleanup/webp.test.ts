import { expect, test } from "bun:test";
import sharp from "sharp";
import {
	riffWebp,
	vp8x,
	vp8xFlags,
	webpChunks,
	webpFixtures,
} from "../../../../../tests/fixtures/webp";
import { cicpTag, gainTag, icc } from "./original.fixture";
import { prepareWebp } from "./webp";

const signal = new AbortController().signal;
const { saves, held, truncated } = await webpFixtures();
const still = webpChunks(saves.lossy)[0];
const withXmp = (attribute: string, ns = "http://ns.adobe.com/tiff/1.0/") =>
	riffWebp([vp8x(vp8xFlags.xmp, 3, 2), still, xmp(attribute, ns)]);
const xmp = (attribute: string, ns: string) => ({
	type: "XMP ",
	data: Buffer.from(
		`<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:m="${ns}" ${attribute}/></rdf:RDF></x:xmpmeta>`,
	),
});
const withIcc = (data: Buffer) =>
	riffWebp([vp8x(vp8xFlags.icc, 3, 2), { type: "ICCP", data }, still]);
const exif = (orientation: number, tag = "1201") => ({
	type: "EXIF",
	data: Buffer.from(
		`49492a00080000000100${tag}030001000000${orientation.toString(16).padStart(2, "0")}00000000000000`,
		"hex",
	),
});

function box(type: string, data: Buffer) {
	const header = Buffer.alloc(8);
	header.writeUInt32BE(data.length + 8);
	header.write(type, 4);
	return Buffer.concat([header, data]);
}
const uuidSuffix = "00110010800000aa00389b71";
const descriptor = (label: string, toggles = 0x03, extra = Buffer.alloc(0)) =>
	Buffer.concat([Buffer.from([toggles]), Buffer.from(`${label}\0`), extra]);
const jumb = (type: string, description: Buffer, content: Buffer) =>
	box(
		"jumb",
		Buffer.concat([
			box("jumd", Buffer.concat([Buffer.from(type + uuidSuffix, "hex"), description])),
			content,
		]),
	);
const credentials = (store = descriptor("c2pa"), manifest = descriptor("urn:c2pa:fixture")) => ({
	type: "C2PA",
	data: jumb("63327061", store, jumb("63326d61", manifest, box("cbor", Buffer.from([0xa0])))),
});
const c2pa = credentials();

test.each([
	["label absent", 0x01, Buffer.alloc(0)],
	["requestable absent", 0x02, Buffer.alloc(0)],
	["unqualified ID", 0x07, Buffer.alloc(4)],
	["unqualified salt", 0x13, box("c2sh", Buffer.alloc(16, 0x42))],
	["reserved bit", 0x83, Buffer.alloc(0)],
	["unmarked trailing byte", 0x03, Buffer.from([0xff])],
] as const)(
	"refuses C2PA descriptions with %s on either box in both modes",
	async (_, toggles, extra) => {
		for (const carrier of [
			credentials(descriptor("c2pa", toggles, extra)),
			credentials(undefined, descriptor("urn:c2pa:fixture", toggles, extra)),
		]) {
			const file = riffWebp([vp8x(0, 3, 2), still, carrier]);
			for (const clean of [true, false]) {
				await expect(prepareWebp(file, { clean, signal })).rejects.toThrow(/metadata/);
			}
		}
	},
);

test.each([
	["unterminated", Buffer.from("\x03urn:c2pa:fixture")],
	["empty", descriptor("")],
	["invalid UTF-8", Buffer.from([0x03, 0xff, 0])],
	["forbidden character", descriptor("urn:c2pa:fixture#fragment")],
] as const)("refuses a nested C2PA label that is %s in both modes", async (_, manifest) => {
	const file = riffWebp([vp8x(0, 3, 2), still, credentials(undefined, manifest)]);
	for (const clean of [true, false]) {
		await expect(prepareWebp(file, { clean, signal })).rejects.toThrow(/metadata/);
	}
});

test.each([saves.lossyAlpha, saves.losslessAlpha])(
	"keeps all coded and decoded alpha samples",
	async (file) => {
		for (const clean of [true, false]) {
			const prepared = await prepareWebp(file, { clean, signal });
			expect(prepared.bytes).toEqual(file);
		}
	},
);

test("cleans either metadata order, keeps the exact recognized RGB ICC and honors a redundant sRGB declaration", async () => {
	const profile = webpChunks(saves["ICC, EXIF then XMP"]).find(({ type }) => type === "ICCP");
	if (!profile) throw new Error("Missing the test ICC profile.");
	const packet = xmp('m:ColorSpace="1"', "http://ns.adobe.com/exif/1.0/");
	const flags = vp8xFlags.icc | vp8xFlags.exif | vp8xFlags.xmp;
	for (const metadata of [
		[exif(1), packet],
		[packet, exif(1)],
	]) {
		const file = riffWebp([vp8x(flags, 3, 2), profile, still, ...metadata, c2pa]);
		const prepared = await prepareWebp(file, { clean: true, signal });
		expect(webpChunks(prepared.bytes)).toEqual([vp8x(vp8xFlags.icc, 3, 2), profile, still]);
		expect((await prepareWebp(file, { clean: false, signal })).bytes).toEqual(file);
	}
});

test("removes square pixel-aspect declarations and leaves untagged samples untagged", async () => {
	const explicit = withXmp('m:PixelAspectRatio="1/1"', "http://ns.adobe.com/photoshop/1.0/");
	const prepared = await prepareWebp(explicit, { clean: true, signal });
	expect(webpChunks(prepared.bytes)).toEqual([vp8x(0, 3, 2), still]);
});

test.each([
	["truncated file", truncated["cut short"], /layout/],
	["animation", held.animated, /layout/],
	["wrong canvas", held["wrong canvas width"], /layout/],
	["bad flag", held["reserved VP8X flag"], /layout/],
	["non-terminal C2PA", riffWebp([vp8x(0, 3, 2), c2pa, still]), /layout/],
	["simple C2PA", riffWebp([still, c2pa]), /layout/],
	[
		"malformed C2PA",
		riffWebp([vp8x(0, 3, 2), still, { ...c2pa, data: c2pa.data.subarray(0, -1) }]),
		/metadata/,
	],
	["non-identity EXIF", riffWebp([vp8x(vp8xFlags.exif, 3, 2), still, exif(6)]), /orientation/],
	[
		"conflicting EXIF and XMP",
		riffWebp([
			vp8x(vp8xFlags.exif | vp8xFlags.xmp, 3, 2),
			still,
			exif(1),
			xmp('m:Orientation="3"', "http://ns.adobe.com/tiff/1.0/"),
		]),
		/orientation/,
	],
	["non-identity XMP", withXmp('m:Orientation="8"'), /orientation/],
	["non-square XMP", withXmp('m:XResolution="300" m:YResolution="150"'), /aspect ratio/],
	["partial XMP density", withXmp('m:XResolution="300"'), /aspect ratio/],
	[
		"non-square explicit aspect",
		withXmp('m:PixelAspectRatio="2/1"', "http://ns.adobe.com/photoshop/1.0/"),
		/aspect ratio/,
	],
	[
		"EXIF chroma positioning",
		riffWebp([vp8x(vp8xFlags.exif, 3, 2), still, exif(2, "1302")]),
		/color/,
	],
	["XMP chroma positioning", withXmp('m:YCbCrPositioning="2"'), /color/],
	["XMP-only sRGB", withXmp('m:ColorSpace="1"', "http://ns.adobe.com/exif/1.0/"), /color/],
	["broken ICC", withIcc(Buffer.alloc(132)), /color/],
	["PQ", withIcc(icc([cicpTag(9, 16)])), /HDR/],
	["HLG", withIcc(icc([cicpTag(9, 18)])), /HDR/],
	["adaptive gain curve", withIcc(icc([gainTag])), /gain map/],
	["XMP gain map", withXmp('m:Version="1.0"', "http://ns.adobe.com/hdr-gain-map/1.0/"), /gain map/],
	["over byte limit", Buffer.alloc(10_000_001), /limits/],
] as const)("refuses %s in both modes", async (_, file, message) => {
	for (const clean of [true, false]) {
		const attempt = prepareWebp(file, { clean, signal });
		await expect(attempt).rejects.toThrow(message);
		await expect(attempt).rejects.toMatchObject({
			advice: "Export a still SDR WebP or choose a JPEG or PNG.",
		});
	}
});

test("a conflicting SDR ICC and XMP declaration is refused before either mode dispatches", async () => {
	const source = await sharp({ create: { width: 3, height: 2, channels: 3, background: "blue" } })
		.withIccProfile("p3")
		.webp()
		.toBuffer();
	const profile = webpChunks(source).find(({ type }) => type === "ICCP");
	if (!profile) throw new Error("Missing the test ICC profile.");
	const file = riffWebp([
		vp8x(vp8xFlags.icc | vp8xFlags.xmp, 3, 2),
		profile,
		still,
		xmp('m:ColorSpace="1"', "http://ns.adobe.com/exif/1.0/"),
	]);
	for (const clean of [true, false]) {
		await expect(prepareWebp(file, { clean, signal })).rejects.toThrow(/color declaration/);
	}
});
