import { afterAll, expect, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEncrypter, DamagedFile, encryptedSize, openEncrypted } from "./stream";

const folder = await mkdtemp(join(tmpdir(), "siluet-stream-"));
afterAll(() => rm(folder, { recursive: true, force: true }));

const segment = 1024 * 1024;
/** The plaintext that fits in the first segment, and in each later one. */
const first = segment - 56;
const later = segment - 16;
const key = Buffer.from([...Array(32).keys()]);
const associated = Buffer.from("installation/original/1");
/** 251 is prime, so no two segments are alike. */
const plain = (size: number) => Buffer.alloc(size, Buffer.from([...Array(251).keys()]));
const sha256 = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

/** Encrypt in chunks of these sizes, repeated until all is taken. */
async function encrypt(bytes: Buffer, chunks = [bytes.length || 1], name = associated) {
	const parts: Uint8Array[] = [];
	const encrypter = await createEncrypter(key, name, async (part) => parts.push(part.slice()));
	for (let taken = 0, turn = 0; taken < bytes.length; turn++) {
		const chunk = bytes.subarray(taken, taken + (chunks[turn % chunks.length] ?? 1));
		await encrypter.add(chunk);
		taken += chunk.length;
	}
	await encrypter.end();
	return Buffer.concat(parts);
}

/** An open file in memory, which gives less than it was asked for, as a disk may. */
function fileOf(bytes: Buffer) {
	return {
		reads: 0,
		closed: 0,
		async read(buffer: Uint8Array, offset: number, length: number, position: number) {
			this.reads++;
			const part = bytes.subarray(position, position + Math.min(length, 700_000));
			buffer.set(part, offset);
			return { bytesRead: part.length };
		},
		stat: async () => ({ size: bytes.length }),
		async close() {
			this.closed++;
		},
	};
}
const reader = (bytes: Buffer, size: number) => openEncrypted(fileOf(bytes), key, associated, size);

/**
 * Made once by Google's own code: Python package tink 1.16.1, StreamingAead with a RAW
 * AesGcmHkdfStreamingKey of `key`, SHA-256, 32-byte derived keys and 1 MiB segments, which encrypted
 * `plain(size)` under `associated`. Small files are here whole, and of the others the 40-byte header
 * and the SHA-256 of the whole file. With Tink's header instead of a random one, our encrypter must
 * give the same file. Tink 1.16.1 also opened files made by this encrypter, at each of these sizes.
 */
const tink = [
	{
		size: 0,
		file: "28bd7a1b3d120890f667f87c7f4555ce2dfbe89c835427f0563760a201e6544d035089ca8506e2f0c2bba370fc1ce560f4adb2865c41323f",
	},
	{
		size: 1,
		file: "284e0d0aff21e75186703417da55669eea43202600aa5bef41a6d68d9ce38c92b34c342383da9af4d8ec4fe50b1adc834941cb39a75fce0f1d",
	},
	{
		size: 100,
		file: "286c659372cad5f951f712862a40bf9067c7a3ed1b9cd55c61960188b605dd61127009fe13eb629c0df2177b848097b5b6d36fd32efc6435242da13e68254773522c37acecfc71db0180e952bc101d61a7a47e389e1921adab033ff73a831b35460c432f59a75b927414671d56ad68d649d88c9f13f8178eba7cb026a7c9f3797da51d446b8597445c7adfdac525a014b8bb3597c47b48ed60613c77",
	},
	{
		size: first - 1,
		header: "28652ada83ca7aa708706901ca4cbcdf30cf5c46c71cf039fdd49909153e5a301101985f1906bf5f",
		sha256: "a5025dd88f22699d8bc6e8c7f1a0ef68435c7e87947e474969c5f7c45086e69b",
	},
	{
		size: first,
		header: "2865452ec72e71fea9be6ecd2a730a52e34a5525003930207bfcb43c9eda4b233e7aa98a077aa0b7",
		sha256: "61df22fab57b4eea4658d021f75eab9cb971f4a194a1285e3817802ba084cab6",
	},
	{
		size: first + 1,
		header: "28613451b83c922c445018a5ce772bf51241a9452c4b575a300291ac5de26130bc082c476a7e7ddf",
		sha256: "71b370e093d4df6dc661caa220766e2fe2136b0f0b71de4774c48011e1a1f604",
	},
	{
		size: first + later,
		header: "2827555b3b1b46c1aef333a39470a66084c37ed6a6a78feba239c1646deae8ad1cccbd3b1be33cae",
		sha256: "da90c31f5652d2ce99eb252ce0da80dcc2ac8f05f21cec1e7e8fb5361a156db2",
	},
	{
		size: first + later + 1,
		header: "28c6215f404d54308ae0ea14b29da65416a64725cdaeed15b1cda806c99794c678180654c6a11e9d",
		sha256: "5567d17eb0c903f2f56a6d9fe568283c7f8a89c9b19167ca2bb29daefeeaddbf",
	},
	{
		size: 3 * segment,
		header: "28624d791852cf18812abfa6004a50ee4be67ccda17a6d1cc18ed35c5a4c31c2339008f25aef604a",
		sha256: "69cc798edd76c11dfd2feaff80f422abea4529b01e7fe891f789e8f83b0a7b2a",
	},
];

test.each(tink)("a file of $size bytes is the one Tink makes, and opens", async (known) => {
	const whole = known.file ? Buffer.from(known.file, "hex") : null;
	const header = whole ?? Buffer.from(known.header ?? "", "hex");
	const random = spyOn(crypto, "getRandomValues").mockImplementation(<T>(target: T) => {
		if (target instanceof Uint8Array) target.set(header.subarray(1, 1 + target.length));
		return target;
	});
	const made = await encrypt(plain(known.size), [1, 65_536, 1_500_000, 7]).finally(() =>
		random.mockRestore(),
	);
	expect(sha256(made)).toBe(whole ? sha256(whole) : (known.sha256 ?? ""));
	expect(encryptedSize(known.size)).toBe(made.length);

	const path = join(folder, "file");
	await Bun.write(path, whole ?? made);
	const file = await openEncrypted(await open(path), key, associated, known.size);
	expect((await file.bytes(known.size)).equals(plain(known.size))).toBe(true);
	await expect(file.bytes(known.size - 1)).rejects.toThrow(RangeError);
	await file.close();
	await expect(file.read(Buffer.alloc(1), 0, 1, 0)).rejects.toThrow("The file was closed.");
});

test("a segment that could not be read once is read again", async () => {
	const handle = fileOf(await encrypt(plain(first + 10)));
	const file = await openEncrypted(handle, key, associated, first + 10);
	const { read } = handle;
	handle.read = async () => {
		handle.read = read;
		throw new Error("EIO");
	};
	const last = Buffer.alloc(10);
	await expect(file.read(last, 0, 10, first)).rejects.toThrow("EIO");
	await file.read(last, 0, 10, first);
	expect(last.equals(plain(first + 10).subarray(first))).toBe(true);
});

test("each file has its own salt, and one chunk may hold many segments", async () => {
	const bytes = plain(first + 2 * later);
	const [one, two] = [await encrypt(bytes), await encrypt(bytes)];
	expect(one.subarray(0, 40).equals(two.subarray(0, 40))).toBe(false);
	expect((await (await reader(one, bytes.length)).bytes(bytes.length)).equals(bytes)).toBe(true);
});

test("a file of 2 GiB has one tag for each segment", () => {
	expect(encryptedSize(2 ** 31)).toBe(2 ** 31 + 40 + 16 * 2049);
});

test("any range can be read, also while others are", async () => {
	const bytes = plain(first + later + 5000);
	const file = await reader(await encrypt(bytes), bytes.length);
	const edges = [0, first, first + later, bytes.length].flatMap((at) => [at - 1, at, at + 1]);
	const ranges = edges.flatMap((start) => edges.map((end) => [start, end] as const));
	await Promise.all(
		ranges.map(async ([start, end]) => {
			if (start < 0 || end < start) return;
			const buffer = Buffer.alloc(end - start + 2, 255);
			const { bytesRead } = await file.read(buffer, 1, end - start, start);
			const expected = bytes.subarray(start, end);
			expect(bytesRead).toBe(expected.length);
			expect(buffer.subarray(1, 1 + bytesRead).equals(expected)).toBe(true);
			// Nothing beside the range is touched.
			expect([buffer[0], ...buffer.subarray(1 + bytesRead)].every((byte) => byte === 255)).toBe(
				true,
			);
		}),
	);
	await expect(file.read(Buffer.alloc(1), 0, 1, -1)).rejects.toThrow(RangeError);
});

test("reading on in a segment does not decrypt it again", async () => {
	const file = fileOf(await encrypt(plain(first)));
	const opened = await openEncrypted(file, key, associated, first);
	const { reads } = file;
	for (let at = 0; at < first; at += 100_000) await opened.read(Buffer.alloc(9), 0, 9, at);
	expect(file.reads).toBe(reads);
});

test("a foreign, cut or extended file does not open, and is closed", async () => {
	const size = first + later;
	const good = await encrypt(plain(size));
	const refuse = async (bytes: Buffer, expected = size, name = associated, by = key) => {
		const file = fileOf(bytes);
		await expect(openEncrypted(file, by, name, expected)).rejects.toThrow(DamagedFile);
		expect(file.closed).toBe(1);
	};
	await refuse(good, size, Buffer.from("installation/original/2"));
	await refuse(good, size, associated, randomBytes(32));
	await refuse(good.subarray(0, segment));
	await refuse(good.subarray(0, -1));
	await refuse(Buffer.concat([good, Buffer.alloc(1)]));
	await refuse(good, size - 1);
	// Cut between segments, and the expected size with it: the end mark is missing.
	await refuse(good.subarray(0, segment), first);
	for (const at of [0, 1, 33, 40, segment - 1]) {
		const changed = Buffer.from(good);
		changed[at] = (changed[at] ?? 0) ^ 1;
		await refuse(changed);
	}
	// An empty file has nothing to give, but is checked all the same.
	const empty = await encrypt(plain(0));
	await refuse(empty, 0, Buffer.from("other"));
	await expect(openEncrypted(fileOf(good), key.subarray(1), associated, size)).rejects.toThrow(
		TypeError,
	);
	// What is left of a key after the studio closed.
	const erased = Buffer.alloc(32);
	await expect(openEncrypted(fileOf(good), erased, associated, size)).rejects.toThrow("closed");
	await expect(createEncrypter(erased, associated, async () => {})).rejects.toThrow("closed");
});

test("no byte of a damaged segment gets out", async () => {
	const size = first + 2 * later + 10;
	const good = await encrypt(plain(size));
	const flipped = Buffer.from(good);
	flipped[2 * segment - 1] = (flipped[2 * segment - 1] ?? 0) ^ 1;
	const swapped = Buffer.concat([
		good.subarray(0, segment),
		good.subarray(2 * segment, 3 * segment),
		good.subarray(segment, 2 * segment),
		good.subarray(3 * segment),
	]);
	for (const bytes of [flipped, swapped]) {
		const file = await reader(bytes, size);
		const buffer = Buffer.alloc(20, 255);
		await expect(file.read(buffer, 0, 20, first - 10)).rejects.toThrow(DamagedFile);
		expect(buffer.subarray(0, 10).equals(plain(size).subarray(first - 10, first))).toBe(true);
		expect(buffer.subarray(10).every((byte) => byte === 255)).toBe(true);
		await expect(file.bytes(size)).rejects.toThrow(DamagedFile);
		let streamed = 0;
		const drain = async () => {
			for await (const chunk of file.stream()) streamed += chunk.length;
		};
		await expect(drain()).rejects.toThrow(DamagedFile);
		expect(streamed).toBeLessThanOrEqual(first);
	}
});

test("a stream waits for its reader, can be cancelled and starts anew", async () => {
	const bytes = plain(first + later + 1);
	const handle = fileOf(await encrypt(bytes));
	const file = await openEncrypted(handle, key, associated, bytes.length);
	const { reads } = handle;
	const cancelled = file.stream().getReader();
	expect((await cancelled.read()).value?.[1]).toBe(1);
	await Bun.sleep(5);
	expect(handle.reads).toBe(reads);
	const pending = cancelled.read();
	await cancelled.cancel();
	await pending;
	for (let time = 0; time < 2; time++)
		expect((await Bun.readableStreamToBytes(file.stream())).length).toBe(bytes.length);
	expect(sha256(await new Response(file.stream()).bytes())).toBe(sha256(bytes));
	const empty = await reader(await encrypt(plain(0)), 0);
	expect(await new Response(empty.stream()).bytes()).toHaveLength(0);

	expect(handle.closed).toBe(0);
	await file.close();
	expect(handle.closed).toBe(1);
	await expect(file.read(Buffer.alloc(1), 0, 1, 0)).rejects.toThrow("closed");
});

test("an encrypter that failed, was called twice at once or has ended goes no further", async () => {
	let written = 0;
	let full = false;
	const create = () =>
		createEncrypter(key, associated, async (part) => {
			if (full) throw new Error("The disk is full.");
			written += part.length;
		});
	const refused = "Nothing can be added";

	const failed = await create();
	await failed.add(plain(first));
	expect(written).toBe(0);
	full = true;
	await expect(failed.add(plain(1))).rejects.toThrow("The disk is full.");
	full = false;
	await expect(failed.add(plain(1))).rejects.toThrow(refused);
	await expect(failed.end()).rejects.toThrow(refused);
	expect(written).toBe(0);

	const hurried = await create();
	const adding = hurried.add(plain(first + 1));
	await expect(hurried.add(plain(1))).rejects.toThrow(refused);
	await adding;
	await expect(hurried.end()).rejects.toThrow(refused);

	const ended = await create();
	await ended.end();
	await expect(ended.add(plain(1))).rejects.toThrow(refused);
	await expect(ended.end()).rejects.toThrow(refused);
});
