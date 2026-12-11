const pcmGuid = Buffer.from("0100000000001000800000aa00389b71", "hex");

export function pcmFormat({ size = 16, rate = 8000, bits = 16, channels = 1, mask = 0 } = {}) {
	const fmt = Buffer.alloc(size);
	fmt.writeUInt16LE(size === 40 ? 0xfffe : 1, 0);
	fmt.writeUInt16LE(channels, 2);
	fmt.writeUInt32LE(rate, 4);
	fmt.writeUInt32LE((rate * channels * bits) / 8, 8);
	fmt.writeUInt16LE((channels * bits) / 8, 12);
	fmt.writeUInt16LE(bits, 14);
	if (size === 40) {
		fmt.writeUInt16LE(22, 16);
		fmt.writeUInt16LE(bits, 18);
		fmt.writeUInt32LE(mask, 20);
		fmt.set(pcmGuid, 24);
	}
	return fmt;
}

export type WavChunk = readonly [id: string, payload: Uint8Array, pad?: number];

export function wave(chunks: readonly WavChunk[]) {
	const bytes = Buffer.alloc(
		12 + chunks.reduce((total, [, data]) => total + 8 + data.length + (data.length % 2), 0),
	);
	bytes.write("RIFF", 0);
	bytes.writeUInt32LE(bytes.length - 8, 4);
	bytes.write("WAVE", 8);
	let offset = 12;
	for (const [id, data, pad = 0] of chunks) {
		bytes.write(id, offset, 4, "latin1");
		bytes.writeUInt32LE(data.length, offset + 4);
		bytes.set(data, offset + 8);
		offset += 8 + data.length;
		if (data.length % 2) bytes[offset++] = pad;
	}
	return bytes;
}

export function pcmSamples(frames: number, channels = 1, bits = 16) {
	const bytes = Buffer.alloc((frames * channels * bits) / 8);
	for (let i = 0; i < bytes.length; i++) bytes[i] = (i ^ (i >>> 8)) & 0xff;
	return bytes;
}
