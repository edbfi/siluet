import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import sharp from "sharp";
import { rssCeilingsMiB } from "../../src/lib/server/services/gallery/budgets";
import { qwenWebpMaxSide } from "../../src/lib/shared/image-studio/local-webp";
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
const qwen = process.argv.includes("--qwen");
const modes = qwen ? (["cleaned", "original"] as const) : (["cleaned"] as const);
type Mode = (typeof modes)[number];
const edge = qwen ? qwenWebpMaxSide : 4000;
const head = Bun.spawnSync(["git", "rev-parse", "HEAD"]).stdout.toString().trim();
if (qwen && !/^[0-9a-f]{40}$/.test(head)) throw new Error("Cannot identify the measured head.");

type Measurement = Awaited<ReturnType<typeof measure>>;

async function isolated(scenario: Scenario, paths: string[], mode: Mode) {
	// Keep the fixture encoder's peak RSS out of each fresh harness process.
	const child = Bun.spawn(
		[
			"sh",
			"-c",
			'"$@"; exit $?',
			"sh",
			process.execPath,
			harness,
			scenario,
			"8k",
			...paths,
			...(qwen ? [`--qwen-${mode}`] : []),
		],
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
	const line = `${qwen ? "QWEN" : "BRIA"}-WEBP-BUDGET ${JSON.stringify(record)}`;
	console.log(line);
	if (process.env.GITHUB_STEP_SUMMARY)
		await appendFile(process.env.GITHUB_STEP_SUMMARY, `\n\`\`\`\n${line}\n\`\`\`\n`);
}

const directory = await mkdtemp(join(tmpdir(), "siluet-webp-bounds-"));
sharp.cache(false);
try {
	const cases = [
		["metadata", () => metadataWebp(edge), ["VP8 ", "ALPH"]],
		["lossless", () => nearCapWebp(true, edge), ["VP8L"]],
		["lossy-alpha", () => nearCapWebp(false, edge), ["VP8 ", "ALPH"]],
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
		const evidence = {
			name,
			codec: required,
			width: edge,
			height: edge,
			encodedBytes: file.length,
			metadataBytes: metadata,
		};
		for (const mode of modes) {
			const result = await isolated("prepare", [path], mode);
			await report({ ...evidence, ...(qwen && { head, mode }), ...result });
			if (result.outcomes[0] !== "prepared" || result.stagesMs.cleanup > 30_000)
				throw new Error(`The ${name} fixture missed the preparation deadline.`);
			candidates.push({ ...evidence, path, mode, result });
		}
	}
	if (!process.argv.includes("--prepare-only")) {
		const bounds = await generateGalleryBounds(["png67", "adam7at67"]);
		try {
			const { png67, adam7at67 } = bounds.files;
			const galleryInputs = [png67, adam7at67].map(({ path, width, height, size, sha256 }) => ({
				name: basename(path),
				width,
				height,
				encodedBytes: size,
				sha256,
			}));
			for (const mode of modes) {
				const measured = candidates.filter((candidate) => candidate.mode === mode);
				const peak = ({ result }: (typeof measured)[number]) =>
					qwen ? result.maxRSS.after : result.peakMiB;
				const worstPeak = measured.reduce((a, b) => (peak(a) >= peak(b) ? a : b));
				const worstTime = measured.reduce((a, b) =>
					a.result.stagesMs.cleanup >= b.result.stagesMs.cleanup ? a : b,
				);
				for (const { path, result: _, ...evidence } of new Set([worstPeak, worstTime])) {
					const result = await isolated(
						"combined",
						[png67.path, adam7at67.path, png67.path, path],
						mode,
					);
					const { name } = evidence;
					await report({
						...(qwen ? { ...evidence, head, galleryInputs } : { name }),
						ceilingMiB: ceiling,
						...result,
					});
					if (
						result.peakMiB > ceiling ||
						result.stagesMs.cleanup > 30_000 ||
						(qwen
							? !(result.decodeOverlap && result.decodeOverlap.overlapMs > 0)
							: !result.concurrency?.overlapped) ||
						result.outcomes.join() !== "saved,saved,read,read,read,read,prepared"
					) {
						throw new Error(`The combined ${name} scenario missed the Gallery bounds.`);
					}
				}
			}
		} finally {
			await bounds.remove();
		}
	}
} finally {
	await rm(directory, { recursive: true, force: true });
}
