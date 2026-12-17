import { statSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { basename } from "node:path";

// A paused client alone cannot tell whether the server already closed its file.
// Snapshot actual read offsets at the first successful export write.
const directory = process.env.SILUET_DATA_DIR;
const video = process.env.SILUET_WIDE_ORIGINAL;
if (directory && video && process.argv[2] === "--serve") {
	const { mock } = await import("bun:test");
	const original = { ...fs };
	const offsets = new Map<fs.FileHandle, number>();
	mock.module("node:fs/promises", () => ({
		...original,
		async open(...args: Parameters<typeof fs.open>) {
			const file = await original.open(...args);
			const path = String(args[0]);
			if (basename(path) === video) {
				offsets.set(file, 0);
				file.read = new Proxy(file.read, {
					async apply(target, handle, args) {
						const result = await Reflect.apply(target, handle, args);
						if (offsets.has(file)) offsets.set(file, args[3] + result.bytesRead);
						return result;
					},
				});
				const close = file.close.bind(file);
				file.close = async () => {
					const offset = offsets.get(file);
					offsets.delete(file);
					await close();
					if (offset && offset < statSync(path).size && file.fd === -1) {
						writeFileSync(`${directory}/wide-cancelled`, String(offset));
					}
				};
			}
			if (path.startsWith(`${directory}/exports/`) && path.endsWith(".part")) {
				const write = file.writeFile.bind(file);
				file.writeFile = async (...data) => {
					await write(...data);
					file.writeFile = write;
					const sample = { overlapBytes: statSync(path).size, offsets: [...offsets.values()] };
					writeFileSync(`${directory}/wide-overlap`, JSON.stringify(sample));
				};
			}
			return file;
		},
	}));
}
