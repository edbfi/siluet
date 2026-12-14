// The mixed journey starts the export only after decoding the tile. The next sharp
// operation is the second Save's pixel verification. Observe the real copy in flight.
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import sharp from "sharp";

const dir = process.env.SILUET_DATA_DIR;
if (dir && process.argv[2] === "--serve") {
	// A worker can take the job before sharp reports the queue length.
	sharp.queue.on("change", () => {
		const folder = `${dir}/exports`;
		if (!existsSync(folder) || existsSync(`${dir}/copy-at-verify`)) return;
		const part = readdirSync(folder).find((name) => name.endsWith(".part"));
		if (!part) return;
		const info = statSync(`${folder}/${part}`, { throwIfNoEntry: false });
		if (info) writeFileSync(`${dir}/copy-at-verify`, String(info.size));
	});
}
