import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import sharp from "sharp";

const dir = process.env.SILUET_DATA_DIR;
if (dir && process.argv[2] === "--serve") {
	const folder = `${dir}/exports`;
	const probe = `${dir}/copy-at-verify`;
	const observe = (target = probe) => {
		if (!existsSync(folder) || existsSync(target)) return;
		const part = readdirSync(folder).find((name) => name.endsWith(".part"));
		if (!part) return;
		const info = statSync(`${folder}/${part}`, { throwIfNoEntry: false });
		if (info) writeFileSync(target, String(info.size));
	};
	if (process.env.SILUET_SEEDREAM_OVERLAP) {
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
					process.env.SILUET_WIDE_MIXED &&
					path.startsWith(`${dir}/capture-`) &&
					path.endsWith(".part") &&
					args[1] === "wx"
				) {
					// The 512 MiB image remains one chunk short through this probe.
					const sync = file.sync.bind(file);
					file.sync = async () => {
						await sync();
						if ((await file.stat()).size === 512 * 1024 * 1024)
							observe(`${dir}/copy-at-capture-sync`);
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
						const timeout = setTimeout(
							() => decoded.reject(new Error("Missing overlap with Save decoding.")),
							15_000,
						);
						try {
							await decoded.promise;
						} finally {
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
