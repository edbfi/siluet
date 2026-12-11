import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	pcmFormat,
	pcmSamples,
	type WavChunk,
	wave,
} from "../../../../../tests/fixtures/audio/wav";
import { assertWavSendSize, prepareWav, verifyCleanedWav, WavPreparationError } from "./wav";

const modes = [true, false] as const;
const format = pcmFormat();
const samples = pcmSamples(16_000);
const fmt = ["fmt ", format] as const;
const data = ["data", samples] as const;
const canonical = wave([fmt, data]);

function fail(bytes: Uint8Array<ArrayBuffer>, code: WavPreparationError["code"]) {
	for (const clean of modes) {
		try {
			prepareWav(bytes, { clean });
		} catch (error) {
			expect(error).toBeInstanceOf(WavPreparationError);
			expect(error).toMatchObject({
				code,
				advice: "Export a 16- or 24-bit PCM WAV, mono or stereo.",
			});
			continue;
		}
		throw new Error("The refusal fixture was admitted.");
	}
}

test("WAV preparation interruptions give a retry action for their cause", () => {
	for (const [code, advice] of [
		["busy", "Retry after the current preparation finishes."],
		["cancelled", "Select the file again to retry."],
		["timeout", "Choose a smaller WAV and try again."],
		["failed", "Select the file again to retry."],
	] as const) {
		expect(new WavPreparationError(code).advice).toBe(advice);
	}
});

test("all PCM depths and channel counts retain the exact samples at the duration bounds", () => {
	for (const bits of [16, 24]) {
		for (const channels of [1, 2]) {
			for (const seconds of [2, 15]) {
				const rate = seconds === 2 ? 8000 : 48_000;
				const frames = seconds * rate;
				const mask = channels === 1 ? 4 : 3;
				const format = pcmFormat({ size: 40, rate, bits, channels, mask });
				const samples = pcmSamples(frames, channels, bits);
				const bytes = wave([
					["fmt ", format],
					["data", samples],
				]);
				for (const clean of modes) {
					const result = prepareWav(bytes, { clean });
					expect(result).toMatchObject({
						mime: "audio/wav",
						transform: clean ? "none" : "original",
						size: bytes.length,
						digest: createHash("sha256").update(bytes).digest("hex"),
						frames,
						duration: seconds,
						sampleRate: rate,
						bitsPerSample: bits,
						channels,
						channelMask: mask,
					});
					expect(Buffer.from(result.bytes)).toEqual(bytes);
				}
			}
		}
	}
});

test("cleans every removable chunk and an unknown chunk, with an odd data payload", () => {
	const marker = Buffer.from("WAV-FIXTURE-PLANTED");
	const removable: WavChunk[] = [
		["LIST", Buffer.concat([Buffer.from("INFO"), marker])],
		["LIST", Buffer.concat([Buffer.from("adtl"), marker])],
		...[
			"id3 ",
			"ID3 ",
			"bext",
			"iXML",
			"axml",
			"_PMX",
			"cart",
			"umid",
			"DISP",
			"JUNK",
			"PAD ",
			"cue ",
			"smpl",
			"inst",
			"acid",
			"fact",
			"C2PA",
			"zzzz",
			"d\xe1ta",
		].map((id) => [id, marker, 0x7f] as const),
	];
	const fmt = ["fmt ", pcmFormat({ size: 18, bits: 24 })] as const;
	const odd = ["data", pcmSamples(16_001, 1, 24)] as const;
	const input = wave([removable[0], fmt, ...removable.slice(1, 8), odd, ...removable.slice(8)]);
	const expected = wave([fmt, odd]);
	const clean = prepareWav(input, { clean: true });
	expect(clean.frames).toBe(16_001);
	expect(clean.duration).toBe(16_001 / 8000);
	expect(Buffer.from(clean.bytes)).toEqual(expected);
	expect(clean.bytes.at(-1)).toBe(0);
	expect(Buffer.from(clean.bytes).includes(marker)).toBe(false);
	expect(clean.digest).toBe(createHash("sha256").update(expected).digest("hex"));
	const original = prepareWav(input, { clean: false });
	expect(original.bytes).toBe(input);
	expect(original.digest).toBe(createHash("sha256").update(input).digest("hex"));
	// The parser must honor the view's bounds even when its backing allocation contains other bytes.
	const pooled = Buffer.concat([marker, input, marker]);
	expect(
		Buffer.from(prepareWav(pooled.subarray(marker.length, -marker.length), { clean: true }).bytes),
	).toEqual(expected);
});

test("allows a zero extensible channel mask for both channel counts", () => {
	for (const channels of [1, 2]) {
		const bytes = wave([
			["fmt ", pcmFormat({ size: 40, channels })],
			["data", pcmSamples(16_000, channels)],
		]);
		expect(prepareWav(bytes, { clean: true }).channelMask).toBe(0);
	}
});

test("requires exactly one bounded RIFF/WAVE and a single ordered fmt and data", () => {
	for (const signature of ["RF64", "BW64", "RIFX", "NOPE"]) {
		const copy = Buffer.from(canonical);
		copy.write(signature, 0);
		fail(copy, "format");
	}
	const webp = Buffer.from(canonical);
	webp.write("WEBP", 8);
	fail(webp, "format");
	fail(canonical.subarray(0, 11), "format");
	fail(Buffer.concat([canonical, canonical]), "structure");
	fail(canonical.subarray(0, -1), "structure");
	for (const chunks of [[fmt], [data], [data, fmt], [fmt, fmt, data], [fmt, data, data]]) {
		fail(wave(chunks), "structure");
	}
	const extra: WavChunk[] = Array.from({ length: 63 }, () => ["JUNK", new Uint8Array(0)]);
	expect(prepareWav(wave([fmt, data, ...extra.slice(1)]), { clean: true }).size).toBe(
		canonical.length,
	);
	fail(wave([fmt, data, ...extra]), "structure");
	for (const tail of [Buffer.alloc(7), Buffer.from("4a554e4bffffffff", "hex")]) {
		const bytes = Buffer.concat([canonical, tail]);
		bytes.writeUInt32LE(bytes.length - 8, 4);
		fail(bytes, "structure");
	}
	const overrun = Buffer.from(canonical);
	overrun.writeUInt32LE(0xffffffff, 40);
	fail(overrun, "structure");
	const noPad = wave([fmt, data, ["odd!", Uint8Array.of(42)]]).subarray(0, -1);
	noPad.writeUInt32LE(noPad.length - 8, 4);
	fail(noPad, "structure");
	fail(
		wave([
			["fmt ", pcmFormat({ bits: 24 })],
			["data", pcmSamples(16_001, 1, 24), 1],
		]),
		"structure",
	);
	fail(wave([fmt, data, ["LIST", Buffer.from("wav")]]), "structure");
});

test("refuses unsupported PCM layouts and non-integral frames", () => {
	for (const invalidSize of [
		Buffer.alloc(0),
		format.subarray(0, 15),
		Buffer.concat([format, Buffer.alloc(1)]),
		Buffer.concat([pcmFormat({ size: 18 }), Buffer.alloc(1)]),
		pcmFormat({ size: 40 }).subarray(0, 39),
		Buffer.concat([pcmFormat({ size: 40 }), Buffer.alloc(1)]),
	]) {
		fail(wave([["fmt ", invalidSize], data]), "pcm");
	}
	const invalid = [
		{ size: 16, offset: 0, value: 3 }, // float
		{ size: 16, offset: 0, value: 6 }, // compressed
		{ size: 16, offset: 0, value: 0xfffe },
		{ size: 18, offset: 16, value: 1 },
		{ size: 40, offset: 0, value: 1 },
		{ size: 40, offset: 16, value: 21 },
		{ size: 40, offset: 18, value: 15 },
		{ size: 40, offset: 20, value: 3 }, // mono with a stereo mask
		{ size: 40, offset: 24, value: 3 }, // wrong subformat
		{ size: 40, offset: 38, value: 0 }, // wrong GUID suffix
		{ size: 16, offset: 2, value: 0 },
		{ size: 16, offset: 2, value: 3 },
		{ size: 16, offset: 14, value: 8 },
		{ size: 16, offset: 14, value: 32 },
		{ size: 16, offset: 12, value: 4 },
		{ size: 16, offset: 8, value: 0 },
	];
	for (const { size, offset, value } of invalid) {
		const bytes = pcmFormat({ size });
		bytes.writeUInt16LE(value, offset);
		fail(wave([["fmt ", bytes], data]), "pcm");
	}
	fail(wave([["fmt ", pcmFormat({ size: 40, channels: 2, mask: 4 })], data]), "pcm");
	for (const rate of [7999, 48_001]) {
		fail(wave([["fmt ", pcmFormat({ rate })], data]), "pcm");
	}
	fail(wave([fmt, ["data", samples.subarray(1)]]), "pcm");
});

test("refuses playback-changing chunks and exact duration violations in either mode", () => {
	for (const id of ["ds64", "plst", "slnt"]) {
		fail(wave([fmt, [id, new Uint8Array(0)], data]), "playback");
	}
	fail(wave([fmt, data, ["LIST", Buffer.from("wavl")]]), "playback");
	for (const frames of [0, 15_999, 120_001]) {
		fail(wave([fmt, ["data", pcmSamples(frames)]]), "duration");
	}
});

test("applies the transfer limit to the bytes from the selected mode and caps the attachment", () => {
	const padded = (size: number) =>
		wave([fmt, data, ["JUNK", Buffer.alloc(size - canonical.length - 8)]]);
	const atCap = padded(32_000_000);
	const cleaned = prepareWav(atCap, { clean: true });
	expect(cleaned.size).toBe(canonical.length);
	expect(() => assertWavSendSize(cleaned.size)).not.toThrow();
	const original = prepareWav(atCap, { clean: false });
	expect(original.bytes).toBe(atCap);
	expect(() => assertWavSendSize(original.size)).toThrow(
		expect.objectContaining({ code: "sent-size" }),
	);
	const exactSend = prepareWav(padded(15_000_000), { clean: false });
	expect(() => assertWavSendSize(exactSend.size)).not.toThrow();
	expect(() => assertWavSendSize(15_000_001)).toThrow(
		expect.objectContaining({ code: "sent-size" }),
	);
	fail(padded(32_000_002), "attached-size");
});

test("independently rejects altered format, frame count, PCM or added chunks in a clean copy", () => {
	const source = wave([fmt, ["JUNK", Buffer.from("marker")], data]);
	expect(() => verifyCleanedWav(source, canonical)).not.toThrow();
	const changed = Buffer.from(samples);
	changed[100] ^= 0xff;
	for (const output of [
		wave([["fmt ", pcmFormat({ size: 18 })], data]),
		wave([fmt, ["data", pcmSamples(16_001)]]),
		wave([fmt, ["data", changed]]),
		source,
		canonical.subarray(0, -1),
	]) {
		expect(() => verifyCleanedWav(source, output)).toThrow(
			expect.objectContaining({ code: "verification" }),
		);
	}
});

test("honors cancellation and a monotonic deadline before preparing bytes", () => {
	expect(() =>
		prepareWav(canonical, { clean: true, signal: AbortSignal.abort("private") }),
	).toThrow(expect.objectContaining({ code: "cancelled" }));
	expect(() => prepareWav(canonical, { clean: false, deadline: performance.now() })).toThrow(
		expect.objectContaining({ code: "timeout" }),
	);
});
