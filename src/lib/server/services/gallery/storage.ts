import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, lstat, open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { type SQL, sql } from "drizzle-orm";
import type { SetPosition, SetProfile, SetSave } from "../../../shared/gallery/image-set";
import { isKlingSet } from "../../../shared/gallery/kling-image-set";
import { galleryImageLimits, namedProfile } from "../../../shared/gallery/limits";
import type { SavedVideoFormat } from "../../../shared/gallery/video-format";
import {
	deletePositionedManifest,
	type PositionedHeader,
	positionedHeader,
	writePositionedManifest,
} from "../../db/gallery-positioned";
import {
	deleteSetMembers,
	fileKey,
	gallerySetStore,
	type SavedMember,
	savedMembers,
	setMembers,
} from "../../db/gallery-set";
import {
	cancelMissingRetry,
	canReconcileStaging,
	galleryStagingStore,
	reconcileStagingCharge,
	type StagingCharge,
} from "../../db/gallery-staging";
import { currentCredential } from "../../db/image-job-store";
import type { Installation } from "../../db/installation";
import type { UnavailableFile } from "../../db/save-intent";
import type { RecordEvent } from "../diagnostics/recorder";
import type { verifyVideoFile } from "../video-media/verify-video";
import {
	checkMember,
	type FileIdentity,
	imageSetAttempt,
	memberName,
	memberPath,
	memberStat,
	memberUnchanged,
	type SetPublisher,
	sameIdentity,
	setFilename,
	unlinkUnreferenced,
} from "./image-set";
import {
	positionedAttempt,
	positionedFilename,
	positionedFiles,
	positionedManifest,
	positionedPresent,
	readPositionedMember,
	readPositionedText,
	removePositionedFiles,
} from "./positioned-storage";
import {
	hasPoster,
	posterFilename,
	posterName,
	posterRevision,
	publishPoster,
	readPoster,
} from "./poster-storage";
import type { verifyImage } from "./verify-image";

/** A publication either saved the result or lost its claim to Remove, a new key or restart. */
export type Publication = "saved" | "fenced";

type Update = (statement: SQL) => Promise<unknown>;
type ImageInfo = Awaited<ReturnType<typeof verifyImage>>;
type VideoInfo = Awaited<ReturnType<typeof verifyVideoFile>>;
type Row = Omit<ImageInfo, "mime"> & {
	mime: ImageInfo["mime"] | "video/mp4";
	duration: number | null;
	file_identity: string | null;
	video_codec: SavedVideoFormat["codec"] | null;
	video_colour: SavedVideoFormat["colour"] | null;
	set_attempt: string | null;
	requested: number | null;
	delivered: number | null;
	profile: SetProfile | null;
	job_id: string;
	state: "saved" | "deleting" | "unavailable";
	size: number;
	digest: string;
	saved_at: number;
	/** The job's operation, read with Gallery's list and item rows. */
	job_provider?: string | null;
	job_model?: string | null;
	job_operation?: string | null;
	positioned_attempt?: string | null;
};
type Connection = Parameters<Parameters<Installation["use"]>[0]>[0];
type Write = Parameters<Parameters<Connection["transaction"]>[0]>[0];
const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const filename = (id: string) => `gallery-${hash(id)}`;
const singleFilename = /^gallery-[a-f0-9]{64}$/;
function imageFileJobHash(name: string) {
	if (singleFilename.test(name)) return name.slice("gallery-".length);
	if (setFilename.test(name)) return name.slice("gallery-set-".length, "gallery-set-".length + 64);
	return positionedFilename.exec(name)?.[1] ?? null;
}
const rowQuery = (id: string) => sql`SELECT * FROM gallery_image WHERE job_id=${id}`;
const withPositioned = sql`SELECT g.*, p.attempt AS positioned_attempt FROM gallery_image g
	LEFT JOIN gallery_positioned p ON p.job_id=g.job_id`;
const withJob = sql`SELECT g.*, j.provider AS job_provider, j.model AS job_model,
	j.operation AS job_operation, p.attempt AS positioned_attempt FROM gallery_image g
	LEFT JOIN image_job j ON j.id=g.job_id LEFT JOIN gallery_positioned p ON p.job_id=g.job_id`;
const isSeries = (job: {
	provider?: string | null;
	model?: string | null;
	operation?: string | null;
}) =>
	isKlingSet({
		provider: job.provider ?? undefined,
		model: job.model ?? undefined,
		operation: job.operation ?? undefined,
	});
const scratchName = /^video-[a-f0-9-]{36}\.part$/;
/** Log only the scratch file name; the next startup retries it. Diagnostics get no name. */
export function unremovedScratch(name: string, record?: RecordEvent) {
	console.error(`Unable to remove leftover video scratch ${name}.`);
	record?.({ type: "app.scratch.unremoved" });
}
const absent = (error: unknown) =>
	error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ELOOP");

const identity = (s: { dev: bigint; ino: bigint; ctimeNs: bigint }) =>
	[s.dev, s.ino, s.ctimeNs].join("/");

async function matchesSavedBytes(handle: FileHandle, row: Row, signal?: AbortSignal) {
	const digest = createHash("sha256");
	const buffer = Buffer.allocUnsafe(65536);
	let offset = 0;
	while (offset < row.size) {
		signal?.throwIfAborted();
		const { bytesRead } = await handle.read(
			buffer,
			0,
			Math.min(buffer.length, row.size - offset),
			offset,
		);
		signal?.throwIfAborted();
		if (!bytesRead) return false;
		digest.update(buffer.subarray(0, bytesRead));
		offset += bytesRead;
	}
	return digest.digest("hex") === row.digest;
}

export async function syncDirectory(path: string) {
	const handle = await open(path, "r");
	try {
		await handle.sync();
	} finally {
		await handle.close();
	}
}

// Clear the claimed attempt and the intent it carried out, ending Save's phase. Remove's hold, a
// newer claim or a replaced key make this miss, so the attempt publishes nothing.
async function fence(tx: Write, id: string, token: string) {
	return Boolean(
		await tx.get(sql`UPDATE image_job SET save_attempt=NULL, save_claimed_at=NULL, save_due=NULL, save_tries=0,
			save_outcome=NULL, phase_changed_at=${Date.now()}
			WHERE id=${id} AND save_attempt=${token} AND save_hold IS NULL AND ${currentCredential} RETURNING id`),
	);
}

/**
 * The per-process verified-state cache: for one committed revision, each saved member's file
 * identity when it last verified. Keyed by the installation's connection, so a restart clears it.
 */
type Verified = { setAttempt: string; files: Map<SetPosition, FileIdentity> };
const verifiedSets = new WeakMap<object, Map<string, Verified>>();
function verifiedCache(installation: Installation) {
	let cache = verifiedSets.get(installation.use);
	if (!cache) {
		cache = new Map();
		verifiedSets.set(installation.use, cache);
	}
	return cache;
}

export function galleryStorage(installation: Installation, record?: RecordEvent) {
	const { directory, use } = installation;
	const sets = gallerySetStore(installation);
	const staging = galleryStagingStore(installation);
	const pathFor = (id: string) => join(directory, filename(id));
	const locked = <T>(work: (tx: Write) => Promise<T>) =>
		use((db) => db.transaction(work, { behavior: "immediate" }));

	const liveUpdate: Update = (statement) => use((db) => db.get(statement));
	async function markUnavailable(update: Update, row: Row) {
		await update(sql`UPDATE gallery_image SET state='unavailable' WHERE job_id=${row.job_id}
			AND state='saved' AND saved_at=${row.saved_at} AND digest=${row.digest} AND file_identity IS ${row.file_identity}`);
	}
	async function checkedVideo(
		update: Update,
		row: Row,
		metadataOnly = false,
		signal?: AbortSignal,
	) {
		try {
			const handle = await open(
				pathFor(row.job_id),
				constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
			);
			let valid = false;
			try {
				const stat = await handle.stat({ bigint: true });
				signal?.throwIfAborted();
				if (stat.isFile() && stat.size === BigInt(row.size)) {
					const signature = identity(stat);
					valid = signature === row.file_identity;
					if (!valid) {
						// HEAD cannot read payload. GET or Gallery reconciliation can verify changed metadata.
						if (metadataOnly) return null;
						const matches = await matchesSavedBytes(handle, row, signal);
						if (identity(await handle.stat({ bigint: true })) !== signature) {
							throw new Error("The saved video changed during verification.");
						}
						if (matches) {
							valid = Boolean(
								await update(sql`UPDATE gallery_image SET file_identity=${signature} WHERE job_id=${row.job_id}
								AND state='saved' AND saved_at=${row.saved_at} AND digest=${row.digest} AND file_identity IN (${row.file_identity},${signature}) RETURNING 1`),
							);
							if (!valid) return null;
						}
					}
				}
				if (valid) return { handle, size: row.size, digest: row.digest };
			} finally {
				if (!valid) await handle.close();
			}
		} catch (error) {
			if (!absent(error)) throw error;
		}
		await markUnavailable(update, row);
		return null;
	}
	// Only the row lookup holds the installation connection; the file is opened, read and
	// hashed outside it, as a video is.
	async function imageRow(id: string) {
		const row = await use((db) => db.get<Row>(sql`${withPositioned} WHERE g.job_id=${id}`));
		return row?.state === "saved" && row.mime !== "video/mp4" ? row : null;
	}
	async function checkedImage(row: Row, signal?: AbortSignal) {
		try {
			const file = await open(
				pathFor(row.job_id),
				constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
			);
			try {
				const info = await file.stat({ bigint: true });
				if (info.isFile() && info.size === BigInt(row.size)) {
					// Reclaim finished 8K covers before the next large Gallery read.
					if (row.size > galleryImageLimits.bytes) Bun.gc(true);
					const bytes = await file.readFile({ signal });
					if (hash(bytes) === row.digest) return bytes;
					const current = await memberStat(pathFor(row.job_id));
					if (current?.isFile() && !sameIdentity(info, current))
						throw new Error("The saved image changed during verification.");
				}
			} finally {
				await file.close();
			}
		} catch (error) {
			if (!absent(error)) throw error;
		}
		await markUnavailable(liveUpdate, row);
		return null;
	}
	const verified = verifiedCache(installation);
	const pathOf = (id: string, member: Pick<SavedMember, "writingAttempt" | "position">) =>
		memberPath(directory, id, member);
	/**
	 * The verified entry for this exact revision. A read of another revision gets a detached entry,
	 * so a delayed read of a retired revision never replaces its successor's.
	 */
	function verifiedEntry(id: string, setAttempt: string): Verified {
		const current = verified.get(id);
		return current?.setAttempt === setAttempt ? current : { setAttempt, files: new Map() };
	}
	/**
	 * Serve one saved member of the committed revision. Every cached member is lstat-checked and
	 * re-verified when its identity changed; the selected one verifies fully unless a HEAD finds
	 * its cached identity unchanged. Any failure makes the whole set unavailable.
	 */
	async function checkedSet(
		row: Row,
		position: SetPosition | undefined,
		mode: "read" | "head" | "export",
		signal?: AbortSignal,
	) {
		const retain = mode === "read";
		const setAttempt = row.set_attempt;
		if (!setAttempt || !row.profile) return null;
		const limit = namedProfile(row.profile).bytes;
		const saved = savedMembers(await sets.members(row.job_id, setAttempt));
		const selected =
			position === undefined ? saved[0] : saved.find((member) => member.position === position);
		if (!selected) return null;
		const entry = verifiedEntry(row.job_id, setAttempt);
		const unchanged: (() => Promise<boolean>)[] = [];
		const fresh = new Map<SetPosition, FileIdentity>();
		let bytes: Buffer | null = null;
		let valid = true;
		// Check the other cached members first, so hashing one never retains two image buffers.
		const order = [...saved.filter((member) => member !== selected), selected];
		for (const member of order) {
			const isSelected = member === selected;
			// The export hashes this member while copying it, including on a cold cache.
			if (isSelected && mode === "export" && member.size <= limit) continue;
			const cached = entry.files.get(member.position);
			const path = pathOf(row.job_id, member);
			if (!isSelected && !cached) {
				// A cover represents the whole set. Check presence even before the first
				// read of each member, leaving its digest verification lazy.
				if (position === undefined)
					unchanged.push(async () => {
						const stat = await memberStat(path);
						return Boolean(stat?.isFile() && stat.size === BigInt(member.size));
					});
				continue;
			}
			if (cached && !(isSelected && retain)) {
				const current = await memberStat(path);
				if (current?.isFile() && sameIdentity(current, cached)) {
					unchanged.push(() => memberUnchanged(path, cached, mode === "export"));
					continue;
				}
			}
			if (retain && isSelected && member.size > galleryImageLimits.bytes) Bun.gc(true);
			const file = await checkMember(path, member, limit, retain && isSelected, signal);
			if (!file) {
				valid = false;
				break;
			}
			unchanged.push(() => memberUnchanged(path, file.identity, mode === "export"));
			fresh.set(member.position, file.identity);
			if (isSelected) bytes = file.bytes;
		}
		if (valid) {
			for (const check of unchanged) {
				if (await check()) continue;
				valid = false;
				break;
			}
		}
		signal?.throwIfAborted();
		// Evict and update only the revision this read checked.
		if (!valid) {
			if (verified.get(row.job_id)?.setAttempt === setAttempt) verified.delete(row.job_id);
			await sets.unavailable(row.job_id, setAttempt);
			return null;
		}
		// Remove or replacement may have committed while file I/O was outside the connection.
		if (!(await sets.available(row.job_id, setAttempt))) return null;
		// A newer revision published since the check above keeps its own entry; a concurrent read
		// of this revision may have recorded its entry first, so merge into that one.
		const current = verified.get(row.job_id) ?? entry;
		if (current === entry) verified.set(row.job_id, entry);
		if (current.setAttempt === setAttempt)
			for (const [at, identity] of fresh) current.files.set(at, identity);
		return {
			mime: selected.mime,
			size: selected.size,
			bytes,
			digest: selected.digest,
			path: pathOf(row.job_id, selected),
		};
	}
	async function filesPresent(paths: readonly string[], sizes: readonly number[]) {
		for (const [index, path] of paths.entries()) {
			try {
				const stat = await lstat(path, { bigint: true });
				if (!stat.isFile() || stat.size !== BigInt(sizes[index])) return false;
			} catch (error) {
				if (!absent(error)) throw error;
				return false;
			}
		}
		return true;
	}
	async function markPositionedUnavailable(update: Update, id: string, header: PositionedHeader) {
		await update(sql`UPDATE gallery_image SET state='unavailable' WHERE job_id=${id} AND state='saved'
			AND EXISTS (SELECT 1 FROM gallery_positioned WHERE job_id=${id} AND attempt=${header.attempt})`);
	}
	async function checkedPositioned(
		row: Row,
		header: PositionedHeader,
		position: number,
		mode: "read" | "head" | "export",
		signal?: AbortSignal,
	) {
		const id = row.job_id;
		if (!Number.isInteger(position) || position < 1 || position > header.delivered) return null;
		const manifest = await use((db) => positionedManifest(db, id, header));
		const found =
			manifest &&
			(await positionedPresent(directory, id, manifest)) &&
			(await readPositionedText(directory, id, header)) &&
			(await readPositionedMember(directory, id, manifest, position, mode, signal));
		signal?.throwIfAborted();
		if (!found) {
			await markPositionedUnavailable(liveUpdate, id, header);
			return null;
		}
		return (await use((db) =>
			db.get(sql`SELECT 1 FROM gallery_image g JOIN gallery_positioned p ON p.job_id=g.job_id
			WHERE g.job_id=${id} AND g.state='saved' AND p.attempt=${header.attempt}`),
		))
			? found
			: null;
	}
	async function entry(update: Update, row: Row, detail = false) {
		let available = row.state === "saved";
		const members = row.set_attempt ? await sets.members(row.job_id, row.set_attempt) : undefined;
		const saved = members && savedMembers(members);
		const positioned = row.positioned_attempt
			? await use((db) => positionedHeader(db, row.job_id))
			: undefined;
		const manifest = positioned
			? await use((db) => positionedManifest(db, row.job_id, positioned))
			: null;
		const layerText =
			positioned && available && detail
				? await readPositionedText(directory, row.job_id, positioned)
				: null;
		if (available && positioned) {
			available = Boolean(
				manifest &&
					(!detail || layerText) &&
					(await positionedPresent(directory, row.job_id, manifest)),
			);
			if (!available) await markPositionedUnavailable(update, row.job_id, positioned);
		} else if (available && row.mime === "video/mp4") {
			const video = await checkedVideo(update, row);
			available = Boolean(video);
			await video?.handle.close();
		} else if (available && row.set_attempt) {
			available =
				members?.length === row.requested &&
				!!saved?.length &&
				(await filesPresent(
					saved.map((member) => pathOf(row.job_id, member)),
					saved.map(({ size }) => size),
				));
			if (!available)
				await update(sql`UPDATE gallery_image SET state='unavailable'
				WHERE job_id=${row.job_id} AND set_attempt=${row.set_attempt} AND state='saved'`);
		} else if (available) {
			try {
				const stat = await lstat(pathFor(row.job_id), { bigint: true });
				available = stat.isFile() && stat.size === BigInt(row.size);
			} catch (error) {
				if (!absent(error)) throw error;
				available = false;
			}
			if (!available) await markUnavailable(update, row);
		}
		const video = available && row.mime === "video/mp4";
		const poster =
			video && (detail ? await readPoster(directory, row) : await hasPoster(directory, row));
		return {
			...(poster && { poster: true }),
			...(detail && video && { revision: posterRevision(row) }),
			jobId: row.job_id,
			mime: row.mime,
			savedAt: row.saved_at,
			...(row.mime === "video/mp4" && { duration: row.duration }),
			...(row.video_codec &&
				row.video_colour && { codec: row.video_codec, colour: row.video_colour }),
			width: row.width,
			height: row.height,
			/** The saved file's bytes, which an image download reserves in the tab. */
			size: row.size,
			...(members &&
				saved && {
					/** The Kling series, which keeps its shipped panel wording. */
					series: isSeries({
						provider: row.job_provider,
						model: row.job_model,
						operation: row.job_operation,
					}),
					set: {
						requested: row.requested ?? members.length,
						delivered: row.delivered ?? saved.length,
						saved: saved.length,
					},
					members: members.map((member) =>
						member.state === "saved"
							? {
									position: member.position,
									state: member.state,
									mime: member.mime,
									width: member.width,
									height: member.height,
									size: member.size,
								}
							: { position: member.position, state: member.state, reason: member.reason },
					),
				}),
			...(positioned && { layerCount: positioned.delivered - 1 }),
			...(available &&
				detail &&
				layerText &&
				manifest && {
					layers: manifest.members.map(({ digest: _digest, ...member }, index) => ({
						...member,
						...layerText[index],
					})),
				}),
			available,
		};
	}
	// The caller reconciles existing clips before publication. If another clip has
	// appeared since then, verify its cached identity without hashing under the write lock.
	async function existingPublication(tx: Write, row: Row | undefined) {
		if (row?.state === "deleting") return false;
		if (row?.state !== "saved") return;
		if (row.set_attempt) return true;
		const update: Update = (statement) => tx.get(statement);
		if (row.mime === "video/mp4") {
			const video = await checkedVideo(update, row, true);
			await video?.handle.close();
			return Boolean(video);
		}
		if (await positionedHeader(tx, row.job_id)) return true;
		if ((await entry(update, row)).available) return true;
	}
	// Retired posters are unreachable by revision. Startup retries leftover files.
	async function discardPoster(name: string) {
		await rm(join(directory, name), { force: true }).catch(() => {});
	}

	async function finishRemoval(tx: Write, row: Row) {
		const id = row.job_id;
		verified.delete(id);
		if (row.mime === "video/mp4") await discardPoster(posterName(row));
		if (await positionedHeader(tx, id)) {
			await removePositionedFiles(directory, id);
			await deletePositionedManifest(tx, id);
		} else if (row.set_attempt) {
			for (const member of savedMembers(await setMembers(tx, id, row.set_attempt)))
				await rm(pathOf(id, member), { force: true });
			await deleteSetMembers(tx, id);
		} else {
			await rm(pathFor(id), { force: true });
		}
		await syncDirectory(directory);
		await tx.run(sql`DELETE FROM gallery_image WHERE job_id=${id} AND state='deleting'`);
	}

	/**
	 * Fence, decide against the committed row, write, then retire the replaced revision's files
	 * after commit. Each unlink first checks the committed revision does not reference the file.
	 */
	function setPublisher(
		id: string,
		token: string,
		decide: (previous: Row | undefined) => "write" | "kept" | "fenced",
	): SetPublisher {
		return async (write, set, seeds) => {
			let retired: SavedMember[] = [];
			let wrote = false;
			const result = await locked<Publication>(async (tx) => {
				if (!(await fence(tx, id, token))) return "fenced";
				const previous = await tx.get<Row>(rowQuery(id));
				const decision = decide(previous);
				if (decision !== "write") return decision === "kept" ? "saved" : "fenced";
				if (previous?.set_attempt)
					retired = savedMembers(await setMembers(tx, id, previous.set_attempt));
				await write(tx);
				wrote = true;
				return "saved";
			}).catch(async (error): Promise<Publication> => {
				// A lost commit reply can still publish the exact replacement and retire its predecessor.
				if (await sets.published(id, token).catch(() => false)) {
					wrote = true;
					return "saved";
				}
				throw error;
			});
			if (wrote) {
				const previous = verified.get(id);
				const entry: Verified = { setAttempt: token, files: new Map(seeds) };
				// A carried member keeps its file, so its verified identity carries too.
				for (const member of savedMembers(set.members)) {
					const known = previous?.files.get(member.position);
					const before = retired.find((old) => old.position === member.position);
					if (
						known &&
						!entry.files.has(member.position) &&
						before?.writingAttempt === member.writingAttempt
					)
						entry.files.set(member.position, known);
				}
				verified.set(id, entry);
				const kept = new Set(
					savedMembers(set.members).map((member) =>
						fileKey(member.writingAttempt, member.position),
					),
				);
				await unlinkUnreferenced(
					installation,
					id,
					retired.filter((member) => !kept.has(fileKey(member.writingAttempt, member.position))),
				);
			}
			return result;
		};
	}

	// A poster must never trigger digest recovery or open the original for reading.
	async function posterRow(tx: Pick<Write, "get">, id: string) {
		const row = await tx.get<Row>(rowQuery(id));
		if (row?.mime !== "video/mp4" || row.state !== "saved") return null;
		const stat = await lstat(pathFor(id), { bigint: true }).catch(() => null);
		return stat?.isFile() && stat.size === BigInt(row.size) && identity(stat) === row.file_identity
			? row
			: null;
	}
	return {
		poster: (id: string) =>
			use(async (tx) => {
				const row = await posterRow(tx, id);
				return row ? readPoster(directory, row) : null;
			}),
		needsPoster: (id: string, revision: string) =>
			use(async (tx) => {
				const row = await posterRow(tx, id);
				return row && posterRevision(row) === revision && !(await readPoster(directory, row));
			}),
		savePoster: (id: string, revision: string, bytes: Buffer, signal: AbortSignal) =>
			locked(async (tx) => {
				const row = await posterRow(tx, id);
				signal.throwIfAborted();
				return row && posterRevision(row) === revision
					? publishPoster(directory, row, bytes)
					: false;
			}),
		/** The members a committed revision lists. */
		setMembers: sets.members,
		/** The committed set revision, if the job has a saved set. */
		setHeader: sets.header,
		/**
		 * The saved members of the job's unavailable set whose final files still pass their size and
		 * SHA-256 check, each checked within `slot`. Download again carries them forward. Only a
		 * missing or mismatched file is left out; any other check error, or a file replaced after
		 * its hash, rejects, so the try publishes nothing and retires no predecessor file it could
		 * not check.
		 */
		async intactMembers(
			id: string,
			contract: SetSave,
			signal: AbortSignal,
			slot: <T>(work: () => Promise<T>) => Promise<T>,
		) {
			const row = await use((db) =>
				db.get<Row>(sql`SELECT * FROM gallery_image
					WHERE job_id=${id} AND state='unavailable' AND set_attempt IS NOT NULL`),
			);
			if (!row?.set_attempt || row.profile !== contract.profile) return [];
			const limit = namedProfile(contract.profile).bytes;
			const intact: SavedMember[] = [];
			for (const member of savedMembers(await sets.members(id, row.set_attempt))) {
				if (member.position > contract.count || !contract.mimes.includes(member.mime)) continue;
				const path = pathOf(id, member);
				const unchanged = await slot(async () => {
					const file = await checkMember(path, member, limit, false, signal);
					signal.throwIfAborted();
					if (!file) return false;
					if (!(await file.unchanged()))
						throw new Error("The saved image set changed during verification.");
					return true;
				});
				if (unchanged) intact.push(member);
			}
			return intact;
		},
		async recover() {
			// An orphan must be removed before admission unless there is a durable staging charge.
			// An unavailable single still has a Gallery owner if its old file cannot be removed.
			const charged = new Set((await staging.charged()).map(({ job_id }) => hash(job_id)));
			await locked(async (tx) => {
				const rows = await tx.all<Row>(sql`SELECT * FROM gallery_image`);
				const published = new Set<string>();
				const unavailable = new Set<string>();
				for (const row of rows) {
					if (row.state === "deleting") await finishRemoval(tx, row);
					else if (row.set_attempt) {
						// Each member's file keeps the name of the try that wrote it.
						for (const member of savedMembers(await setMembers(tx, row.job_id, row.set_attempt)))
							published.add(memberName(row.job_id, member.writingAttempt, member.position));
					} else {
						const positioned = await positionedHeader(tx, row.job_id);
						if (positioned) {
							for (const name of positionedFiles(row.job_id, positioned)) published.add(name);
						} else {
							const current = await entry(
								(statement) => tx.get(statement),
								row,
								row.mime === "video/mp4",
							);
							(current.available ? published : unavailable).add(filename(row.job_id));
							if (current.poster) published.add(posterName(row));
						}
					}
				}
				for (const file of await readdir(directory, { withFileTypes: true })) {
					if (
						posterFilename.test(file.name) &&
						!published.has(file.name) &&
						(file.isFile() || file.isSymbolicLink())
					) {
						await discardPoster(file.name);
						continue;
					}
					const jobHash = imageFileJobHash(file.name);
					if ((file.isFile() || file.isSymbolicLink()) && jobHash && !published.has(file.name)) {
						await rm(join(directory, file.name), { force: true }).catch((error: unknown) => {
							if (!charged.has(jobHash) && !unavailable.has(file.name)) throw error;
						});
					}
					// No attempt survives a restart, so every video scratch file is left over.
					else if (scratchName.test(file.name))
						await rm(join(directory, file.name), { force: true }).catch(() =>
							unremovedScratch(file.name, record),
						);
				}
				await syncDirectory(directory);
			});
		},
		/** Called under Retry's write transaction while the unavailable row still owns this path. */
		async retireUnavailableFile(row: UnavailableFile) {
			try {
				if (row.mime === "video/mp4") await discardPoster(posterName(row));
				await rm(pathFor(row.job_id), { force: true });
				await syncDirectory(directory);
				return true;
			} catch {
				return false;
			}
		},
		/** Account for all a finished attempt's files before reducing its durable staging charge. */
		reconcileImageStaging(charge: StagingCharge, retained: readonly string[], bytes: number) {
			return locked(async (tx) => {
				if (!(await canReconcileStaging(tx, charge))) return false;
				const { job_id: id } = charge;
				const preserved = new Set(retained);
				const row = await tx.get<Row>(rowQuery(id));
				if (row?.set_attempt) {
					for (const member of savedMembers(await setMembers(tx, id, row.set_attempt)))
						preserved.add(memberName(id, member.writingAttempt, member.position));
				} else if (row) {
					const positioned = await positionedHeader(tx, id);
					if (positioned) for (const name of positionedFiles(id, positioned)) preserved.add(name);
					else preserved.add(filename(id));
				}
				const jobHash = hash(id);
				for (const name of await readdir(directory))
					if (imageFileJobHash(name) === jobHash && !preserved.has(name))
						await rm(join(directory, name), { force: true });
				// Earlier cleanup may already have unlinked the files. Persist those removals too.
				await syncDirectory(directory);
				await reconcileStagingCharge(tx, id, bytes);
				return true;
			});
		},
		/** The private scratch path of a claimed video attempt. */
		scratchPath: (token: string) => join(directory, `video-${token}.part`),
		async list() {
			const rows = await use((db) =>
				db.all<Row>(sql`${withJob} WHERE g.state != 'deleting' ORDER BY g.saved_at DESC, g.job_id`),
			);
			const entries = [];
			for (const row of rows) entries.push(await entry(liveUpdate, row));
			return entries;
		},
		async get(id: string, view: "detail" | "tile" = "detail") {
			const row = await use((db) => db.get<Row>(sql`${withJob} WHERE g.job_id=${id}`));
			return row && row.state !== "deleting"
				? entry(liveUpdate, row, view === "detail" || row.mime !== "video/mp4")
				: null;
		},
		/** Whether a job is the Kling series, whose downloads keep their panel names. */
		async series(id: string) {
			const job = await use((db) =>
				db.get<{ provider: string; model: string; operation: string | null }>(
					sql`SELECT provider, model, operation FROM image_job WHERE id=${id}`,
				),
			);
			return Boolean(job && isSeries(job));
		},
		positionedAttempt(id: string, token: string, count: number) {
			const save = positionedAttempt(directory, id, token, count);
			return {
				signal: save.signal,
				cancel: save.cancel,
				stage: save.stage,
				async publish(proceed: () => void) {
					const { header, members } = await save.finish();
					await syncDirectory(directory);
					return locked<Publication>(async (tx) => {
						if (!(await fence(tx, id, token))) return "fenced";
						const previous = await tx.get<Row>(sql`${withPositioned} WHERE g.job_id=${id}`);
						if (
							previous &&
							(!previous.positioned_attempt ||
								previous.state === "deleting" ||
								previous.set_attempt)
						)
							return "fenced";
						if (previous?.state === "saved") return "saved";
						// The charge outlives the swap. Reconciliation removes the retired files while
						// preserving the replacement named by the committed manifest.
						await writePositionedManifest(tx, id, header, members);
						proceed();
						return "saved";
					}).catch(async (error): Promise<Publication> => {
						if ((await use((db) => positionedHeader(db, id)).catch(() => null))?.attempt === token)
							return "saved";
						throw error;
					});
				},
			};
		},
		/** Automatic Save: publish under the claim's fence, never over a saved item. */
		imageSetAttempt(id: string, token: string, contract: SetSave) {
			return imageSetAttempt(
				installation,
				id,
				token,
				contract,
				setPublisher(id, token, (previous) => {
					if (previous?.state === "deleting") return "fenced";
					if (previous?.state === "saved") return "kept";
					return "write";
				}),
				() => syncDirectory(directory),
			);
		},
		/**
		 * Retry missing positions: publish a new revision only while `revision` is still the
		 * committed one, carrying its saved members forward unchanged.
		 */
		missingAttempt(id: string, token: string, contract: SetSave, revision: string) {
			return imageSetAttempt(
				installation,
				id,
				token,
				contract,
				setPublisher(id, token, (previous) =>
					previous?.state === "saved" && previous.set_attempt === revision ? "write" : "fenced",
				),
				() => syncDirectory(directory),
				true,
			);
		},
		publish(id: string, token: string, bytes: Buffer, info: ImageInfo) {
			return locked(async (tx): Promise<Publication> => {
				if (!(await fence(tx, id, token))) return "fenced";
				const existing = await existingPublication(tx, await tx.get<Row>(rowQuery(id)));
				if (existing !== undefined) return existing ? "saved" : "fenced";
				const path = pathFor(id);
				// The write transaction excludes another publisher and the startup sweep.
				// Clear a partial write from an interrupted Save before reusing this name.
				await rm(path, { force: true });
				const file = await open(path, "wx", 0o600);
				try {
					try {
						await file.writeFile(bytes);
						await file.sync();
					} finally {
						await file.close();
					}
					await syncDirectory(directory);
					await tx.run(sql`INSERT OR REPLACE INTO gallery_image
						(job_id,state,mime,width,height,size,digest,saved_at) VALUES
						(${id},'saved',${info.mime},${info.width},${info.height},${bytes.length},${hash(bytes)},${Date.now()})`);
					return "saved";
				} catch (error) {
					await rm(path, { force: true });
					throw error;
				}
			});
		},
		publishVideo(
			id: string,
			scratch: string,
			token: string,
			info: Omit<VideoInfo, "tracks"> & { size: number; digest: string },
		) {
			return locked(async (tx): Promise<Publication> => {
				if (!(await fence(tx, id, token))) return "fenced";
				const existing = await existingPublication(tx, await tx.get<Row>(rowQuery(id)));
				if (existing !== undefined) return existing ? "saved" : "fenced";
				const path = pathFor(id);
				await rename(scratch, path);
				try {
					const signature = identity(await lstat(path, { bigint: true }));
					await syncDirectory(directory);
					await tx.run(sql`INSERT OR REPLACE INTO gallery_image
						(job_id,state,mime,width,height,size,digest,saved_at,duration,file_identity,video_codec,video_colour)
						VALUES (${id},'saved','video/mp4',${info.width},${info.height},${info.size},${info.digest},${Date.now()},
						${info.duration},${signature},${info.codec ?? null},${info.colour ?? null})`);
					return "saved";
				} catch (error) {
					await rm(path, { force: true });
					throw error;
				}
			});
		},
		/** Pin one original and publish its copy only while the same revision is current. */
		async exportSource(id: string, signal: AbortSignal, position?: SetPosition) {
			const row = await use((db) => db.get<Row>(sql`${withJob} WHERE g.job_id=${id}`));
			if (row?.state !== "saved") return null;
			if (position === undefined && (row.set_attempt || row.positioned_attempt)) return null;
			const header = row.positioned_attempt
				? await use((db) => positionedHeader(db, id))
				: undefined;
			if (row.positioned_attempt && header?.attempt !== row.positioned_attempt) return null;
			const source = row.set_attempt
				? await checkedSet(row, position, "export", signal)
				: header && position !== undefined
					? await checkedPositioned(row, header, position, "export", signal)
					: position === undefined
						? { path: pathFor(id), mime: row.mime, size: row.size, digest: row.digest }
						: null;
			if (!source) return null;
			return {
				...source,
				positioned: Boolean(header),
				series: isSeries({
					provider: row.job_provider,
					model: row.job_model,
					operation: row.job_operation,
				}),
				async unavailable() {
					if (row.set_attempt) await sets.unavailable(id, row.set_attempt);
					else if (header) await markPositionedUnavailable(liveUpdate, id, header);
					else await markUnavailable(liveUpdate, row);
				},
				publish: (identity: FileIdentity, commit: () => Promise<string>) =>
					use(async (db) => {
						const current =
							await db.get(sql`${withPositioned} WHERE g.job_id=${id} AND g.state='saved'
						AND g.digest=${row.digest} AND g.saved_at=${row.saved_at}
						AND g.set_attempt IS ${row.set_attempt} AND p.attempt IS ${row.positioned_attempt}`);
						if (!current) return null;
						const path = await commit();
						if (row.set_attempt && position !== undefined) {
							// A cold export verifies the selected member while copying. Merge
							// with sibling reads only after confirming the same saved revision.
							const entry = verifiedEntry(id, row.set_attempt);
							entry.files.set(position, identity);
							verified.set(id, entry);
						}
						return path;
					}),
			};
		},
		async imageRevision(id: string) {
			const row = await imageRow(id);
			if (!row) return null;
			const attempt = row.set_attempt ?? row.positioned_attempt;
			if (attempt) return { revision: hash(JSON.stringify([id, attempt])), multiple: true };
			try {
				const stat = await lstat(pathFor(id), { bigint: true });
				if (stat.isFile() && stat.size === BigInt(row.size))
					return {
						revision: hash(JSON.stringify([id, row.saved_at, row.digest, identity(stat)])),
						multiple: false,
					};
			} catch (error) {
				if (!absent(error)) throw error;
			}
			await markUnavailable(liveUpdate, row);
			return null;
		},
		async openVideo(
			id: string,
			metadataOnly = false,
			revision: string | null = null,
			signal?: AbortSignal,
		) {
			const row = await use((db) => db.get<Row>(rowQuery(id)));
			return row?.state === "saved" &&
				row.mime === "video/mp4" &&
				(revision === null || revision === posterRevision(row))
				? checkedVideo(liveUpdate, row, metadataOnly, signal)
				: null;
		},
		/**
		 * A saved image's bytes after its digest check, or null once it is unavailable. An abort of
		 * `signal` stops the file read and rejects; the image stays available.
		 */
		async read(id: string, signal?: AbortSignal, position?: SetPosition) {
			const row = await imageRow(id);
			if (row?.set_attempt) {
				const result = await checkedSet(row, position, "read", signal);
				return result?.bytes ? { mime: result.mime, bytes: result.bytes } : null;
			}
			const positioned = row?.positioned_attempt && (await use((db) => positionedHeader(db, id)));
			if (row && positioned) {
				const result = await checkedPositioned(row, positioned, position ?? 1, "read", signal);
				return result?.bytes
					? { mime: result.mime, bytes: result.bytes, positioned: true as const }
					: null;
			}
			if (position !== undefined) return null;
			const bytes = row && (await checkedImage(row, signal));
			return row && bytes ? { mime: row.mime as ImageInfo["mime"], bytes } : null;
		},
		/** A saved image's type and size. For an image set, check the member without retaining bytes. */
		async headImage(
			id: string,
			withReadSlot: (work: () => ReturnType<typeof checkedSet>) => ReturnType<typeof checkedSet>,
			signal?: AbortSignal,
			position?: SetPosition,
		) {
			const row = await imageRow(id);
			if (!row) return null;
			if (row.set_attempt) {
				const result = await withReadSlot(() => checkedSet(row, position, "head", signal));
				return result && { mime: result.mime, size: result.size };
			}
			const positioned = row.positioned_attempt && (await use((db) => positionedHeader(db, id)));
			if (positioned) {
				const result = await withReadSlot(() =>
					checkedPositioned(row, positioned, position ?? 1, "head", signal),
				);
				return result && { mime: result.mime, size: result.size, positioned: true as const };
			}
			if (position !== undefined) return null;
			try {
				const stat = await lstat(pathFor(id), { bigint: true });
				if (stat.isFile() && stat.size === BigInt(row.size))
					return { mime: row.mime as ImageInfo["mime"], size: row.size };
			} catch (error) {
				if (!absent(error)) throw error;
			}
			await markUnavailable(liveUpdate, row);
			return null;
		},
		async remove(id: string, onRemovalCommitted?: (id: string) => Promise<void>) {
			verified.delete(id);
			// Commit deletion intent before unlink. Recovery completes either remaining step.
			// The hold keeps automatic Save from restoring the item; it fences any active attempt.
			await locked(async (tx) => {
				await tx.run(sql`UPDATE image_job SET save_hold='removed', save_due=NULL, save_attempt=NULL,
					save_claimed_at=NULL
					WHERE id=${id}`);
				await cancelMissingRetry(tx, id);
				await tx.run(sql`UPDATE gallery_image SET state='deleting' WHERE job_id=${id}`);
			});
			// Cancel in-memory Save after the intent commits, outside both storage transactions.
			if (onRemovalCommitted) await onRemovalCommitted(id);
			return locked(async (tx) => {
				const row = await tx.get<Row>(rowQuery(id));
				if (row?.state !== "deleting") return false;
				await finishRemoval(tx, row);
				return true;
			});
		},
	};
}
