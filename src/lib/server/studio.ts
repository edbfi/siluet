import type { Driver } from "../core/driver";
import { modelKey } from "../core/model";
import { nameIn } from "../core/model-names";
import type { openCatalog } from "./catalog/catalog";
import { createDiagnostics } from "./diagnostics";
import { createEnhancer } from "./enhancer";
import { createDisk, type Disk } from "./files/disk";
import { createGallery } from "./gallery";
import { createGalleryViews } from "./gallery-views";
import { createAct } from "./jobs/actions";
import { createAttachments } from "./jobs/attachments";
import { createKeyRefusals } from "./jobs/key-refusals";
import { createRequests } from "./jobs/requests";
import { createSend } from "./jobs/send";
import { createUploads } from "./jobs/uploads";
import { createViews } from "./jobs/views";
import { createWorker } from "./jobs/worker";
import { createMedia } from "./media/media";
import type { Network } from "./net/network";
import type { OwnerAccess } from "./owner/access";
import { createPreferences, openLockAfter, type PreferenceName } from "./preferences";
import { createProviderKeys } from "./provider-keys";
import { createRepeat } from "./repeat";
import { createRetention } from "./retention";
import type { Storage } from "./storage/storage";

/** Everything that works only while the studio is open, or finishes its jobs. */
export async function openStudio({
	storage,
	access,
	catalog,
	drivers,
	network,
	now = Date.now,
	disk,
	maySubmit = () => true,
	signal,
}: {
	storage: Storage;
	access: OwnerAccess;
	catalog: Awaited<ReturnType<typeof openCatalog>>;
	drivers: readonly Driver[];
	network?: Network;
	now?: () => number;
	disk?: Disk;
	/** False while a job that is sent now could not get its answer in time. `wake` ends the wait. */
	maySubmit?: () => boolean;
	/** Aborts when the studio ends. No new work starts then, and open replies end. */
	signal: AbortSignal;
}) {
	const space = disk ?? createDisk(storage.directory);
	const diagnostics = createDiagnostics(storage, now);
	const preferences = createPreferences(storage);
	const lockAfter = await openLockAfter(storage);
	const providerKeys = createProviderKeys(storage, drivers, diagnostics, {
		signal,
		network,
		now,
	});

	const requests = await createRequests(storage);
	const files = await createGallery({
		storage,
		disk: space,
		diagnostics,
		network,
		now,
		signal,
	});
	const gallery = { ...files, ...createGalleryViews(storage, requests, signal) };
	const attachments = await createAttachments({
		storage,
		disk: space,
		diagnostics,
		now,
		onStored: () => worker.wake(),
		signal,
	});
	const uploads = createUploads({ storage, attachments, diagnostics, network, now, signal });
	const nameOf = (provider: string) => drivers.find(({ id }) => id === provider)?.name ?? provider;
	const refusals = createKeyRefusals();
	const parts = {
		storage,
		gallery,
		drivers,
		nameOf,
		keys: providerKeys,
		refusals,
		requests,
		uploads,
		now,
	};
	const retention = createRetention({ storage, requests, attachments, gallery, now, signal });
	const worker = createWorker({
		...parts,
		retention,
		attachments,
		diagnostics,
		network,
		maySubmit,
		signal,
	});
	const catalogBuiltAt = () => catalog.builtAt;
	const views = createViews({ ...parts, attachments, signal, catalogBuiltAt });
	const repeat = createRepeat({ catalog, drivers, attachments, views });
	const jobs = {
		offer: repeat.offer,
		send: createSend({
			...parts,
			repeat: repeat.request,
			catalogBuiltAt,
			worker,
			findModel: (key) => catalog.models.find((spec) => modelKey(spec) === modelKey(key)),
			modelName: (spec) => nameIn(catalog.models, spec),
		}),
		act: createAct({ ...parts, worker }),
		...views,
	};

	signal.throwIfAborted();
	await worker.start();
	return {
		drivers,
		access,
		diagnostics,
		providerKeys,
		enhancer: createEnhancer(storage, { diagnostics, network, signal, now }),
		preferences: {
			read: preferences.read,
			async set(name: PreferenceName, value: boolean) {
				if (name === "savePrompts") return requests.savePrompts(value);
				await preferences.set(name, value);
				if (name === "cleanImages") attachments.invalidate();
			},
		},
		lockAfter,
		retention,
		/** How many jobs have a saved prompt, or a message left that may quote one. */
		savedPrompts: requests.count,
		catalog,
		media: createMedia(gallery, access, { shutdown: signal }),
		jobs,
		attachments,
		gallery,
		/** Do everything that jobs have due at the current time. */
		settled: worker.settled,
		wake: worker.wake,
		isFinishingFiles: worker.isFinishingFiles,
		pauseSubmissions: worker.pauseSubmissions,
		/** After `signal`: finish what is running. A submission may wait this long for its reply. */
		close: worker.close,
	};
}
export type Studio = Awaited<ReturnType<typeof openStudio>>;
