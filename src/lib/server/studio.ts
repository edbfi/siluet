import type { Driver } from "../core/driver";
import { modelKey } from "../core/model";
import { nameIn } from "../core/model-names";
import type { openCatalog } from "./catalog/catalog";
import { createDiagnostics } from "./diagnostics";
import { createEnhancer } from "./enhancer";
import { createDisk, type Disk } from "./files/disk";
import { createGallery } from "./gallery";
import { createAct } from "./jobs/actions";
import { createAttachments } from "./jobs/attachments";
import { createRequests } from "./jobs/requests";
import { createSend } from "./jobs/send";
import { createUploads } from "./jobs/uploads";
import { createViews } from "./jobs/views";
import { createWorker } from "./jobs/worker";
import { createMedia } from "./media/media";
import type { Network } from "./net/network";
import type { OwnerAccess } from "./owner/access";
import { createPreferences, type PreferenceName } from "./preferences";
import { createProviderKeys } from "./provider-keys";
import type { Storage } from "./storage/storage";

/** Everything that works only while the studio is open. */
export async function openStudio({
	storage,
	access,
	catalog,
	drivers,
	network,
	now = Date.now,
	disk,
}: {
	storage: Storage;
	access: OwnerAccess;
	catalog: Awaited<ReturnType<typeof openCatalog>>;
	drivers: readonly Driver[];
	network?: Network;
	now?: () => number;
	disk?: Disk;
}) {
	const shutdown = new AbortController();
	const { signal } = shutdown;
	const space = disk ?? createDisk(storage.directory);
	const diagnostics = createDiagnostics(storage, now);
	const preferences = createPreferences(storage);
	const providerKeys = createProviderKeys(storage, drivers, diagnostics, {
		signal,
		network,
		now,
	});

	const requests = await createRequests(storage);
	const gallery = await createGallery({
		storage,
		disk: space,
		diagnostics,
		requests,
		network,
		now,
	});
	const attachments = await createAttachments({
		storage,
		disk: space,
		diagnostics,
		now,
		onStored: () => worker.wake(),
	});
	const uploads = createUploads({ storage, attachments, diagnostics, network, now, signal });
	const nameOf = (provider: string) => drivers.find(({ id }) => id === provider)?.name ?? provider;
	const parts = { storage, drivers, nameOf, keys: providerKeys, requests, uploads, now };
	const worker = createWorker({ ...parts, attachments, gallery, diagnostics, network, signal });
	const jobs = {
		send: createSend({
			...parts,
			worker,
			findModel: (key) => catalog.models.find((spec) => modelKey(spec) === modelKey(key)),
			modelName: (spec) => nameIn(catalog.models, spec),
		}),
		act: createAct({ ...parts, worker }),
		...createViews({ ...parts, catalogBuiltAt: () => catalog.builtAt }),
	};

	await worker.start();
	return {
		drivers,
		access,
		diagnostics,
		providerKeys,
		enhancer: createEnhancer(storage, { diagnostics, network, signal, now }),
		preferences: {
			read: preferences.read,
			set: (name: PreferenceName, value: boolean) =>
				name === "savePrompts" ? requests.savePrompts(value) : preferences.set(name, value),
		},
		/** How many jobs have a saved prompt, or a message left that may quote one. */
		savedPrompts: requests.count,
		catalog,
		media: createMedia(gallery, access, { shutdown: signal }),
		jobs,
		attachments,
		gallery,
		/** Do everything that jobs have due at the current time. */
		settled: worker.settled,
		/** End open requests at once, so the server can finish them and stop. */
		stop: () => shutdown.abort(),
		/** Finish what is running. A submission may wait this long for its reply. */
		async close(replyMs: number) {
			shutdown.abort();
			await worker.close(replyMs);
		},
	};
}
export type Studio = Awaited<ReturnType<typeof openStudio>>;
