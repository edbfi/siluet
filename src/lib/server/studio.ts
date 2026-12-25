import type { Activity } from "../activity/activity";
import type { Driver } from "../core/driver";
import { createDiagnostics } from "./diagnostics";
import { createMedia, type MediaSource } from "./media/media";
import { claimMs, createOwnerAccess } from "./owner/access";
import { createBrowserSessions } from "./owner/browser-session";
import { createChallenges } from "./owner/challenges";
import type { PageSources } from "./pages";
import { createPreferences } from "./preferences";
import { createProviderKeys } from "./provider-keys";
import { openStorage, type Storage } from "./storage/storage";

/** Open everything the studio needs from one data directory. */
export async function openStudio({
	directory,
	origin,
	drivers,
	media,
	pages,
}: {
	directory: string;
	origin: URL;
	drivers: readonly Driver[];
	media: MediaSource;
	pages: PageSources;
}) {
	const storage = (await openStorage(directory)) as Storage;
	const shutdown = new AbortController();
	const diagnostics = createDiagnostics(storage);
	const access = createOwnerAccess(storage);
	let claimTimer: ReturnType<typeof setTimeout> | undefined;

	/** Until the studio has an owner, print where to set it up and a fresh token. */
	async function announceSetup(): Promise<void> {
		if (shutdown.signal.aborted || (await access.hasOwner())) return;
		console.info("Setup URL:", new URL("/setup", origin).href);
		console.info("Claim token:", access.createClaimToken());
		claimTimer = setTimeout(() => announceSetup().catch(() => {}), claimMs).unref();
	}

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
		providerKeys: createProviderKeys(storage, drivers, diagnostics, { signal: shutdown.signal }),
		preferences: createPreferences(storage),
		...pages,
		media: createMedia(media, access, { shutdown: shutdown.signal }),
		activity: async (): Promise<Activity> => ({ items: [], more: 0 }),
		/** End open requests at once, so the server can finish them and stop. */
		stop: () => shutdown.abort(),
		async close() {
			shutdown.abort();
			clearTimeout(claimTimer);
			await storage.close();
		},
	};
}
export type Studio = Awaited<ReturnType<typeof openStudio>>;
