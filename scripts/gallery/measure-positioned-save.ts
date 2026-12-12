import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { appendFile, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { galleryStagingStore, imageStagingLimit } from "../../src/lib/server/db/gallery-staging";
import { providerStore } from "../../src/lib/server/db/provider-store";
import { openRuntimeInstallation } from "../../src/lib/server/db/runtime-installation";
import { createAutoSave } from "../../src/lib/server/services/gallery/auto-save";
import { createGallery } from "../../src/lib/server/services/gallery/gallery";
import { positionedContract } from "../../src/lib/server/services/queue/positioned-contract";
import { standardProfile } from "../../src/lib/shared/gallery/limits";
import {
	layerMetadataBytes,
	poyoLayerKey,
	qualifiedLayerMembers,
} from "../../src/lib/shared/gallery/positioned-layers";
import { generateGalleryBounds, padPng } from "../../tests/fixtures/gallery-bounds";
import { createOwnerDirectory } from "../../tests/fixtures/owner-directory";

import { calibrateGalleryRss } from "./measure-save";

// Encoding and measuring each run in a separate process. The launcher allocates neither buffer.
const [mode, destination] = Bun.argv.slice(2);
if (mode === "--make" && destination) {
	const fixture = await generateGalleryBounds(["png20"]);
	try {
		await writeFile(
			destination,
			padPng(await readFile(fixture.files.png20.path), standardProfile.bytes),
			{ mode: 0o600 },
		);
	} finally {
		await fixture.remove();
	}
} else if (mode === "--measure" && destination) {
	await measure(destination);
} else if (!mode) {
	const directory = await createOwnerDirectory("siluet-positioned-fixture-");
	try {
		const path = join(directory, "positioned-max.png");
		for (const stage of ["--make", "--measure"]) {
			const child = Bun.spawn([process.execPath, import.meta.path, stage, path], {
				stdout: "inherit",
				stderr: "inherit",
			});
			const status = await child.exited;
			if (status) {
				process.exitCode = status;
				break;
			}
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
} else throw new Error("Invalid positioned Save measurement arguments.");

async function measure(path: string) {
	const calibration = calibrateGalleryRss();
	Bun.gc(true);
	const directory = await createOwnerDirectory("siluet-positioned-measure-");
	const installation = await openRuntimeInstallation(directory);
	const fixture = Bun.file(path);
	const expectedDigest = createHash("sha256");
	for await (const chunk of fixture.stream()) expectedDigest.update(chunk);
	const digest = expectedDigest.digest("hex");
	const count = qualifiedLayerMembers;
	const contract = JSON.stringify(positionedContract(count, "image/png", true));
	const staging = galleryStagingStore(installation);
	const media = createGallery(installation);
	const signal = new AbortController().signal;
	const url = (job: string, index: number) => `https://93.184.216.34/${job}/${index}.png`;
	const entry = (job: string, index: number) => ({
		index,
		url: url(job, index),
		box: index ? ([500, 300, 4500, 3700] as const) : null,
		width: 5000,
		height: 4000,
		format: "png",
		contentType: "image/png",
		size: fixture.size,
		...(index && {
			name: `Fixture layer ${index}`,
			ocr: { text: "Positioned fixture", lines: [] },
		}),
	});
	const charge = count * standardProfile.bytes + layerMetadataBytes;
	const ids = ["original", "normal", "repeated"] as const;
	let now = Date.now();
	let failures = 0;
	let peakFiles = 0;
	let peakCharge = 0;
	let repeatedFetches = 0;
	const started = performance.now();
	const saves = createAutoSave(installation, {
		now: () => now,
		backoff: [5, 5],
		readability: async () => () => true,
		readForSave: async (id) => ({
			kind: "delivered",
			delivery: { layers: Array.from({ length: count }, (_, index) => entry(id, index)) },
		}),
		transport: {
			async resolve() {
				throw new Error("Measurement uses a public IP literal.");
			},
			async request(target) {
				if (target.pathname.startsWith("/repeated/")) {
					repeatedFetches++;
					if (target.pathname.endsWith(`/${count - 1}.png`) && ++failures <= 2)
						return new Response(null, { status: 503 });
				}
				return new Response(fixture.stream(), {
					headers: { "content-length": String(fixture.size), "content-type": "image/png" },
				});
			},
		},
	});
	const seed = (id: string) =>
		installation.use((db) =>
			db.run(sql`INSERT INTO image_job
		(id,binding,provider,revision,quote,state,model,operation,created_at,save_due,contract,task_id,expires_at)
		VALUES (${id},${id},'poyo',1,'{}','completed',${poyoLayerKey.model},${poyoLayerKey.operation},${now},${now},${contract},${id},${now + 86_400_000})`),
		);
	const held: NonNullable<Awaited<ReturnType<typeof media.openImage>>>[] = [];
	let sampling = false;
	const sampler = setInterval(async () => {
		if (sampling) return;
		sampling = true;
		try {
			let size = 0;
			for (const name of readdirSync(directory)) {
				if (!name.startsWith("gallery-layer-") || name.includes(originalHash)) continue;
				try {
					size += statSync(join(directory, name)).size;
				} catch {}
			}
			peakFiles = Math.max(peakFiles, size);
			peakCharge = Math.max(
				peakCharge,
				(await staging.charged()).reduce((sum, row) => sum + row.bytes, 0),
			);
		} finally {
			sampling = false;
		}
	}, 15);
	const originalHash = createHash("sha256").update(ids[0]).digest("hex");
	try {
		await providerStore(installation).save("poyo", "fixture-layer-key", now, false, 0);
		await seed(ids[0]);
		saves.start();
		await saves.idle();
		for (const at of [1, count]) {
			const image = await media.openImage(ids[0], signal, at);
			if (!image?.bytes || createHash("sha256").update(image.bytes).digest("hex") !== digest)
				throw new Error("The prepared maximum Gallery result cannot be reopened.");
			held.push(image);
		}
		await seed(ids[1]);
		await seed(ids[2]);
		for (let retry = 0; retry < 3; retry++) {
			saves.recheck();
			await saves.idle();
			now += 8;
		}
		for (const id of ids) {
			const item = await media.get(id);
			if (!item?.available || item.layerCount !== count - 1)
				throw new Error(`The maximum fixture ${id} did not publish.`);
		}
		if (
			failures !== 3 ||
			repeatedFetches !== 3 * count ||
			peakCharge !== 2 * charge ||
			peakCharge > imageStagingLimit ||
			peakFiles > 2 * charge ||
			(await staging.charged()).length
		)
			throw new Error(
				"The concurrent layer reservations or complete retries did not match their bounds.",
			);
		const report = `POSITIONED-SAVE ${JSON.stringify({
			platform: process.platform,
			arch: process.arch,
			bun: Bun.version,
			members: count,
			calibration,
			maximumFileBytes: fixture.size,
			peakRssBytes: process.resourceUsage().maxRSS * calibration.unit,
			peakLayerFilesBytes: peakFiles,
			peakReservationBytes: peakCharge,
			repeatedFetches,
			elapsedMs: Math.round(performance.now() - started),
			digest,
		})}`;
		console.log(report);
		if (process.env.GITHUB_STEP_SUMMARY)
			await appendFile(process.env.GITHUB_STEP_SUMMARY, `\n\`${report}\`\n`);
	} finally {
		clearInterval(sampler);
		for (const image of held) image.release();
		await saves.close();
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
}
