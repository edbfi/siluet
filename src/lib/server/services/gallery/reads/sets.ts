import type { SetPosition, SetSave } from "../../../../shared/gallery/image-set";
import { galleryImageLimits, namedProfile } from "../../../../shared/gallery/limits";
import { type GalleryRow, unavailableSet } from "../../../db/gallery-items";
import { type gallerySetStore, type SavedMember, savedMembers } from "../../../db/gallery-set";
import type { Installation } from "../../../db/installation";
import {
	type BeforeImageBuffer,
	checkMember,
	type FileIdentity,
	memberStat,
	memberUnchanged,
	sameIdentity,
} from "../file-integrity";
import { memberPath } from "../image-set";

/**
 * The per-process verified-state cache: for one committed revision, each saved member's file
 * identity when it last verified. Keyed by the installation's connection, so a restart clears it.
 */
type Verified = { setAttempt: string; files: Map<SetPosition, FileIdentity> };
const verifiedSets = new WeakMap<Installation["use"], Map<string, Verified>>();
function verifiedCache(installation: Installation) {
	let cache = verifiedSets.get(installation.use);
	if (!cache) {
		cache = new Map();
		verifiedSets.set(installation.use, cache);
	}
	return cache;
}

export function verifiedSetReader(
	installation: Installation,
	sets: ReturnType<typeof gallerySetStore>,
) {
	const { directory, use } = installation;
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
		row: GalleryRow,
		position: SetPosition | undefined,
		mode: "read" | "head" | "export",
		signal?: AbortSignal,
		beforeBuffer?: BeforeImageBuffer,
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
			const file = await checkMember(
				path,
				member,
				limit,
				retain && isSelected,
				signal,
				undefined,
				beforeBuffer,
			);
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

	return {
		checkedSet,
		discard: (id: string) => verified.delete(id),
		published(
			id: string,
			token: string,
			seeds: ReadonlyMap<SetPosition, FileIdentity>,
			members: readonly SavedMember[],
			retired: readonly SavedMember[],
		) {
			const previous = verified.get(id);
			const entry: Verified = { setAttempt: token, files: new Map(seeds) };
			// A carried member keeps its file, so its verified identity carries too.
			for (const member of members) {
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
		},
		exported(id: string, setAttempt: string, position: SetPosition, identity: FileIdentity) {
			const entry = verifiedEntry(id, setAttempt);
			entry.files.set(position, identity);
			verified.set(id, entry);
		},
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
			const row = await use((db) => unavailableSet(db, id));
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
	};
}
