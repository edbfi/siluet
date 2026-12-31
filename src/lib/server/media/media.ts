import { DamagedFile } from "../crypto/stream";
import { localDay } from "../local-day";
import type { OwnerAccess } from "../owner/access";
import { digestOf, randomToken } from "../owner/credentials";
import { Refused } from "../refused";
import { openArchive } from "./archive";
import { fileReply, type MediaFile } from "./reply";

export type SavedFile = { id: string; name: string; size: number; savedAt: number };

/** Where saved files come from. Opening and reading one throw `DamagedFile` if it is not whole. */
export type MediaSource = {
	/** Those of these files that are on record, in any order. */
	find(ids: string[]): Promise<SavedFile[]>;
	/** With `isExpected`, one that was removed by now is noted in Diagnostics. */
	open(id: string, isExpected?: boolean): Promise<MediaFile | null>;
};

export const codeMs = 60_000;
const maxCodes = 100;
const recheckMs = 60_000;
/** How many files a refusal names. */
const maxNames = 5;

/** Serves private files to a live session, and closes them when it ends. */
export function createMedia(
	source: MediaSource,
	access: Pick<OwnerAccess, "ended" | "isLive">,
	{ shutdown, now = Date.now }: { shutdown: AbortSignal; now?: () => number },
) {
	const codes = new Map<string, { files: SavedFile[]; session: string; expires: number }>();

	/** Aborts when the session is signed out, revoked or runs out. Null if it already has. */
	async function sessionSignal(session: string) {
		const expired = new AbortController();
		const signal = AbortSignal.any([access.ended(session), shutdown, expired.signal]);
		// Checked after listening, so a sign-out in between or meanwhile is not missed.
		if (!(await access.isLive(session)) || signal.aborted) return null;
		const timer = setInterval(async () => {
			if (!(await access.isLive(session).catch(() => false))) expired.abort();
		}, recheckMs);
		timer.unref();
		signal.addEventListener("abort", () => clearInterval(timer), { once: true });
		return { signal, release: () => clearInterval(timer) };
	}

	/** Send the file that `open` gives, for as long as the session lives. `onBytes` hears of every part. */
	async function send(
		request: Request,
		session: string,
		onBytes: () => void,
		open: () => Promise<MediaFile | null>,
		{
			download = false,
			damaged = "This file is damaged on the disk. Restore it from a backup.",
		} = {},
	) {
		const refuseDamaged = (error: unknown): never => {
			throw error instanceof DamagedFile ? new Refused(422, damaged) : error;
		};
		const live = await sessionSignal(session);
		if (!live) return null;
		const { signal, release } = live;
		const file = await open().catch((error) => {
			if (!(error instanceof DamagedFile)) return null;
			release();
			return refuseDamaged(error);
		});
		if (!file) {
			release();
			return null;
		}
		const { read, close } = file.handle;
		const handle = {
			/** A large file is read only as fast as the browser takes it. */
			read(...at: Parameters<typeof read>) {
				onBytes();
				return read.apply(file.handle, at);
			},
			close() {
				release();
				return close.call(file.handle);
			},
		};
		return fileReply(request, { ...file, handle }, { signal, download }).catch(refuseDamaged);
	}

	/** What is on record of these files. Refuses, with their names, if some do not open. */
	async function check(ids: string[], session: string, request: AbortSignal) {
		const ended = access.ended(session);
		const found = new Map((await source.find(ids)).map((file) => [file.id, file]));
		const files: SavedFile[] = [];
		const unavailable: string[] = [];
		const goOn = () => {
			if (shutdown.aborted) throw new Refused(409, "Siluet is locking. Try again after that.");
			if (ended.aborted)
				throw new Refused(409, "Your session ended. Sign in, then start the download again.");
			if (request.aborted) throw new Refused(409, "This download was cancelled.");
		};
		for (const id of ids) {
			goOn();
			const saved = found.get(id);
			const file = saved && (await source.open(id).catch(() => null));
			await file?.handle.close();
			goOn();
			if (saved && file) files.push(saved);
			else unavailable.push(id);
		}
		if (!unavailable.length) return files;
		const names = unavailable.flatMap((id) => found.get(id)?.name ?? []);
		const removed = unavailable.length - names.length;
		const more = names.splice(maxNames).length;
		if (more) names.push(`${more} more`);
		if (removed) names.push(removed === 1 ? "a removed file" : `${removed} removed files`);
		const which = unavailable.length === 1 ? "This file" : "These files";
		const message = `Nothing was downloaded. ${which} cannot be read: ${names.join(", ")}.`;
		throw new Refused(422, message, { unavailable });
	}

	return {
		reply: (request: Request, id: string, session: string, onBytes = () => {}) =>
			send(request, session, onBytes, () => source.open(id)),
		/**
		 * A code that downloads one file, or several as a ZIP, once, for this session, within a minute.
		 * They are checked first, since a download that has started can only break off. The check ends with
		 * the session, or when `request` aborts.
		 */
		async createCode(ids: string[], session: string, request: AbortSignal) {
			const files = await check([...new Set(ids)], session, request);
			for (const [digest, { expires }] of codes) if (expires <= now()) codes.delete(digest);
			while (codes.size >= maxCodes) codes.delete(codes.keys().next().value as string);
			const code = randomToken();
			codes.set(digestOf(code), { files, session, expires: now() + codeMs });
			return code;
		},
		async download(request: Request, code: string, onBytes = () => {}) {
			const digest = digestOf(code);
			const entry = codes.get(digest);
			codes.delete(digest);
			if (!entry || entry.expires <= now()) return null;
			const { files, session } = entry;
			const [file, ...others] = files;
			if (file && !others.length)
				return send(request, session, onBytes, () => source.open(file.id), { download: true });
			const name = `Siluet ${localDay(now())}.zip`;
			return send(request, session, onBytes, async () => openArchive(files, name, source.open), {
				download: true,
				damaged: "One of these files cannot be read. Go back and start the download again.",
			});
		},
	};
}
