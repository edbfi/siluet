import { join } from "node:path";
import type { Driver } from "../core/driver";
import { modelKey } from "../core/model";
import { nameIn } from "../core/model-names";
import { openCatalog, type Refreshed } from "./catalog/catalog";
import { fileLimit } from "./catalog/check";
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
import { createProviderFetch } from "./net/provider-fetch";
import { claimMs, createOwnerAccess } from "./owner/access";
import { createBrowserSessions } from "./owner/browser-session";
import { createChallenges } from "./owner/challenges";
import { createPreferences, type PreferenceName } from "./preferences";
import { createProviderKeys } from "./provider-keys";
import { checkout } from "./storage/private-directory";
import { openStorage } from "./storage/storage";

/** The model list is built once a day. */
const refreshMs = 24 * 60 * 60_000;

const catalogEvents: Record<Refreshed["result"], { level: "info" | "warning"; message: string }> = {
	updated: { level: "info", message: "Siluet has a newer model list." },
	unchanged: { level: "info", message: "The model list is up to date." },
	"needs-update": { level: "warning", message: "The newest model list needs a newer Siluet." },
	failed: { level: "warning", message: "Siluet could not check for a newer model list." },
};

/** Open everything the studio needs from one data directory. */
export async function openStudio({
	directory,
	origin,
	drivers,
	bundled = join(checkout, "catalog"),
	network,
	now = Date.now,
	disk,
}: {
	directory: string;
	origin: URL;
	drivers: readonly Driver[];
	/** The model list that came with Siluet. */
	bundled?: string;
	network?: Network;
	now?: () => number;
	disk?: Disk;
}) {
	const storage = await openStorage(directory);
	try {
		return await assemble();
	} catch (error) {
		await storage.close();
		throw error;
	}

	async function assemble() {
		const shutdown = new AbortController();
		const { signal } = shutdown;
		const space = disk ?? createDisk(storage.directory);
		const diagnostics = createDiagnostics(storage, now);
		const access = createOwnerAccess(storage);
		const preferences = createPreferences(storage);
		const providerKeys = createProviderKeys(storage, drivers, diagnostics, {
			signal,
			network,
			now,
		});

		const catalog = await openCatalog({
			drivers,
			folder: join(storage.directory, "catalog"),
			bundled,
			fetch: createProviderFetch({ network, signal, maxBytes: fileLimit }),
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
		const nameOf = (provider: string) =>
			drivers.find(({ id }) => id === provider)?.name ?? provider;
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

		let claimTimer: ReturnType<typeof setTimeout> | undefined;
		/** Until the studio has an owner, print where to set it up and a fresh token. */
		async function announceSetup(): Promise<void> {
			if (signal.aborted || (await access.hasOwner())) return;
			console.info("Setup URL:", new URL("/setup", origin).href);
			console.info("Claim token:", access.createClaimToken());
			claimTimer = setTimeout(() => announceSetup().catch(() => {}), claimMs).unref();
		}

		await worker.start();
		async function refreshCatalog() {
			const refresh = await catalog.refresh();
			if (signal.aborted) return;
			const text = refresh.result === "failed" ? refresh.reason : undefined;
			diagnostics.record({
				...catalogEvents[refresh.result],
				type: "catalog.refresh",
				detail: { text },
			});
		}
		let refreshed = refreshCatalog();
		const refreshTimer = setInterval(() => {
			refreshed = refreshCatalog();
		}, refreshMs).unref();
		return {
			id: storage.id,
			origin,
			drivers,
			access,
			diagnostics,
			announceSetup,
			browserSessions: createBrowserSessions({
				access,
				challenges: createChallenges(),
				origin,
				installation: storage.id,
			}),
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
			async close() {
				shutdown.abort();
				clearTimeout(claimTimer);
				clearInterval(refreshTimer);
				await Promise.all([worker.close(), refreshed]);
				await storage.close();
			},
		};
	}
}
export type Studio = Awaited<ReturnType<typeof openStudio>>;
