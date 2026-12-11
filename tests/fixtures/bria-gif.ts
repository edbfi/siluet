// Authored GIF87a raster. Two pixels (indices 0 and 1), four palette entries.
const header = Buffer.from("47494638376102000100810000", "hex");
const palette = Buffer.from("0a141e28323c46505a646e78", "hex");
const image = Buffer.from("2c000000000200010000", "hex");
const trailer = Buffer.of(0x3b);
export const gifMarker = "fixture-local-gif-comment";
export const gifFilename = "fixture-private-bria.gif";
const control = Buffer.of(0x21, 0xf9, 4, 5, 0, 0, 1, 0);

export function gifSubBlocks(data: Uint8Array) {
	const blockCount = Math.ceil(data.length / 255);
	const out = Buffer.alloc(data.length + blockCount + 1);
	for (let source = 0, target = 0; source < data.length; ) {
		const part = data.subarray(source, source + 255);
		out[target++] = part.length;
		out.set(part, target);
		target += part.length;
		source += part.length;
	}
	return out;
}

export function gifComment(data: Uint8Array, label = 0xfe) {
	return Buffer.concat([Buffer.of(0x21, label), gifSubBlocks(data)]);
}

export function briaGif({
	extensions = [],
	after = [],
	global = true,
	local = false,
	transparent = false,
	raster = Buffer.of(2, 2, 0x44, 0x0a, 0), // clear, 0, 1, end, zero pad
	aspect = 0,
	left = 0,
	imageWidth = 2,
	extraImage = false,
	interlaced = false,
}: {
	extensions?: Buffer[];
	after?: Buffer[];
	global?: boolean;
	local?: boolean;
	transparent?: boolean;
	raster?: Buffer;
	aspect?: number;
	left?: number;
	imageWidth?: number;
	extraImage?: boolean;
	interlaced?: boolean;
} = {}) {
	const screen = Buffer.from(header);
	const rectangle = Buffer.from(image);
	if (extensions.length || after.length || transparent) screen[4] = "9".charCodeAt(0);
	if (!global) screen[10] = 0;
	screen[12] = aspect;
	rectangle.writeUInt16LE(left, 1);
	rectangle.writeUInt16LE(imageWidth, 5);
	rectangle[9] = (local ? 0x81 : 0) | (interlaced ? 0x40 : 0);
	const frame = [rectangle, ...(local ? [palette] : []), raster];
	return Buffer.concat([
		screen,
		...(global ? [palette] : []),
		...extensions,
		...(transparent ? [control] : []),
		...frame,
		...after,
		...(extraImage ? frame : []),
		trailer,
	]);
}

export const gifForReview = () => ({
	original: briaGif({ extensions: [gifComment(Buffer.from(gifMarker))], transparent: true }),
	cleaned: briaGif({ transparent: true }),
});
