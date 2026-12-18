import { createHash } from "node:crypto";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import type { RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import { createPoyoImage } from "../../providers/poyo/image";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import type { StageScope } from "../media-staging/stages";
import type { DerivedRows } from "../queue/derived";
import { createSubmissionQueue } from "../queue/submission";
import { fileDispatcher } from "./dispatch";
import { createFileQueue } from "./queue";
import { openTestStages } from "./stages.fixture";
import type { Sleep, Upload } from "./upload-attempts";

export async function openReferenceRuntime(
	installation: RuntimeInstallation,
	{
		rows,
		feeds = {},
		fetch,
		transport,
		now,
		sleep,
		upload,
	}: {
		rows: DerivedRows;
		feeds?: PricingFeeds;
		fetch: CheckFetch;
		transport: Transport;
		now: () => number;
		sleep?: Sleep;
		upload: Upload;
	},
) {
	const store = providerStore(installation);
	const stages = await openTestStages(installation);
	const jobs = createJobTracking(installation, store, {
		fetch,
		now,
		random: () => 0,
		scheduleRead: () => () => {},
		onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
	});
	const autoSave = createAutoSave(installation, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now,
		transport,
	});
	const gallery = createGallery(installation);
	const queue = await createSubmissionQueue(
		installation,
		store.credential,
		jobs,
		async () => feeds,
		now,
		undefined,
		undefined,
		{ rows },
	);
	const files = await createFileQueue(
		installation,
		"runtime",
		stages,
		store.credential,
		fileDispatcher(installation, "runtime", jobs.schedule, {
			now,
			sleep,
			pin: async () => fetch,
			balance: async () => "10",
			upload,
			edit: (_provider, saved, request) => createPoyoImage(fetch).submit(saved, request),
		}),
		{ loadFeeds: async () => feeds, now, rows },
	);
	await gallery.recover();
	await saveIntentStore(installation).recoverCrashed(now());
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		autoSave,
		queue,
		files,
		stages,
		async close() {
			await files.close();
			await jobs.close();
			await autoSave.close();
		},
	};
}

const inFlight = new Set(["claimed", "uploading", "uploaded", "editing"]);
/** The job once its file dispatch has stopped or sent. */
export async function dispatched(installation: RuntimeInstallation, id: string) {
	for (let wait = 0; wait < 400; wait++) {
		const job = await imageJobStore(installation).get(id);
		if (job && !inFlight.has(job.file_phase ?? "")) return job;
		await Bun.sleep(5);
	}
	throw new Error("The file dispatch did not settle.");
}

/** Each file slot staged in its own draft, as the composer stages them. */
export async function stageReferences(
	stages: Awaited<ReturnType<typeof openTestStages>>,
	scope: StageScope,
	positions: readonly number[],
	shape = { width: 1, height: 1 },
) {
	const staged = new Map<number, StageDescriptor>();
	for (const position of positions) {
		const bytes = new Uint8Array([...referencePng.subarray(0, 64), position]);
		staged.set(
			position,
			await stages.put(
				{ ...scope, draft: crypto.randomUUID() },
				{
					bytes,
					digest: createHash("sha256").update(bytes).digest("hex"),
					size: bytes.length,
					mime: "image/png",
					transform: "none",
					revision: 0,
					rotated: false,
					...shape,
				},
			),
		);
	}
	return staged;
}
