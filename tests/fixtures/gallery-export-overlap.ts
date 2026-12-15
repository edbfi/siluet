import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import sharp from "sharp";

const dir = process.env.SILUET_DATA_DIR;
if (dir && process.argv[2] === "--serve") {
	const folder = `${dir}/exports`;
	const probe = `${dir}/copy-at-verify`;
	const observe = () => {
		if (!existsSync(folder) || existsSync(probe)) return;
		const part = readdirSync(folder).find((name) => name.endsWith(".part"));
		if (!part) return;
		const info = statSync(`${folder}/${part}`, { throwIfNoEntry: false });
		if (info) writeFileSync(probe, String(info.size));
	};
	if (process.env.SILUET_SEEDREAM_OVERLAP) {
		// Pause just the first export after one real write. Capture must also sync and
		// reopen its original before decoding, which can outlast an unpaced export.
		const decoded = Promise.withResolvers<void>();
		const { mock } = await import("bun:test");
		const real = { ...fs };
		mock.module("node:fs/promises", () => ({
			...real,
			async open(...args: Parameters<typeof fs.open>) {
				const file = await real.open(...args);
				const path = String(args[0]);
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
		sharp.queue.on("change", observe);
	}
}
