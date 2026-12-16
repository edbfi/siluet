// Calibration has no ceilings yet. Check the recorded data independently of
// the browser assertions so a missing or mislabelled sample cannot pass CI.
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
	const digest = (hash: unknown) => typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash);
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
	const rss = data.browserRSS;
	if (
		!positive(data.serverPeakBytes) ||
		!positive(data.offlinePeakBytes) ||
		![1, 1024].includes(data.unit) ||
		(process.platform === "darwin"
			? rss !== null
			: rss?.intervalMs !== 100 ||
				!positive(rss.samples) ||
				rss.samples < 2 ||
				!positive(rss.peakBytes) ||
				rss.sharedPagesCountedPerProcess !== true)
	)
		throw new Error("Invalid H3 Max memory measurements.");
	const mib = 1024 * 1024;
	const candidate = title.endsWith("on production Save");
	const sizes = [80, 512, 64, candidate ? 512 : 64];
	if (!Array.isArray(data.images) || !Array.isArray(data.videos))
		throw new Error("Missing H3 Max image or video measurements.");
	const files = [...data.images, ...data.videos];
	if (
		data.images.length !== 2 ||
		data.videos.length !== 2 ||
		new Set(files.map((file) => file.sha256)).size !== 4 ||
		files.some(
			(file, i) =>
				file.size !== sizes[i] * mib ||
				!digest(file.sha256) ||
				file.verified !== (i === 0 || i === 2 || (i === 3 && !candidate)) ||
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
		!positive(data.clipBytes) ||
		!digest(data.clipSha256) ||
		data.exportBytes !== 257 * mib ||
		!digest(data.exportSha256) ||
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
