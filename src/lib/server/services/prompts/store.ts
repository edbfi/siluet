import type { PromptStoreState, PromptsView } from "../../../shared/prompts/privacy";
import type { Installation, InstallationTransaction } from "../../db/installation";
import {
	type PromptStorage,
	readPromptStorageIn,
	writePromptStorageIn,
} from "../../db/prompt-storage";
import {
	isDamage,
	openPromptFile,
	type PromptConnection,
	PromptDamage,
	type PromptFileOptions,
	type PromptRow,
	promptFolder,
	removePromptFiles,
} from "../../db/prompt-store";
import type { PromptSnapshot } from "./snapshot";

/** The fixed console lines; none carries content (SPEC-stored-prompts "Redaction"). */
export const promptLines = {
	notSaved: "Prompt not saved.",
	notClosed: "Prompt store didn't close.",
	notDeleted: "Prompt files weren't deleted.",
} as const;

export type PromptStoreOptions = PromptFileOptions & {
	now?: () => number;
	log?: (line: (typeof promptLines)[keyof typeof promptLines]) => void;
};

// A dev reload re-evaluates this module and creates a new store in the same process. A connection
// whose close failed is kept here, keyed by folder, until a close succeeds, so every later store
// adopts it and must close it before any deletion is done, even after a store that adopted it
// was dropped by a failed start.
const unclosedKey = Symbol.for("siluet.prompt-store.unclosed");
const host = process as typeof process & { [unclosedKey]?: Map<string, PromptConnection> };
const unclosedHandles = () => {
	host[unclosedKey] ??= new Map();
	return host[unclosedKey];
};

/**
 * The prompt store and its one serialized queue (SPEC-stored-prompts "One queue"): every write,
 * read, count, turn-on, turn-off and close runs in a single slot, so no prompt is written between
 * a turn-off's commit and its deletion.
 */
export function createPromptStore(
	installation: Pick<Installation, "use" | "directory">,
	{ now = Date.now, log = (line) => console.error(line), ...files }: PromptStoreOptions = {},
) {
	const folder = promptFolder(installation.directory);
	let open: { revision: number; connection: PromptConnection } | null = null;
	/**
	 * A connection whose close failed, here or in an earlier runtime's store: it is used again only
	 * to retry the close.
	 */
	let unclosed: PromptConnection | null = unclosedHandles().get(folder) ?? null;
	/** Keep a connection whose close failed, here and in the registry. */
	function hold(connection: PromptConnection) {
		unclosed = connection;
		unclosedHandles().set(folder, connection);
	}
	let damaged: number | null = null;
	let deleting = false;
	let remains = false;
	let closed = false;
	let tail: Promise<unknown> = Promise.resolve();

	function slot<T>(work: () => Promise<T>): Promise<T> {
		const result = tail.then(() => work());
		tail = result.catch(() => {});
		return result;
	}
	const read = () => installation.use((db) => readPromptStorageIn(db));
	/** Commit `enabled` in studio.db, raising the revision only on a change. */
	const commit = (
		enabled: boolean,
		extra?: (tx: InstallationTransaction) => Promise<unknown>,
	): Promise<PromptStorage> =>
		installation.use((db) =>
			db.transaction(
				async (tx) => {
					await extra?.(tx);
					return writePromptStorageIn(tx, enabled);
				},
				{ behavior: "immediate" },
			),
		);

	async function closeConnection() {
		const closing = open?.connection ?? unclosed;
		open = null;
		if (!closing) return true;
		try {
			await closing.close();
			unclosed = null;
			if (unclosedHandles().get(folder) === closing) unclosedHandles().delete(folder);
			return true;
		} catch {
			hold(closing);
			log(promptLines.notClosed);
			return false;
		}
	}

	/** Close the connection and unlink every file in `prompts/`, damaged ones included. */
	async function deletion() {
		if (!(await closeConnection())) {
			deleting = true;
			return false;
		}
		damaged = null;
		if (!(await removePromptFiles(folder, null, files))) {
			deleting = true;
			log(promptLines.notDeleted);
			return false;
		}
		deleting = false;
		remains = false;
		return true;
	}

	/** Remove every file but the current revision's. */
	async function sweep(revision: number) {
		remains = !(await removePromptFiles(folder, revision, files));
		if (remains) log(promptLines.notDeleted);
		return !remains;
	}

	async function connection(revision: number, create: boolean) {
		if (closed) return null;
		if (open?.revision === revision) return open.connection;
		if (!(await closeConnection())) throw new Error("Prompt store didn't close.");
		if (damaged === revision) throw new PromptDamage("damaged");
		try {
			const opened = await openPromptFile(folder, revision, {
				create,
				...files,
				unclosed: (connection) => {
					hold(connection);
					log(promptLines.notClosed);
				},
			});
			if (opened) open = { revision, connection: opened };
			return opened;
		} catch (error) {
			if (isDamage(error)) damaged = revision;
			throw error;
		}
	}

	/** A query that finds damage latches it and drops the connection, as a refused open does. */
	async function query<T>(revision: number, run: () => Promise<T>) {
		try {
			return await run();
		} catch (error) {
			if (isDamage(error)) {
				damaged = revision;
				await closeConnection();
			}
			throw error;
		}
	}

	async function status(snapshot?: PromptStorage): Promise<PromptsView> {
		const setting = snapshot ?? (await read());
		if (!setting.enabled)
			return deleting
				? { ...setting, count: null, state: "deleting", remains }
				: { ...setting, count: 0, state: "available", remains };
		try {
			const opened = await connection(setting.revision, false);
			const count = opened ? await query(setting.revision, () => opened.count()) : 0;
			return { ...setting, count, state: "available", remains };
		} catch (error) {
			return {
				...setting,
				count: null,
				state: damaged === setting.revision || isDamage(error) ? "unavailable" : "available",
				remains,
			};
		}
	}

	/** Read a projection and its revision together with the setting in one store slot. */
	function readForJobs<T>(empty: T, run: (connection: PromptConnection) => Promise<T>) {
		return slot(async (): Promise<{ revision: number; state: PromptStoreState; value: T }> => {
			const { enabled, revision } = await read();
			if (!enabled || closed)
				return { revision, state: deleting ? "deleting" : "available", value: empty };
			try {
				const opened = await connection(revision, false);
				const value = opened ? await query(revision, () => run(opened)) : empty;
				return { revision, state: "available", value };
			} catch {
				return { revision, state: "unavailable", value: empty };
			}
		});
	}

	return {
		folder,
		/**
		 * Queue one claim's save. It writes only if storing is still on at the revision the claim
		 * read with its binding. A failure never reaches Queue; it logs one fixed line.
		 */
		save(claimId: string, claimed: PromptStorage, snapshot: PromptSnapshot) {
			if (!claimed.enabled) return Promise.resolve();
			return slot(async () => {
				if (closed) return;
				const setting = await read();
				if (!setting.enabled || setting.revision !== claimed.revision) return;
				const opened = await connection(setting.revision, true);
				if (!opened) return;
				const row = {
					claimId,
					savedAt: now(),
					studio: snapshot.studio,
					prompt: snapshot.prompt,
					draft: JSON.stringify(snapshot.draft),
				};
				await query(setting.revision, () => opened.insert(row));
			}).catch(() => {
				log(promptLines.notSaved);
			});
		},
		storage: () => slot(read),
		status: () => slot(status),
		async previews(claimIds: readonly string[]) {
			const empty = { previews: {}, studios: {} };
			const { value, ...state } = await readForJobs<
				Awaited<ReturnType<PromptConnection["previews"]>>
			>(empty, (opened) => (claimIds.length ? opened.previews(claimIds) : Promise.resolve(empty)));
			return { ...state, ...value };
		},
		async fullPrompt(claimId: string) {
			const { value, ...state } = await readForJobs<string | null>(null, (opened) =>
				opened.fullPrompt(claimId),
			);
			return { ...state, prompt: value };
		},
		prefill: (claimId: string) =>
			readForJobs<PromptRow | null>(null, (opened) => opened.get(claimId)),
		/** The prompt saved under one claim ID; null while storing is off, deleting or absent. */
		read: (claimId: string) =>
			slot(async () => {
				if (closed) return null;
				const setting = await read();
				if (!setting.enabled) return null;
				const opened = await connection(setting.revision, false);
				return opened ? await query(setting.revision, () => opened.get(claimId)) : null;
			}),
		/** Finish a turn-off a crash interrupted, or sweep earlier periods' files, before serving. */
		startup: () =>
			slot(async () => {
				const setting = await read();
				if (setting.enabled) await sweep(setting.revision);
				else await deletion();
			}),
		/**
		 * Run `work` in the slot with the setting operations, for the Privacy actions. Nothing else
		 * runs between its commit and its deletion.
		 */
		exclusive: <T>(
			work: (operations: {
				read: typeof read;
				commit: typeof commit;
				deletion: typeof deletion;
				sweep: typeof sweep;
				status: typeof status;
			}) => Promise<T>,
		) => slot(() => work({ read, commit, deletion, sweep, status })),
		/**
		 * Drain the queue and close the connection; later saves write nothing. A connection that
		 * fails to close passes to the next store for this folder.
		 */
		close: () =>
			slot(async () => {
				closed = true;
				await closeConnection();
			}),
	};
}
export type PromptStore = ReturnType<typeof createPromptStore>;
