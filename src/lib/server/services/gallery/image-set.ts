import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import {
	isSetPosition,
	type MemberOutcome,
	type SetMime,
	type SetPosition,
	type SetSave,
} from "../../../shared/gallery/image-set";
import { namedProfile } from "../../../shared/gallery/limits";
import {
	fileKey,
	gallerySetStore,
	type SavedMember,
	type SetManifest,
	type SetMember,
	writeRevision,
} from "../../db/gallery-set";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { UnsupportedGalleryFormat, UnsupportedGalleryImage } from "./verify-image";

const uuid = "[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}";
const token = new RegExp(`^${uuid}$`);
export const setFilename = new RegExp(
	`^gallery-set-[a-f0-9]{64}-${uuid}-([1-9]|1[0-5])(\\.part)?$`,
);

/** A member file's name: the job, the try that wrote it and its position. */
export function memberName(id: string, writingAttempt: string, position: SetPosition) {
	if (!token.test(writingAttempt) || !isSetPosition(position))
		throw new Error("Invalid image set filename.");
	const hash = createHash("sha256").update(id).digest("hex");
	return `gallery-set-${hash}-${writingAttempt}-${position}`;
}

export const memberPath = (
	directory: string,
	id: string,
	member: Pick<SavedMember, "writingAttempt" | "position">,
) => join(directory, memberName(id, member.writingAttempt, member.position));

/** A verified member staged privately by a try; between tries, retention keeps it. */
export type StagedMember = SavedMember & { staged: string };

/**
 * The publisher fences and runs `write`, which renames this try's files into place, records each
 * one's identity in `seeds` and writes the manifest.
 */
export type SetPublisher = (
	write: (tx: InstallationTransaction) => Promise<void>,
	set: SetManifest,
	seeds: ReadonlyMap<SetPosition, FileIdentity>,
) => Promise<"saved" | "fenced">;

/** Unlink final member files the committed revision does not reference. */
export async function unlinkUnreferenced(
	installation: Installation,
	id: string,
	files: readonly Pick<SavedMember, "writingAttempt" | "position">[],
) {
	if (!files.length) return;
	// With unavailable storage, leave final files for startup's indexed sweep.
	const referenced = await gallerySetStore(installation)
		.referencedFiles(id)
		.catch(() => null);
	if (!referenced) return;
	for (const file of files)
		if (!referenced.has(fileKey(file.writingAttempt, file.position)))
			await rm(memberPath(installation.directory, id, file), { force: true }).catch(() => {});
}

/**
 * One try at a set. Each staged member keeps the name of the try that wrote it, including after
 * retention hands it to a later try, a rename or an ambiguous commit.
 */
export function imageSetAttempt(
	installation: Installation,
	id: string,
	attempt: string,
	contract: SetSave,
	publish: SetPublisher,
	sync: () => Promise<void>,
	/** Retry missing positions keeps the committed set's saved time. */
	keepSavedAt = false,
) {
	const { directory } = installation;
	const profile = namedProfile(contract.profile);
	const members = new Map<SetPosition, SetMember>();
	/** Staged files this try owns: its own and any retention handed it. */
	const owned = new Map<SetPosition, StagedMember>();
	/** Final files this try renamed into place. */
	const renamed: StagedMember[] = [];
	const position = (value: number) => {
		if (!isSetPosition(value) || value > contract.count)
			throw new Error("Invalid image set position.");
		return value;
	};
	return {
		/** Write a verified member privately; a member outside the contract is refused. */
		async stage(
			at: SetPosition,
			bytes: Buffer,
			info: { mime: string; width: number; height: number },
		) {
			position(at);
			const { width, height } = info;
			const mime = info.mime as SetMime;
			const pixels = mime === "image/png" ? profile.pngPixels : profile.pixels;
			if (!contract.mimes.includes(mime)) throw new UnsupportedGalleryFormat();
			if (width > profile.edge || height > profile.edge || width * height > pixels)
				throw new UnsupportedGalleryImage();
			if (!bytes.length || bytes.length > profile.bytes)
				throw new Error("Invalid image set member length.");
			const staged = `${join(directory, memberName(id, attempt, at))}.part`;
			const file = await open(staged, "wx", 0o600);
			try {
				try {
					await file.writeFile(bytes);
					await file.sync();
				} finally {
					await file.close();
				}
			} catch (error) {
				// A partial write (ENOSPC) is not this try's yet, so cleanup would not find it.
				await rm(staged, { force: true }).catch(() => {});
				throw error;
			}
			const member: StagedMember = {
				position: at,
				state: "saved",
				writingAttempt: attempt,
				mime,
				width,
				height,
				size: bytes.length,
				digest: createHash("sha256").update(bytes).digest("hex"),
				staged,
			};
			owned.set(at, member);
			members.set(at, member);
			return member;
		},
		/** A member an earlier try verified and retention kept; the caller re-checked it. */
		adopt(member: StagedMember) {
			owned.set(position(member.position), member);
			members.set(member.position, member);
		},
		/** A committed member Retry missing positions carries forward unchanged. */
		carry(member: SavedMember) {
			members.set(position(member.position), member);
		},
		/** Record a position's final outcome other than saved. */
		settle(outcome: Exclude<MemberOutcome, { state: "saved" }>) {
			members.set(position(outcome.position), outcome);
		},
		has: (at: SetPosition) => members.has(at),
		/** Every final outcome other than saved, so far. */
		gaps: () =>
			[...members.values()].filter(
				(entry): entry is Exclude<SetMember, SavedMember> => entry.state !== "saved",
			),
		saved: () => [...members.values()].filter((entry) => entry.state === "saved").length,
		/** Hand the staged members to retention; cleanup then leaves them. */
		release(keep: readonly StagedMember[]) {
			for (const member of keep) owned.delete(member.position);
		},
		staged: () => [...owned.values()],
		/**
		 * Publish one revision once every position has a final outcome. `proceed` runs after the
		 * renames and the manifest write, just before commit; a throw rolls the publication back.
		 */
		async publish(delivered: number, proceed?: () => void) {
			const listed: SetMember[] = [];
			for (let at = 1; at <= contract.count; at++) {
				const entry = members.get(at);
				if (!entry) throw new Error("Image set is incomplete.");
				listed.push(
					entry.state === "saved"
						? {
								position: entry.position,
								state: "saved",
								writingAttempt: entry.writingAttempt,
								mime: entry.mime,
								width: entry.width,
								height: entry.height,
								size: entry.size,
								digest: entry.digest,
							}
						: entry,
				);
			}
			const set: SetManifest = {
				setAttempt: attempt,
				requested: contract.count,
				delivered,
				profile: contract.profile,
				members: listed,
			};
			const seeds = new Map<SetPosition, FileIdentity>();
			return publish(
				async (tx) => {
					for (const member of owned.values()) {
						const path = memberPath(directory, id, member);
						await rename(member.staged, path);
						renamed.push(member);
						const stat = await lstat(path, { bigint: true });
						seeds.set(member.position, {
							dev: stat.dev,
							ino: stat.ino,
							size: stat.size,
							ctimeNs: stat.ctimeNs,
						});
					}
					await sync();
					await writeRevision(tx, id, set, keepSavedAt);
					proceed?.();
				},
				set,
				seeds,
			);
		},
		/** Remove this try's staged files and any final file no committed revision references. */
		async cleanup() {
			for (const member of owned.values()) await rm(member.staged, { force: true }).catch(() => {});
			await unlinkUnreferenced(installation, id, renamed);
		},
	};
}

/** Size and SHA-256 of a staged file, read in fixed chunks without retaining it. */
export async function stagedIntact(member: StagedMember, maxBytes: number, signal?: AbortSignal) {
	const result = await checkMember(member.staged, member, maxBytes, false, signal).catch(
		() => null,
	);
	signal?.throwIfAborted();
	return Boolean(result && (await result.unchanged().catch(() => false)));
}

function invalidMemberPath(error: unknown) {
	return (
		error instanceof Error &&
		"code" in error &&
		(error.code === "ENOENT" || error.code === "ELOOP" || error.code === "EISDIR")
	);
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
export async function checkMember(
	path: string,
	member: Pick<SavedMember, "size" | "digest">,
	/** The set's stored profile's byte limit. */
	maxBytes: number,
	retain: boolean,
	signal?: AbortSignal,
	copy?: { matches?: (stat: FileIdentity) => boolean; write(chunk: Buffer): Promise<void> },
) {
	if (!Number.isSafeInteger(member.size) || member.size < 1 || member.size > maxBytes) return null;
	try {
		const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const before = await file.stat({ bigint: true });
			if (!before.isFile() || before.size !== BigInt(member.size)) return null;
			// Bind a streamed attachment to the opened descriptor before sending its first byte.
			if (copy?.matches && !copy.matches(before))
				throw new Error("The saved file changed before delivery.");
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
			const after = await file.stat({ bigint: true });
			if (before.ctimeNs !== after.ctimeNs || before.size !== after.size) {
				// Remove can unlink a copy's open source. A change to a present file is
				// retryable, even if the transfer ended before the expected length.
				if (copy && !(await memberStat(path))?.isFile()) return null;
				throw new Error("The saved image set changed during verification.");
			}
			if (offset !== member.size || digest.digest("hex") !== member.digest) return null;
			const identity: FileIdentity = {
				dev: after.dev,
				ino: after.ino,
				size: after.size,
				ctimeNs: after.ctimeNs,
			};
			return {
				bytes: retain ? bytes : null,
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
