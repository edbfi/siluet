import { stat } from "node:fs/promises";
import { localExtensionQualified } from "../services/file-edit/mp4-qualification";
import { type Installation, openInstallation } from "./installation";
import { preparePrivateDirectory } from "./private-directory";

/** Work that must settle before its installation closes, such as one preparation. */
export type RuntimeSlot = { readonly settled: Promise<void> };
type Entry = {
	readonly identity: string;
	extensionTrial: boolean;
	readonly closing: AbortController;
	readonly sourceReceives: Set<Promise<void>>;
	readonly sourceSweeps: (() => Promise<void>)[];
	preparation?: RuntimeSlot;
	exporting?: RuntimeSlot;
	exportCleanup?: { path: string; release: () => void };
	pendingDisk: bigint;
	/** Image Save attempts reserving physical space directly, including sets and layers. */
	readonly captureWriters: Set<string>;
	/** Existing writers whose private partials could not be swept at startup. */
	unsweptAttempts?: Set<string>;
	/** Local readers and writers span Gallery instances and claim handoff. */
	readonly pairTransfers: Map<string, AbortController>;
	readonly pairReaders: Map<string, Set<AbortController>>;
	/** Serialize foreground removal and worker cleanup across Gallery instances. */
	readonly pairRemovals: Set<string>;
	/** Direct Seedance fixtures with multiple trackers cannot coordinate file removal. */
	seedanceTrackers?: "single" | "multiple";
	/** Failed foreground or startup removals awaiting the worker retry delay. */
	readonly pairRemovalFailures: Set<string>;
	/** Exact stopped transfers awaiting authenticated joint cleanup. */
	readonly pairStops: Map<string, Set<string>>;
	/** Only the all-capture fixture has no legacy video writer. */
	captureOnly?: boolean;
	exportWriters?: {
		reserveImage(attempt: string, bytes: number): void;
		releaseImage(attempt: string): void;
		checkVideo(): void;
	};
	/** A blocked Save gets the next capacity change and a turn before the next export. */
	onDiskRelease?: () => void;
	saveRecheck?: Promise<void>;
	sourceReceive?: symbol;
};

// The registry and brand survive module reloads, so a re-imported module sees the
// same claimed installation and the same held preparation slot.
const registry = Symbol.for("siluet.active-installations");
const brand: unique symbol = Symbol.for("siluet.runtime-installation");
const host = process as typeof process & { [registry]?: Map<string, Entry> };
host[registry] ??= new Map<string, Entry>();
const active = host[registry];

/**
 * An installation holding both the process registry entry and Turso's file lock.
 * The brand is that exact entry, so a handle from before a reopen stays invalid.
 */
export type RuntimeInstallation = Installation & { readonly [brand]: Entry };

function live(entry: unknown): entry is Entry {
	return (
		typeof entry === "object" &&
		entry !== null &&
		"identity" in entry &&
		typeof entry.identity === "string" &&
		active.get(entry.identity) === entry
	);
}

export function isRuntimeInstallation(value: Installation): value is RuntimeInstallation {
	return live(Reflect.get(value, brand));
}

/** The live registry entry for this installation. Throws once storage has closed. */
export function runtimeEntry(installation: RuntimeInstallation) {
	const entry = installation[brand];
	if (!live(entry)) throw new Error("Studio installation is closed.");
	return entry;
}

/** The offline trial belongs to this open handle, including its runtime wrappers. */
export function extensionEnabled(installation: Installation) {
	if (!isRuntimeInstallation(installation)) return false;
	const entry = runtimeEntry(installation);
	return entry.extensionTrial && !entry.closing.signal.aborted;
}

export async function openRuntimeInstallation(
	directory: string,
	env: NodeJS.ProcessEnv = process.env,
	mode: "startup" | "recovery" = "startup",
): Promise<RuntimeInstallation> {
	if (Object.hasOwn(env, "LIMBO_DISABLE_FILE_LOCK"))
		throw new Error("Studio requires the native file lock.");
	const path = await preparePrivateDirectory(directory, mode === "recovery");
	const info = await stat(path, { bigint: true });
	const identity = info.ino ? `${info.dev}:${info.ino}` : path;
	if (active.has(identity)) throw new Error("Studio installation is in use.");
	const entry: Entry = {
		identity,
		extensionTrial: localExtensionQualified,
		closing: new AbortController(),
		sourceReceives: new Set(),
		sourceSweeps: [],
		pendingDisk: 0n,
		captureWriters: new Set(),
		pairStops: new Map(),
		pairRemovals: new Set(),
		pairRemovalFailures: new Set(),
		pairTransfers: new Map(),
		pairReaders: new Map(),
	};
	active.set(identity, entry);
	try {
		const installation = await openInstallation(path, mode);
		let closing: Promise<void> | undefined;
		return {
			...installation,
			[brand]: entry,
			close() {
				closing ??= (async () => {
					try {
						entry.closing.abort();
						entry.pairStops.clear();
						entry.pairRemovals.clear();
						entry.pairRemovalFailures.clear();
						entry.pairTransfers.clear();
						entry.pairReaders.clear();
						await Promise.all(entry.sourceReceives);
						await entry.exporting?.settled;
						// Even the last cancelled receive can leave a source charged after unlink retries.
						for (const sweep of entry.sourceSweeps) await sweep();
						await entry.preparation?.settled;
						await installation.close();
					} finally {
						if (active.get(identity) === entry) active.delete(identity);
					}
				})();
				return closing;
			},
		};
	} catch (error) {
		active.delete(identity);
		throw error;
	}
}
