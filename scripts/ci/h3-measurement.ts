import figures from "../gallery/h3-figures.json";
import { checkH3Memory } from "../gallery/h3-memory";

// Check the recorded data independently of the browser assertions.
export function checkH3Measurement(
	output: { text?: string }[],
	title: string,
	engine: string,
	archiveTree: string,
	commit = process.env.GITHUB_SHA,
) {
	const prefix = "h3-mixed ";
	const lines = output
		.map(({ text }) => text ?? "")
		.join("")
		.split("\n")
		.filter((line) => line.startsWith(prefix));
	if (lines.length !== 1) throw new Error(`Expected one ${engine} measurement for ${title}.`);
	const data = JSON.parse(lines[0].slice(prefix.length));
	const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
	if (
		data.journey !== title ||
		data.browserName !== engine ||
		data.platform !== process.platform ||
		data.arch !== process.arch ||
		(commit && data.commit !== commit) ||
		data.tree !== archiveTree ||
		!/^[0-9a-f]{40}$/.test(data.tree) ||
		![data.browserVersion, data.bun, data.playwright, data.turso, data.sharp, data.vips].every(
			(version) => typeof version === "string" && version.length > 0,
		)
	)
		throw new Error("H3 Max measurement source or versions do not match.");
	if (![1, 1024].includes(data.unit)) throw new Error("Invalid H3 Max RSS unit.");
	const workload = title === figures.production.journey ? "production" : "ordinary";
	const baseline = figures[workload];
	if (title !== baseline.journey) throw new Error("Unknown H3 Max journey.");
	checkH3Memory(workload, data);
	const fixtures = [...baseline.images, ...baseline.videos];
	if (!Array.isArray(data.images) || !Array.isArray(data.videos))
		throw new Error("Missing H3 Max image or video measurements.");
	const files = [...data.images, ...data.videos];
	if (
		data.images.length !== 2 ||
		data.videos.length !== 2 ||
		files.some(
			(file, i) =>
				file?.size !== fixtures[i].size ||
				file.sha256 !== fixtures[i].sha256 ||
				file.verified !== fixtures[i].verified ||
				file.unknownLength !== true ||
				// Allow 0.5 ms for the rounded workload and 0.0005 ms for each interval.
				file.waitMs + file.transferMs > data.mixedMs + 0.501 ||
				![file.waitMs, file.transferMs].every((ms) => Number.isFinite(ms) && ms > 0),
		) ||
		!Array.isArray(data.heldBytes) ||
		data.heldBytes.length !== 3 ||
		data.heldBytes.some((bytes: number, i: number) => !positive(bytes) || bytes >= files[i].size) ||
		!Array.isArray(data.imagesAtD6) ||
		data.imagesAtD6.length !== 2 ||
		data.imagesAtD6.some((bytes: number, i: number) => bytes !== data.heldBytes[i]) ||
		data.clipBytes !== figures.clipBytes ||
		data.clipSha256 !== figures.clipSha256 ||
		data.exportBytes !== figures.exportBytes ||
		data.exportSha256 !== figures.exportSha256 ||
		!positive(data.readAtPreview) ||
		data.readAtPreview > 64 * 1024 ||
		data.originalBytes !== data.exportBytes ||
		!positive(data.exportAtD6) ||
		data.exportAtD6 >= data.exportBytes ||
		data.exportAtVerify !== data.exportAtD6 ||
		data.exportMs > data.mixedMs ||
		![data.exportMs, data.mixedMs, data.offlineMs].every(positive)
	)
		throw new Error("Invalid H3 Max fixture, overlap or timing measurements.");
}
