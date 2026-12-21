import { createHash } from "node:crypto";
import { existsSync, fstatSync, readdirSync, statSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import sharp from "sharp";

const dir = process.env.SILUET_DATA_DIR;
if (dir && process.argv[2] === "--serve") {
	const folder = `${dir}/exports`;
	const probe = `${dir}/copy-at-verify`;
	const pair = process.env.SILUET_PAIR_MIXED === "1";
	let held: fs.FileHandle | undefined;
	const observe = (target = probe) => {
		if (!existsSync(folder) || existsSync(target)) return;
		if (pair) {
			// Bind all four observations to the descriptor paused at its first write.
			if (held) writeFileSync(target, String(fstatSync(held.fd).size));
			return;
		}
		const part = readdirSync(folder).find((name) => name.endsWith(".part"));
		if (!part) return;
		const info = statSync(`${folder}/${part}`, { throwIfNoEntry: false });
		if (info) writeFileSync(target, String(info.size));
	};
	if (pair || process.env.SILUET_SEEDREAM_OVERLAP) {
		// Pause just the first export after one real write. Capture must also sync and
		// reopen its original before decoding, which can outlast an unpaced export.
		const decoded = Promise.withResolvers<void>();
		const { mock } = await import("bun:test");
		const real = { ...fs };
		const h3 = process.env.SILUET_H3_OVERLAP;
		const videoProbe = `${dir}/copy-at-d6`;
		const offset = Number(process.env.SILUET_H3_PADDING_OFFSET);
		// D6 reads a 32-byte header at the fixture’s exact free-box offset. Whole-file
		// hashing, browser ranges and the second clip cannot satisfy this probe.
		const header = h3 && Buffer.from(h3, "hex");
		mock.module("node:fs/promises", () => ({
			...real,
			async open(...args: Parameters<typeof fs.open>) {
				const file = await real.open(...args);
				const path = String(args[0]);
				if (
					(pair || process.env.SILUET_WIDE_MIXED) &&
					path.startsWith(`${dir}/capture-`) &&
					path.endsWith(".part") &&
					args[1] === "wx"
				) {
					const sync = file.sync.bind(file);
					file.sync = async () => {
						await sync();
						if ((await file.stat()).size !== 512 * 1024 * 1024) return;
						// Wide keeps the image one chunk short. Both pair captures sync
						// during export, so identify each by its own file signature.
						if (!pair) return observe(`${dir}/copy-at-capture-sync`);
						const prefix = Buffer.from(await Bun.file(path).slice(0, 8).arrayBuffer());
						if (prefix.readUInt32BE() === 0xffd8fffe) observe(`${dir}/copy-at-jpeg-sync`);
						else if (prefix.toString("latin1", 4) === "ftyp") observe(`${dir}/copy-at-video-sync`);
					};
				}
				if (header && path.startsWith(`${dir}/`) && !existsSync(videoProbe)) {
					file.read = new Proxy(file.read, {
						async apply(target, handle, args) {
							const result = await Reflect.apply(target, handle, args);
							const [buffer, start, length, at] = args;
							if (
								at === offset &&
								start === 0 &&
								length === 32 &&
								result.bytesRead === 32 &&
								Buffer.isBuffer(buffer) &&
								buffer.equals(header)
							) {
								observe(videoProbe);
								// Don't let the fixture finish either image until the verifier
								// has returned and Save closes this same descriptor.
								const close = file.close.bind(file);
								file.close = async () => {
									await close();
									writeFileSync(`${dir}/d6-closed`, "1");
								};
							}
							return result;
						},
					});
				}
				if (path.startsWith(`${folder}/`) && path.endsWith(".part") && !existsSync(probe)) {
					const write = file.writeFile.bind(file);
					file.writeFile = async (...data) => {
						await write(...data);
						file.writeFile = write;
						if (held) return;
						if (pair) held = file;
						const timeout = setTimeout(
							() => decoded.reject(new Error("Missing overlap with Save decoding.")),
							pair ? 30_000 : 15_000,
						);
						try {
							await decoded.promise;
						} finally {
							held = undefined;
							clearTimeout(timeout);
						}
					};
				}
				return file;
			},
		}));
		// verifyImage extracts a raw channel. Poster and thumbnail pipelines output
		// WebP. Header reads cannot satisfy this probe either.
		const prototype = Object.getPrototypeOf(sharp());
		prototype.toBuffer = new Proxy(prototype.toBuffer, {
			apply(target, image, args) {
				const result = Reflect.apply(target, image, args);
				if (image.options.formatOut !== "raw" || !(result instanceof Promise)) return result;
				return result.then((pixels: Buffer) => {
					if (
						pair &&
						(!held ||
							!Buffer.isBuffer(pixels) ||
							pixels.length !== 20_000_000 ||
							createHash("sha256").update(pixels).digest("hex") !==
								process.env.SILUET_PAIR_CHANNEL_SHA256)
					)
						return pixels;
					observe();
					decoded.resolve();
					return pixels;
				});
			},
		});
	} else {
		// G13b finishes the tile before export and defers the poster until this probe.
		sharp.queue.on("change", () => observe());
	}
}
