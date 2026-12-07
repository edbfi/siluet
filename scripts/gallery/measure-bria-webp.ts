import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { rssCeilingsMiB } from "../../src/lib/server/services/gallery/budgets";
import { maxLocalWebpBytes } from "../../src/lib/shared/media-staging/limits";
import {
	metadataWebp,
	nearCapWebp,
	nearEncodedBytes,
	nearMetadataBytes,
} from "../../tests/fixtures/bria-webp-bounds";
import { generateGalleryBounds } from "../../tests/fixtures/gallery-bounds";
import { webpChunks } from "../../tests/fixtures/webp";
import type { measure, Scenario } from "./measure-save";

const harness = join(import.meta.dir, "measure-save.ts");
const ceiling = rssCeilingsMiB.combined;
type Measurement = Awaited<ReturnType<typeof measure>>;

async function isolated(scenario: Scenario, paths: string[]) {
	// Keep the fixture encoder's peak RSS out of each fresh harness process.
	const child = Bun.spawn(
		["sh", "-c", '"$@"; exit $?', "sh", process.execPath, harness, scenario, "8k", ...paths],
		{
			stdout: "pipe",
			stderr: "inherit",
		},
	);
	const line = await new Response(child.stdout).text();
	if ((await child.exited) !== 0 || !line.startsWith("GALLERY-BUDGET ")) {
		throw new Error(`The ${scenario} scenario failed.`);
	}
	return JSON.parse(line.slice("GALLERY-BUDGET ".length)) as Measurement;
}

async function report(record: unknown) {
	const line = `BRIA-WEBP-BUDGET ${JSON.stringify(record)}`;
	console.log(line);
	if (process.env.GITHUB_STEP_SUMMARY)
		await appendFile(process.env.GITHUB_STEP_SUMMARY, `\n\`\`\`\n${line}\n\`\`\`\n`);
}

const directory = await mkdtemp(join(tmpdir(), "siluet-bria-webp-bounds-"));
sharp.cache(false);
try {
	const cases = [
		["metadata", metadataWebp, ["VP8 ", "ALPH"]],
		["lossless", () => nearCapWebp(true), ["VP8L"]],
		["lossy-alpha", () => nearCapWebp(false), ["VP8 ", "ALPH"]],
	] as const;
	const candidates = [];
	for (const [name, author, required] of cases) {
		const file = await author();
		const chunks = webpChunks(file);
		const metadata = chunks
			.filter(({ type }) => ["EXIF", "XMP ", "ICCP", "C2PA"].includes(type))
			.reduce((total, { data }) => total + data.length, 0);
		const path = join(directory, name);
		if (
			!required.every((tag) => chunks.some(({ type }) => type === tag)) ||
			file.length > maxLocalWebpBytes ||
			(name === "metadata" ? metadata !== nearMetadataBytes : file.length < nearEncodedBytes)
		) {
			throw new Error(`The ${name} fixture misses its profile or size target.`);
		}
		await Bun.write(path, file);
		const result = await isolated("prepare", [path]);
		await report({
			name,
			codec: required,
			width: 4000,
			height: 4000,
			encodedBytes: file.length,
			metadataBytes: metadata,
			...result,
		});
		if (result.outcomes[0] !== "prepared" || result.stagesMs.cleanup > 30_000) {
			throw new Error(`The ${name} fixture missed the preparation deadline.`);
		}
		candidates.push({ name, path, result });
	}
	if (!process.argv.includes("--prepare-only")) {
		const worstPeak = candidates.reduce((a, b) => (a.result.peakMiB >= b.result.peakMiB ? a : b));
		const worstTime = candidates.reduce((a, b) =>
			a.result.stagesMs.cleanup >= b.result.stagesMs.cleanup ? a : b,
		);
		const bounds = await generateGalleryBounds(["png67", "adam7at67"]);
		try {
			const { png67, adam7at67 } = bounds.files;
			for (const { name, path } of new Set([worstPeak, worstTime])) {
				const result = await isolated("combined", [png67.path, adam7at67.path, png67.path, path]);
				await report({ name, ceilingMiB: ceiling, ...result });
				if (
					result.peakMiB > ceiling ||
					result.stagesMs.cleanup > 30_000 ||
					!result.concurrency?.overlapped ||
					result.outcomes.join() !== "saved,saved,read,read,read,read,prepared"
				) {
					throw new Error(`The combined ${name} scenario missed the Gallery bounds.`);
				}
			}
		} finally {
			await bounds.remove();
		}
	}
} finally {
	await rm(directory, { recursive: true, force: true });
}
