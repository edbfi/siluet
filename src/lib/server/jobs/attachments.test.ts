import { expect, test } from "bun:test";
import { readdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { attachmentId, scriptedProvider, testStudio } from "../../../../tests/fixtures/studio";
import type { Attachment } from "./attachments";
import { cleanImage } from "./clean-image";

const clean = (source: Buffer, type: string) => cleanImage(async () => source, type);
const pixels = (image: Buffer) => sharp(image, { ignoreIcc: true }).raw().toBuffer();
const photo = (width: number, height: number) =>
	sharp({ create: { width, height, channels: 3, background: "#a03010" } });
const tagged = (format: "jpeg" | "png" | "webp") =>
	photo(40, 20)
		.withIccProfile("p3")
		.withExifMerge({ IFD0: { Artist: "Ada" }, IFD3: { GPSLatitudeRef: "N" } })
		.toFormat(format)
		.toBuffer();

test.each(["jpeg", "png", "webp"] as const)(
	"a %s loses its metadata and keeps its format, size and colour profile",
	async (format) => {
		const source = await tagged(format);
		expect((await sharp(source).metadata()).exif).toBeDefined();
		const cleaned = await clean(source, `image/${format}`);
		const { exif, icc, ...kept } = await sharp(cleaned).metadata();
		expect(kept).toMatchObject({ format, width: 40, height: 20 });
		expect(exif).toBeUndefined();
		expect(icc?.length).toBeGreaterThan(0);
		expect(cleaned.includes("Ada")).toBe(false);
	},
);

test("a turned photo comes out upright, in full colour detail", async () => {
	const source = await photo(40, 20).withMetadata({ orientation: 6 }).jpeg().toBuffer();
	const cleaned = await sharp(await clean(source, "image/jpeg")).metadata();
	expect(cleaned).toMatchObject({ width: 20, height: 40, chromaSubsampling: "4:4:4" });
	expect(cleaned.orientation).toBeUndefined();
});

test.each([
	["a grayscale mask", 1, "b-w"],
	["a mask with transparency", 2, "b-w"],
	["an image with transparency", 4, "srgb"],
] as const)("%s keeps its channels and exact pixels", async (_, channels, space) => {
	const raw = Buffer.from(Array.from({ length: 9 * 7 * channels }, (_, i) => (i * 37) % 256));
	const source = await sharp(raw, { raw: { width: 9, height: 7, channels } })
		.toColourspace(space)
		.png()
		.toBuffer();
	const cleaned = await clean(source, "image/png");
	expect(await sharp(cleaned).metadata()).toMatchObject({ width: 9, height: 7, channels, space });
	expect(await pixels(cleaned)).toEqual(await pixels(source));
});

const damaged = (await tagged("png")).subarray(0, 400);

test("an image that cannot be cleaned is taken only when the page asks for it unchanged", async () => {
	await using test = await testStudio(scriptedProvider());
	const id = attachmentId();
	const refusal = test.attach(id, damaged, { name: "scan.png" });
	await expect(refusal).rejects.toMatchObject({
		status: 422,
		message: "Siluet could not remove the metadata from scan.png. You can send it unchanged.",
	});
	expect(await readdir(join(test.directory, "attachments"))).toEqual([]);
	expect(await test.attach(id, damaged, { unchanged: true })).toEqual({ treatment: "as-is" });
	// The same file again answers as before.
	expect(await test.attach(id, damaged)).toEqual({ treatment: "as-is" });
	expect(await readdir(join(test.directory, "attachments"))).toHaveLength(1);
});

test.each([
	["png", 8000, 6600, 52],
	["webp", 5000, 4100, 20],
] as const)(
	"a %s of %i by %i pixels is not cleaned, and the page says what to do",
	async (format, width, height, most) => {
		await using test = await testStudio(scriptedProvider());
		const image = await photo(width, height).toFormat(format, { effort: 1 }).toBuffer();
		await expect(test.attach(attachmentId(), image, { name: "map.png" })).rejects.toMatchObject({
			status: 422,
			message: `map.png is too large for Siluet to remove its metadata. The most is ${most} megapixels. Make it smaller, or send it unchanged.`,
			more: { uncleaned: true },
		});
	},
);

test("a stored file can be read again and again, and a damaged one is never sent", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const clip = Buffer.concat([
		Buffer.from("\0\0\0\x18ftypisom", "latin1"),
		crypto.getRandomValues(Buffer.alloc(3_000_000)),
	]);
	const id = attachmentId();
	await test.attach(id, clip);
	const path = join(test.directory, "attachments", id.slice("attachment:".length));
	const stored = { id, size: clip.length } as Attachment;
	{
		await using file = await test.studio.attachments.open(stored);
		for (const _ of [1, 2])
			expect(Buffer.from(await new Response(file?.stream()).bytes()).equals(clip)).toBe(true);
	}
	const bytes = await readFile(path);
	bytes[2_500_000] = (bytes[2_500_000] ?? 0) ^ 1;
	await writeFile(path, bytes);
	const { jobs } = await test.send({ prompt: "Clip", image_urls: [id] });
	await test.studio.settled();
	expect(await test.job(jobs[0] ?? "")).toMatchObject({
		state: "not-sent",
		message: "A file of this request is no longer here. Add it again and send.",
	});
	expect(provider.uploads).toEqual([]);
	const { events } = await test.studio.diagnostics.list({});
	expect(events.map(({ type }) => type)).toContain("attachment.damaged");
});

test("a file is not taken for a later one with the same ID and size", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const [earlier, later] = ["one", "two"].map((name) => Buffer.from(`\0\0\0\x18ftypisom ${name}`));
	if (!earlier || !later) throw new Error("No clips.");
	const id = attachmentId();
	await test.attach(id, earlier);
	// Siluet stopped once the later file was on record, and before it took the place of the earlier.
	const sha256 = new Bun.CryptoHasher("sha256").update(later).digest("hex");
	await test.storage.use((db) =>
		db.run(sql`UPDATE attachment SET state='awaited', sha256=${sha256} WHERE id=${id}`),
	);
	await test.close();
	const next = await testStudio(provider, { directory: test.directory, at: test.clock.now });
	expect(await readdir(join(test.directory, "attachments"))).toEqual([]);
	await next.attach(id, later);
	await next.send({ prompt: "Clip", image_urls: [id] });
	await next.studio.settled();
	expect(provider.uploads.map(({ bytes }) => Buffer.from(bytes))).toEqual([later]);
	const wrong = { id, size: later.length, sha256: "0" } as Attachment;
	expect(await next.studio.attachments.open(wrong)).toBeNull();
	await next.close();
});

test("an unfinished file that cannot be read keeps nobody out, and can be sent again", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = attachmentId();
	const image = await tagged("png");
	await test.attach(id, image);
	await test.storage.use((db) => db.run(sql`UPDATE attachment SET state='awaited' WHERE id=${id}`));
	await test.close();
	const path = join(test.directory, "attachments", id.slice("attachment:".length));
	await rename(path, join(test.directory, "away"));
	await symlink(join(test.directory, "away"), path);
	const next = await testStudio(provider, { directory: test.directory, at: test.clock.now });
	const { events } = await next.studio.diagnostics.list({});
	expect(events.map(({ type }) => type)).toContain("attachment.unreadable");
	await next.attach(id, image);
	await next.send({ prompt: "Edit", image_urls: [id] });
	await next.studio.settled();
	expect(provider.uploads).toHaveLength(1);
	await next.close();
});

test("a clip, or an image with cleaning turned off, is sent as it is", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const clip = Buffer.from("\0\0\0\x18ftypisom and the rest", "latin1");
	const [first, second] = [attachmentId(), attachmentId()];
	expect(await test.attach(first, clip)).toEqual({ treatment: "as-is" });
	const image = await tagged("jpeg");
	await test.studio.preferences.set("cleanImages", false);
	expect(await test.attach(second, image)).toEqual({ treatment: "as-is" });
	await test.send({ prompt: "Both", image_urls: [first, second] });
	await test.studio.settled();
	const sent = provider.uploads.map(({ bytes, type }) => [type, Buffer.from(bytes)] as const);
	expect(new Map(sent)).toEqual(
		new Map([
			["video/mp4", clip],
			["image/jpeg", image],
		]),
	);
});

test("anything but an image, video or audio file is refused by its bytes, not its name", async () => {
	await using test = await testStudio(scriptedProvider());
	const refused = (body: string, status: number) =>
		expect(test.attach(attachmentId(), body, { name: "photo.png" })).rejects.toMatchObject({
			status,
		});
	await refused("<!doctype html><p>Hello", 415);
	await refused("just text", 415);
	await refused("", 415);
	await expect(test.attach("../escape", "x")).rejects.toMatchObject({ status: 400 });
	expect(await readdir(join(test.directory, "attachments"))).toEqual([]);
});

test("a file goes when its draft lets go of it, unless an unsent job still needs it", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const files = () => readdir(join(test.directory, "attachments"));
	const id = attachmentId();
	await test.attach(id, await tagged("png"));
	provider.answers.push(() => ({ outcome: "refused", message: "", retryAfterMs: 3_600_000 }));
	await test.send({ prompt: "Later", image_urls: [id] });
	await test.studio.attachments.release(id);
	await test.after(10 * 60_000);
	expect(await files()).toHaveLength(1);
	await test.after(3_600_000);
	expect(provider.submissions).toHaveLength(2);
	await test.after(10 * 60_000);
	expect(await files()).toEqual([]);
	// A page that was closed never says that it is done.
	await test.attach(attachmentId(), await tagged("png"));
	await test.after(6 * 86_400_000);
	expect(await files()).toHaveLength(1);
	await test.after(2 * 86_400_000);
	expect(await files()).toEqual([]);
});
