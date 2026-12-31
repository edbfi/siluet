import { DamagedFile } from "../crypto/stream";
import type { OwnerAccess } from "../owner/access";
import { digestOf, randomToken } from "../owner/credentials";
import { Refused } from "../refused";
import { fileReply, type MediaFile } from "./reply";

/** Where saved files come from. Opening and reading one throw `DamagedFile` if it is not whole. */
export type MediaSource = {
	open(id: string): Promise<MediaFile | null>;
};

export const codeMs = 60_000;
const maxCodes = 100;
const recheckMs = 60_000;

/** Serves private files to a live session, and closes them when it ends. */
export function createMedia(
	source: MediaSource,
	access: Pick<OwnerAccess, "ended" | "isLive">,
	{ shutdown, now = Date.now }: { shutdown: AbortSignal; now?: () => number },
) {
	const codes = new Map<string, { id: string; session: string; expires: number }>();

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

	const refuseDamaged = (error: unknown): never => {
		if (error instanceof DamagedFile)
			throw new Refused(422, "This file is damaged on the disk. Restore it from a backup.");
		throw error;
	};

	async function reply(request: Request, id: string, session: string, download = false) {
		const live = await sessionSignal(session);
		if (!live) return null;
		const { signal, release } = live;
		const file = await source.open(id).catch((error) => {
			if (!(error instanceof DamagedFile)) return null;
			release();
			return refuseDamaged(error);
		});
		if (!file) {
			release();
			return null;
		}
		const { close } = file.handle;
		const handle = {
			read: file.handle.read.bind(file.handle),
			close() {
				release();
				return close.call(file.handle);
			},
		};
		return fileReply(request, { ...file, handle }, { signal, download }).catch(refuseDamaged);
	}

	return {
		reply: (request: Request, id: string, session: string) => reply(request, id, session),
		/** A code that downloads one file once, for this session, within a minute. */
		createCode(id: string, session: string) {
			for (const [digest, { expires }] of codes) if (expires <= now()) codes.delete(digest);
			while (codes.size >= maxCodes) codes.delete(codes.keys().next().value as string);
			const code = randomToken();
			codes.set(digestOf(code), { id, session, expires: now() + codeMs });
			return code;
		},
		async download(request: Request, code: string) {
			const digest = digestOf(code);
			const entry = codes.get(digest);
			codes.delete(digest);
			if (!entry || entry.expires <= now()) return null;
			return reply(request, entry.id, entry.session, true);
		},
	};
}
