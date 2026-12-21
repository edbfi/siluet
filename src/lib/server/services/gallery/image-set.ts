import { createHash } from "node:crypto";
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
import { identifyCapture } from "../../db/gallery-original";
import { ordinaryOwner } from "../../db/gallery-ownership";
import {
	fileKey,
	referencedFiles,
	type SavedMember,
	type SetManifest,
	type SetMember,
	writeRevision,
} from "../../db/gallery-set";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { checkMember, type FileIdentity, fileIdentity, linkCaptured } from "./file-integrity";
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
	await installation
		.use((db) =>
			db.transaction(
				async (tx) => {
					if (!(await ordinaryOwner(tx, id))) return;
					const referenced = await referencedFiles(tx, id);
					for (const file of files)
						if (!referenced.has(fileKey(file.writingAttempt, file.position)))
							await rm(memberPath(installation.directory, id, file), { force: true }).catch(
								() => {},
							);
				},
				{ behavior: "immediate" },
			),
		)
		.catch(() => {});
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
	const renamed: SavedMember[] = [];
	type Source = { path: string; file_identity: string; revision: string };
	const captured: (SavedMember & { source: Source })[] = [];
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
		/** Verified originals already have durable private files. Link only after the publication fence. */
		captured(member: SavedMember, source: Source) {
			members.set(position(member.position), member);
			captured.push({ ...member, source });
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
					const referenced = captured.length ? await referencedFiles(tx, id) : undefined;
					for (const member of [...owned.values(), ...captured]) {
						const path = memberPath(directory, id, member);
						let stat: FileIdentity;
						if ("source" in member) {
							if (referenced?.has(fileKey(member.writingAttempt, member.position)))
								throw new Error("Gallery already owns this member.");
							stat = await linkCaptured(
								member.source.path,
								path,
								member.source.file_identity,
								member,
							);
						} else {
							await rename(member.staged, path);
							stat = await lstat(path, { bigint: true });
						}
						renamed.push(member);
						if (stat.size !== BigInt(member.size)) throw new Error("The set member changed.");
						// A hard link changes the original’s ctime. Commit its checked identity with the set.
						if ("source" in member)
							await identifyCapture(tx, member.source.revision, fileIdentity(stat));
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
