import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/** Where this studio keeps everything. The development server has a directory of its own. */
export function dataDirectory(dev = false) {
	const base = process.env.XDG_DATA_HOME;
	return (
		process.env.SILUET_DATA_DIR ??
		join(
			base && isAbsolute(base) ? base : join(homedir(), ".local", "share"),
			dev ? "siluet-dev" : "siluet",
		)
	);
}
