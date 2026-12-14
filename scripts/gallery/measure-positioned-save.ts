import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { appendFile, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { positionedHeader } from "../../src/lib/server/db/gallery-positioned";
import { galleryStagingStore, imageStagingLimit } from "../../src/lib/server/db/gallery-staging";
import { providerStore } from "../../src/lib/server/db/provider-store";
import { openRuntimeInstallation } from "../../src/lib/server/db/runtime-installation";
import { readPoyoStatus } from "../../src/lib/server/providers/poyo/status";
import { createAutoSave } from "../../src/lib/server/services/gallery/auto-save";
import { createGallery } from "../../src/lib/server/services/gallery/gallery";
import { positionedContract } from "../../src/lib/server/services/queue/positioned-contract";
import { standardProfile } from "../../src/lib/shared/gallery/limits";
import {
	poyoLayerKey,
	qualifiedLayerMembers,
} from "../../src/lib/shared/gallery/positioned-layers";
import { generateGalleryBounds, padPng } from "../../tests/fixtures/gallery-bounds";
import { chunkedLayerStatus, maximumLayerStatus } from "../../tests/fixtures/maximum-layer-status";
import { createOwnerDirectory } from "../../tests/fixtures/owner-directory";

import { calibrateGalleryRss } from "./measure-save";
import { checkPositionedMeasurement, positionedBudgetBytes } from "./positioned-budget";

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
	const contract = positionedContract(count, "image/png", true);
	const { statusBytes } = contract.save.limits;
	if (statusBytes !== 512 * 1024) throw new Error("Expected the Layerize OCR status limit.");
	const staging = galleryStagingStore(installation);
	const media = createGallery(installation);
	const signal = new AbortController().signal;
	// Match the task ID length of the calibrated status fixture across all three jobs.
	const taskId = (id: string) => id.padEnd("fixture-positioned-task".length, "-");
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
		readForSave: async (id) => {
			const json = maximumLayerStatus(taskId(id), id);
			const observation = await readPoyoStatus(
				async () => chunkedLayerStatus(json, statusBytes),
				"fixture-layer-key",
				taskId(id),
				contract.save,
			);
			if (observation.kind !== "observed" || observation.positionedLayers?.length !== count)
				throw new Error("The maximum positioned status did not parse.");
			return { kind: "delivered", delivery: { layers: observation.positionedLayers } };
		},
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
		VALUES (${id},${id},'poyo',1,'{}','completed',${poyoLayerKey.model},${poyoLayerKey.operation},${now},${now},${JSON.stringify(contract)},${taskId(id)},${now + 86_400_000})`),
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
		const metadataBytes = 228_181;
		for (const id of ids) {
			const item = await media.get(id);
			if (!item?.available || item.layerCount !== count - 1)
				throw new Error(`The maximum fixture ${id} did not publish.`);
			const header = await installation.use((db) => positionedHeader(db, id));
			if (
				header?.metadata_size !== metadataBytes ||
				item.layers?.length !== count ||
				item.layers.some(
					({ omitted, ocr }, index) => omitted || (index > 0 && ocr?.lines.length !== 32),
				)
			)
				throw new Error(`The maximum fixture ${id} lost OCR data.`);
		}
		if (failures !== 3 || peakCharge > imageStagingLimit || (await staging.charged()).length)
			throw new Error(
				"The concurrent layer reservations or complete retries did not match their bounds.",
			);
		const result = {
			commit: process.env.GITHUB_SHA ?? null,
			budgetBytes: positionedBudgetBytes,
			platform: process.platform,
			arch: process.arch,
			bun: Bun.version,
			members: count,
			statusBytes,
			metadataBytes,
			calibration,
			maximumFileBytes: fixture.size,
			peakRssBytes: process.resourceUsage().maxRSS * calibration.unit,
			peakLayerFilesBytes: peakFiles,
			peakReservationBytes: peakCharge,
			repeatedFetches,
			elapsedMs: Math.round(performance.now() - started),
			digest,
		};
		const report = `POSITIONED-SAVE ${JSON.stringify(result)}`;
		console.log(report);
		if (process.env.GITHUB_STEP_SUMMARY)
			await appendFile(process.env.GITHUB_STEP_SUMMARY, `\n\`${report}\`\n`);
		checkPositionedMeasurement(result);
	} finally {
		clearInterval(sampler);
		for (const image of held) image.release();
		await saves.close();
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
}
