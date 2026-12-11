// The launcher forks the actual built server. Measure only that child, including native buffers.
import { writeFileSync } from "node:fs";

const destination = process.env.SILUET_TEST_PEAK_RSS;
if (destination && process.argv[2] === "--serve") {
	process.on("exit", () => writeFileSync(destination, String(process.resourceUsage().maxRSS)));
}
