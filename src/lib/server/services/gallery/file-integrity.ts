import { createHash } from "node:crypto";
import { constants, lstatSync } from "node:fs";
import { type FileHandle, link, lstat, open, rm } from "node:fs/promises";

/** Check after opening and inspecting the file, immediately before allocating a full image. */
export type BeforeImageBuffer = () => Promise<unknown> | undefined;

export const fileIdentity = (s: { dev: bigint; ino: bigint; ctimeNs: bigint }) =>
	[s.dev, s.ino, s.ctimeNs].join("/");

function invalidMemberPath(error: unknown) {
	return (
		error instanceof Error &&
		"code" in error &&
		(error.code === "ENOENT" || error.code === "ELOOP" || error.code === "EISDIR")
	);
}

export function memberStatSync(path: string) {
	try {
		return lstatSync(path, { bigint: true });
	} catch (error) {
		if (invalidMemberPath(error)) return null;
		throw error;
	}
}

export async function memberStat(path: string) {
	try {
		return await lstat(path, { bigint: true });
	} catch (error) {
		if (invalidMemberPath(error)) return null;
		throw error;
	}
}

/** A file's identity, as the read cache records it. */
export type FileIdentity = { dev: bigint; ino: bigint; size: bigint; ctimeNs: bigint };
export const sameIdentity = (a: FileIdentity, b: FileIdentity) =>
	a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.ctimeNs === b.ctimeNs;

/** Metadata-only races are retryable. Exports and positioned reads retry a replaced file too. */
export async function memberUnchanged(
	path: string,
	identity: FileIdentity,
	retryReplacement = false,
) {
	const current = await memberStat(path);
	if (!current?.isFile()) return false;
	if (sameIdentity(current, identity)) return true;
	if (
		!retryReplacement &&
		(current.dev !== identity.dev || current.ino !== identity.ino || current.size !== identity.size)
	)
		return false;
	throw new Error("The saved image set changed during verification.");
}

/** Hash with fixed reads. Only the member being served is retained in memory. */
export async function checkMember<T = never>(
	path: string,
	member: { size: number; digest: string; acceptIdentity?: (stat: FileIdentity) => boolean },
	/** The set's stored profile's byte limit. */
	maxBytes: number,
	retain: boolean,
	signal?: AbortSignal,
	reader?:
		| { matches?: (stat: FileIdentity) => boolean; write(chunk: Buffer): Promise<void> }
		| ((file: FileHandle) => Promise<T>),
	beforeBuffer?: BeforeImageBuffer,
) {
	const copy = typeof reader === "function" ? undefined : reader;
	if (!Number.isSafeInteger(member.size) || member.size < 1 || member.size > maxBytes) return null;
	try {
		const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const before = await file.stat({ bigint: true });
			if (
				!before.isFile() ||
				before.size !== BigInt(member.size) ||
				(member.acceptIdentity && !member.acceptIdentity(before))
			)
				return null;
			// Bind a streamed attachment to the opened descriptor before sending its first byte.
			if (copy?.matches && !copy.matches(before))
				throw new Error("The saved file changed before delivery.");
			if (retain) {
				const wait = beforeBuffer?.();
				if (wait) await wait;
				signal?.throwIfAborted();
			}
			const bytes = retain ? Buffer.allocUnsafe(member.size) : Buffer.allocUnsafe(65_536);
			const digest = createHash("sha256");
			let offset = 0;
			while (offset < member.size) {
				signal?.throwIfAborted();
				const start = retain ? offset : 0;
				const { bytesRead } = await file.read(
					bytes,
					start,
					Math.min(65_536, member.size - offset),
					offset,
				);
				if (!bytesRead) break;
				const chunk = bytes.subarray(start, start + bytesRead);
				digest.update(chunk);
				if (copy) await copy.write(chunk);
				offset += bytesRead;
			}
			const matches = offset === member.size && digest.digest("hex") === member.digest;
			// A positional reader verifies the same descriptor as the hash. Include
			// all of its reads in the final identity check.
			const result = matches && typeof reader === "function" ? await reader(file) : undefined;
			const after = await file.stat({ bigint: true });
			if (before.ctimeNs !== after.ctimeNs || before.size !== after.size) {
				// Remove can unlink a copy's open source. A change to a present file is
				// retryable, even if the transfer ended before the expected length.
				if (member.acceptIdentity || (copy && !(await memberStat(path))?.isFile())) return null;
				throw new Error("The saved image set changed during verification.");
			}
			if (!matches) return null;
			const identity: FileIdentity = {
				dev: after.dev,
				ino: after.ino,
				size: after.size,
				ctimeNs: after.ctimeNs,
			};
			return {
				bytes: retain ? bytes : null,
				result,
				identity,
				unchanged: () => memberUnchanged(path, identity, !!copy),
			};
		} finally {
			await file.close();
		}
	} catch (error) {
		// Only a confirmed missing or invalid file makes the manifest unavailable.
		signal?.throwIfAborted();
		// An I/O error can also come from the destination. Check the original path,
		// including special files that refused open before we could check the descriptor.
		if (error instanceof Error && "code" in error && !(await memberStat(path))?.isFile())
			return null;
		throw error;
	}
}

/** Linking changes ctime. Verify the bytes again before caching the new identity. */
export async function linkCaptured(
	source: string,
	destination: string,
	signature: string,
	member: { size: number; digest: string },
) {
	// A rollback after linking can leave this revision at both names. The caller
	// holds the write transaction and has ruled out a Gallery owner. Reuse an
	// identical link because unlinking it would change the verified ctime.
	const previous = await memberStat(destination);
	const reuse = previous?.isFile() && fileIdentity(previous) === signature;
	if (previous && !reuse) await rm(destination, { force: true });
	const before = await lstat(source, { bigint: true });
	if (!before.isFile() || fileIdentity(before) !== signature)
		throw new Error("The captured file changed.");
	if (previous && reuse && sameIdentity(before, previous)) return previous;
	await link(source, destination);
	try {
		const checked = await checkMember(destination, member, member.size, false);
		if (
			!checked ||
			checked.identity.dev !== before.dev ||
			checked.identity.ino !== before.ino ||
			!(await checked.unchanged())
		)
			throw new Error("The captured file changed.");
		return checked.identity;
	} catch (error) {
		await rm(destination, { force: true });
		throw error;
	}
}
