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
	promptFolder,
	removePromptFiles,
} from "../../db/prompt-store";
import type { PromptSnapshot } from "./snapshot";

/**
 * `deleting`: storing is off and a deletion is unfinished, so nothing is opened, read or written.
 * `unavailable`: the current file is damaged; only turning storing off removes it.
 */
export type PromptState = "available" | "unavailable" | "deleting";
export type PromptStatus = PromptStorage & {
	/** Saved prompts, or null when unknown. */
	count: number | null;
	state: PromptState;
	/** A startup or turn-on sweep left an earlier revision's file behind. */
	remains: boolean;
};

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
	/** A connection whose close failed: it is used again only to retry the close. */
	let unclosed: PromptConnection | null = null;
	let damaged: number | null = null;
	let deleting = false;
	let remains = false;
	let closed = false;
	let tail: Promise<unknown> = Promise.resolve();

	function slot<T>(work: () => Promise<T>): Promise<T> {
		const result = tail.then(work);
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
		if (open) {
			unclosed = open.connection;
			open = null;
		}
		if (!unclosed) return true;
		try {
			await unclosed.close();
			unclosed = null;
			return true;
		} catch {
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
		if (open?.revision === revision) return open.connection;
		if (!(await closeConnection())) throw new Error("Prompt store didn't close.");
		if (damaged === revision) throw new PromptDamage("damaged");
		try {
			const opened = await openPromptFile(folder, revision, { create, ...files });
			if (opened) open = { revision, connection: opened };
			return opened;
		} catch (error) {
			if (isDamage(error)) damaged = revision;
			throw error;
		}
	}

	async function status(): Promise<PromptStatus> {
		const setting = await read();
		if (!setting.enabled)
			return deleting
				? { ...setting, count: null, state: "deleting", remains }
				: { ...setting, count: 0, state: "available", remains };
		try {
			const opened = await connection(setting.revision, false);
			return { ...setting, count: opened ? await opened.count() : 0, state: "available", remains };
		} catch (error) {
			return {
				...setting,
				count: null,
				state: damaged === setting.revision || isDamage(error) ? "unavailable" : "available",
				remains,
			};
		}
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
				await opened?.insert({
					claimId,
					savedAt: now(),
					studio: snapshot.studio,
					prompt: snapshot.prompt,
					draft: JSON.stringify(snapshot.draft),
				});
			}).catch(() => {
				log(promptLines.notSaved);
			});
		},
		status: () => slot(status),
		/** The prompt saved under one claim ID; null while storing is off, deleting or absent. */
		read: (claimId: string) =>
			slot(async () => {
				const setting = await read();
				if (!setting.enabled) return null;
				return (await connection(setting.revision, false))?.get(claimId) ?? null;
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
			}) => Promise<T>,
		) => slot(() => work({ read, commit, deletion, sweep })),
		/** Drain the queue and close the connection; later saves write nothing. */
		close: () =>
			slot(async () => {
				closed = true;
				await closeConnection();
			}),
	};
}
export type PromptStore = ReturnType<typeof createPromptStore>;
