import type { EventEmitter } from "node:events";
import type { InventoryScope } from "../../../shared/providers/inventory";
import { retryTaskHolds } from "../../db/draft-send";
import { fileAttemptStore } from "../../db/file-attempt";
import { mediaCleaning } from "../../db/media-cleaning";
import { modelRefusals } from "../../db/model-refusal";
import { providerStore } from "../../db/provider-store";
import {
	extensionEnabled,
	openRuntimeInstallation,
	runtimeEntry,
} from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import { checkRequestSecurity, cleanUnusedKeys } from "../../db/security-state";
import { closeRequestlessOnStop } from "../../http/stop-connections";
import { requireSupportedPlatform } from "../../platform";
import { checkPoyoConnection } from "../../providers/poyo/connection";
import { checkToapisConnection } from "../../providers/toapis/connection";
import { extensionEvidence } from "../../providers/toapis/video/extension-evidence";
import { createActivity } from "../activity/activity";
import { recordCopyLine } from "../diagnostics/copy-events";
import { startDiagnostics } from "../diagnostics/recorder";
import { pinPost } from "../file-edit/dispatch";
import { createDraftBatches, type DraftScope } from "../file-edit/draft-batches";
import { createFileQueue } from "../file-edit/queue";
import { createUploadProgress } from "../file-edit/upload-progress";
import { recordUploadLine } from "../file-edit/waiting-line";
import { createAutoSave } from "../gallery/auto-save";
import type { CaptureBudget } from "../gallery/capture";
import { createGallery } from "../gallery/gallery";
import { createSlots } from "../gallery/slots";
import { createResultExpiry } from "../jobs/result-expiry";
import { createResultLinkDisclosure, createResultLinkWatch } from "../jobs/result-link-disclosure";
import { createJobTracking } from "../jobs/tracking";
import { createStreamedMp4Preparation } from "../media-cleanup/mp4-preparation";
import { createMediaPreparation } from "../media-cleanup/preparation";
import { createStreamedWavPreparation } from "../media-cleanup/wav-preparation";
import { createScratchPool } from "../media-staging/scratch";
import { createStages } from "../media-staging/stages";
import { createClaimAdmission, promptClaims } from "../prompts/claims";
import { promptPrivacy } from "../prompts/privacy";
import { createPromptStore, type PromptStore } from "../prompts/store";
import { createProviderConnections } from "../providers/connections";
import { createInventory } from "../providers/inventory";
import { inventorySection } from "../providers/inventory-settings";
import { createVideoAccess } from "../providers/video-access";
import { createDerivedVideoQueue } from "../queue/derived-video";
import { createSubmissionQueue } from "../queue/submission";
import { createVideoQueue } from "../queue/video";
import { createOwnerAccess, rotationMs } from "./access";
import { AccessError } from "./access-error";
import { createBearers } from "./bearers";
import { createBrowserSessions } from "./browser-session";
import { createChallenges } from "./challenges";
import { ownerDirectory } from "./data-directory";
import { studioOrigin } from "./origin";

// Vite re-runs the server init hook in the same process after a server-module
// edit, sometimes before the previous run has finished. Module state is
// re-evaluated, so the previous dev runtime and the queue of reloads are kept here.
const devRuntime = Symbol.for("siluet.dev-runtime");
type DevRuntime = { close?: () => Promise<void>; turn: Promise<unknown> };
const host = process as typeof process & { [devRuntime]?: DevRuntime };

/**
 * Open the studio runtime. In dev, each call closes the runtime the previous
 * call opened, and calls run one at a time.
 */
export function initializeOwner(dev: boolean, captureLimits?: CaptureBudget) {
	if (!dev) return openOwner(false, captureLimits);
	host[devRuntime] ??= { turn: Promise.resolve() };
	const state = host[devRuntime];
	const opened = state.turn.then(async () => {
		const previous = state.close;
		state.close = undefined;
		// Opening reports whether storage is still held.
		await previous?.().catch(() => console.error("Unable to close the previous studio runtime."));
		const runtime = await openOwner(true, captureLimits);
		// Register only a runtime that started; a failed start is already closed.
		state.close = runtime.close;
		return runtime;
	});
	state.turn = opened.catch(() => {});
	return opened;
}

async function openOwner(dev: boolean, captureLimits?: CaptureBudget) {
	requireSupportedPlatform();
	const origin = studioOrigin(process.env, dev);
	const lifecycle: EventEmitter = process;
	if (!dev && !lifecycle.listenerCount("siluet:ready"))
		throw new Error("Start Siluet with bun run start.");
	const installation = await openRuntimeInstallation(ownerDirectory(dev));
	// This ID follows the running studio, even when a restore rolls back stored revisions.
	const startupId = crypto.randomUUID();
	// Diagnostics open after the installation, in the background, and close after it. Startup
	// never waits on them: events wait in the recorder's queue until the store is ready, and a
	// store that cannot open leaves diagnostics unavailable while the studio keeps serving.
	const diagnostics = startDiagnostics(installation.directory, {
		runtime: startupId,
		installation,
	});
	const { record } = diagnostics;
	let started: PromptStore | undefined;
	const resultExpiry = createResultExpiry(installation);
	try {
		// Expiry also runs when owner recovery prevents the other workers from starting.
		await resultExpiry.start();
		// Only this runtime holds the registry entry and Turso's lock, so leftovers
		// from an interrupted process can be reclaimed before any staging.
		const scratch = createScratchPool(installation);
		await scratch.reclaim();
		// Before serving, finish a turn-off a crash interrupted, or sweep earlier periods' files.
		const promptStore = createPromptStore(installation);
		started = promptStore;
		await promptStore.startup();
		const shutdown = new AbortController();
		const claimAdmission = createClaimAdmission(shutdown.signal);
		const prompts = promptClaims(claimAdmission, promptStore);
		const stages = createStages(await scratch.scope("image"), {
			streamed: await scratch.streamed(),
		});
		// Owner changes that remove sessions also retire their bearers and staged copies, in
		// the storage turn that committed them.
		const bearers = createBearers();
		const nonce = crypto.randomUUID();
		// Bound abandoned tabs independently of the 20 live dispatch places.
		const batches = createDraftBatches(1024);
		const drafts = { batches, runtime: nonce };
		const ownerInstallation = {
			...installation,
			retireSessions(digests: ReadonlySet<string>) {
				bearers.retireSessions(digests);
				stages.retireSessions(digests);
				batches.retireSessions(digests);
			},
		};
		const cleaning = mediaCleaning(installation);
		const prepareMedia = createMediaPreparation(installation, {
			shutdown: shutdown.signal,
			readCleaning: cleaning.read,
		});
		const prepareLocalMp4 = await createStreamedMp4Preparation(installation, scratch, {
			shutdown: shutdown.signal,
			readCleaning: cleaning.read,
		});
		const prepareLocalWav = await createStreamedWavPreparation(installation, scratch, {
			shutdown: shutdown.signal,
			readCleaning: cleaning.read,
		});
		const access = createOwnerAccess(ownerInstallation, Date.now, origin.origin, bearers);
		await access.security.initialize();
		const store = providerStore(installation);
		const connections = createProviderConnections(store, {
			poyo: checkPoyoConnection(),
			toapis: checkToapisConnection(),
		});
		// A new or removed key drops any set members kept for a try that key can no longer read.
		const providers: typeof connections = {
			...connections,
			async connect(...args) {
				const outcome = await connections.connect(...args);
				if (outcome === "connected") await files.credentialsChanged().catch(() => {});
				autoSave.recheck();
				return outcome;
			},
			async remove(...args) {
				const outcome = await connections.remove(...args);
				if (outcome === "removed") await files.credentialsChanged().catch(() => {});
				autoSave.recheck();
				return outcome;
			},
		};
		const inventory = createInventory(installation, store);
		// Leg B progress for this installation, in memory only.
		const uploadProgress = createUploadProgress();
		const files = await createFileQueue(
			installation,
			nonce,
			stages,
			store.credential,
			{
				batches,
				schedule: (job) => jobs.schedule(job),
				// Keep both upload and model endpoint pinning under the fixture transport.
				options: {
					progress: uploadProgress,
					...(extensionEnabled(installation) && { pin: pinPost }),
				},
			},
			{
				readCleaning: cleaning.read,
				shutdown: shutdown.signal,
				inventory,
				checkNano: (...args) => jobs.checkNano(...args),
				prompts,
				record,
				...(extensionEnabled(installation) && { testOnlyExtension: extensionEvidence }),
			},
		);
		// Tracking hands each completed result to automatic Save after its read commits (D9).
		const jobs = createJobTracking(installation, store, {
			captureLimits,
			commitUnreadable: files.commitUnreadable,
			onResultLinksChanged: resultExpiry.changed,
			onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
		});
		// Save and grid thumbnails share one raster decode across all tabs.
		const verification = createSlots(1);
		const autoSave = createAutoSave(installation, {
			captureLimits,
			verification,
			readForSave: jobs.readForSave,
			readability: store.jobReadability,
			record,
		});
		const videoAccess = createVideoAccess(installation, store);
		const issueH3Originals = true;
		const videoQueue = await createVideoQueue(
			installation,
			videoAccess,
			jobs.dispatchVideo,
			undefined,
			undefined,
			inventory,
			prompts,
			undefined,
			drafts,
			captureLimits,
			issueH3Originals,
		);
		const issueSharedOriginals = true;
		const derivedVideoQueue = await createDerivedVideoQueue(
			installation,
			videoAccess,
			jobs.dispatchVideo,
			{ inventory, prompts, drafts, issueSharedOriginals },
		);
		const gallery = createGallery(installation, {
			verification,
			record,
			onRemovalCommitted: autoSave.discard,
		});
		const queue = await createSubmissionQueue(
			installation,
			store.credential,
			jobs,
			undefined,
			undefined,
			undefined,
			undefined,
			{ inventory, record, prompts, drafts, captureLimits },
		);
		const refusals = modelRefusals(installation);
		let workers: Promise<void> | undefined;
		async function checkAccess() {
			await checkRequestSecurity(ownerInstallation);
			workers ??= (async () => {
				await cleanUnusedKeys(ownerInstallation);
				// This runtime alone holds the installation, so earlier attempts and scratch ended.
				await gallery.recover();
				// Reclaim interrupted attempts and count the unfinished Saves that used a try (D9).
				await saveIntentStore(installation).recoverCrashed(Date.now());
				// File attempts settle through their own phases before ordinary recovery.
				const stopped = await fileAttemptStore(installation, nonce).recover(
					Date.now(),
					({ job, key }) => recordCopyLine(record, job, key, "upload.failed"),
				);
				for (const { job, positions } of stopped)
					recordUploadLine(record, job, positions, "upload.failed");
				await jobs.resume();
				autoSave.start();
			})().catch((e) => {
				workers = undefined;
				throw e;
			});
			await workers;
		}
		try {
			await checkAccess();
		} catch (e) {
			if (!(e instanceof AccessError)) throw e;
		}

		let rotation: ReturnType<typeof setTimeout> | undefined;
		// The claim token stays on the console; the event says only that setup is waiting.
		async function announce() {
			if (await installation.hasOwner()) return;
			console.info("Setup URL:", new URL("/setup", origin).href);
			console.info("Claim token:", access.rotate());
			record({ type: "app.setup.announced" });
			rotation = setTimeout(() => void announce().catch(unverified), rotationMs).unref();
		}
		function unverified() {
			console.error("Unable to verify studio storage.");
			record({ type: "app.storage.check-failed" });
		}
		const ready = () => void announce().catch(unverified);
		let closing: Promise<void> | undefined;
		// During a dev reload the next runtime inherits the live holds. On a
		// normal stop keep storage open while the launcher can still interrupt.
		async function finishTaskHolds() {
			let warned = false;
			let deferred = false;
			const deferRelease = () => {
				deferred = true;
			};
			while (!(await retryTaskHolds(installation, Date.now(), deferRelease))) {
				if (dev || !process.connected) throw new Error("Could not save submission privacy holds.");
				if (!warned) {
					console.error(
						"Retrying a submission privacy hold before closing. Press Ctrl+C again to force shutdown.",
					);
					warned = true;
				}
				await new Promise<void>((resolve) => {
					const timer = setTimeout(wake, 1000);
					function wake() {
						clearTimeout(timer);
						process.off("disconnect", wake);
						resolve();
					}
					process.once("disconnect", wake);
				});
			}
			if (deferred) console.error("A held submission’s draft slot will be released on restart.");
		}

		// Stop admission, let the held preparation and its stage write settle, then
		// remove staged copies before storage closes and the registry entry is released.
		function close() {
			closing ??= (async () => {
				try {
					clearTimeout(rotation);
					shutdown.abort();
					// No seam admits a new claim, and each admitted one has queued its prompt or skipped it.
					await claimAdmission.close();
					// File Queue stops admitting at once; claimed file and job dispatches drain together.
					// Drain in order even when a write fails. A failed cleanup must not
					// abandon an observed task ID before its privacy hold commits.
					let failure: { error: unknown } | undefined;
					const drain = async (work: Promise<unknown> | undefined) => {
						try {
							await work;
						} catch (error) {
							failure ??= { error };
						}
					};
					await Promise.all([drain(files.close()), drain(jobs.close())]);
					await Promise.all(Array.from(runtimeEntry(installation).sourceReceives, drain));
					await drain(runtimeEntry(installation).preparation?.settled);
					await drain(stages.close());
					await drain(autoSave.close());
					// Save can report a redirect until its final transfer settles.
					await drain(resultExpiry.close());
					await drain(finishTaskHolds());
					await drain(promptStore.close());
					await drain(installation.close());
					if (failure) throw failure.error;
				} catch (e) {
					// Each caller prints its own line; the event flushes as diagnostics close.
					record({ type: "app.runtime.close-failed" });
					throw e;
				} finally {
					// Last, so the events of the closes above still flush. The diagnostics store has
					// its own file and connection; the installation's lock does not cover it.
					await diagnostics.close().catch(() => {});
					// A later dev reload need not wait on this close again.
					const state = host[devRuntime];
					if (state?.close === close) state.close = undefined;
				}
			})();
			return closing;
		}
		/** Names the listener to the stop, from the first request that reaches it. */
		let watchServer: ReturnType<typeof closeRequestlessOnStop> = () => {};
		if (dev) {
			await announce();
		} else {
			watchServer = closeRequestlessOnStop(lifecycle);
			// The launcher emits siluet:stopping before the adapter drains requests.
			lifecycle.once("siluet:stopping", () => shutdown.abort());
			lifecycle.emit("siluet:ready", ready, close);
		}
		const discloseResultLink = createResultLinkDisclosure(
			ownerInstallation,
			bearers,
			jobs.pairWorker?.enabled,
		);
		const browserSessions = createBrowserSessions({
			access,
			challenges: createChallenges(),
			origin,
			installation: installation.id,
			startupId,
			hasOwner: installation.hasOwner,
			checkAccess,
		});
		return {
			close,
			startupId,
			watchServer,
			browserSessions,
			stages,
			cleaning,
			prompts: {
				storage: promptStore.storage,
				status: promptStore.status,
				privacy: promptPrivacy(installation, promptStore),
				previews: promptStore.previews,
				fullPrompt: promptStore.fullPrompt,
				prefill: promptStore.prefill,
			},
			prepareMedia,
			prepareLocalMp4,
			prepareLocalWav,
			origin,
			checkAccess,
			inventory,
			inventorySection: (scope: InventoryScope) => inventorySection(inventory, scope),
			videoQueue,
			derivedVideoQueue,
			jobs,
			retryPair: jobs.retryPair
				? (action: Parameters<typeof jobs.retryPair>[0], signal: AbortSignal, bearer: string) =>
						jobs.retryPair?.(action, signal, () => bearers.session(bearer) === action.digest)
				: undefined,
			discloseResultLink,
			watchResultLink: createResultLinkWatch(
				ownerInstallation,
				discloseResultLink,
				shutdown.signal,
			),
			gallery,
			autoSave,
			queue,
			refusals,
			files,
			previewComposer: (scope: DraftScope, batch: string) =>
				installation.use(async () => batches.preview(scope, batch)),
			updateComposer: (scope: DraftScope, close: boolean) =>
				installation.use(async () => {
					const status = batches.observe(scope);
					if (close && status === "ok") batches.close(scope);
					return status;
				}),
			activity: createActivity(
				installation,
				uploadProgress,
				store.jobReadability,
				Date.now,
				jobs.pairActivity,
			),
			access,
			providers,
			hasOwner: installation.hasOwner,
			installationId: installation.id,
			diagnostics,
		};
	} catch (e) {
		try {
			// A connection that fails to close stays registered for the next store to close.
			await resultExpiry.close();
			await started?.close().catch(() => {});
			await installation.close();
		} finally {
			await diagnostics.close().catch(() => {});
		}
		throw e;
	}
}
export type StudioRuntime = Awaited<ReturnType<typeof openOwner>>;
