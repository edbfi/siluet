// Automatic Save for an ordered set (multi-output image sets spec, "Result, Save and Gallery").
// Members download serially in one image transfer slot, each verified in the shared
// verification slot, and every position ends with a final outcome before one manifest publishes.

import { rm } from "node:fs/promises";
import type {
	MemberOutcome,
	MemberReason,
	SetPosition,
	SetSave,
} from "../../../shared/gallery/image-set";
import { memberReasons } from "../../../shared/gallery/image-set";
import { type GalleryProfile, largeProfile, namedProfile } from "../../../shared/gallery/limits";
import type { SetDelivery } from "../jobs/tracking";
import { DeliveryPolicyError, type downloadImage, type Transport } from "./download";
import { type StagedMember, stagedIntact } from "./image-set";
import type { createSlots } from "./slots";
import type { galleryStorage } from "./storage";
import {
	DamagedGalleryImage,
	UnsupportedGalleryFormat,
	UnsupportedGalleryImage,
	type verifyImage,
} from "./verify-image";

const MiB = 1024 * 1024;
/** Bytes all sets waiting between tries may retain together (D9 budget). */
export const retentionLimit = 1_200 * MiB;

type Gap = Exclude<MemberOutcome, { state: "saved" }>;
export const gap = (position: SetPosition, reason: MemberReason): Gap => ({
	position,
	state: memberReasons[reason],
	reason,
});

/**
 * A set's verified members and final outcomes kept between tries, in this process only, with
 * the delivery they came from.
 */
type Retained = {
	contract: SetSave;
	delivery: SetDelivery;
	members: StagedMember[];
	gaps: Gap[];
	bytes: number;
	/** An expiry pass could not check the predecessor files: the next waits for the backoff. */
	deferred?: boolean;
};

/** What a set's try ended in. */
export type SetTry =
	| { kind: "published"; publication: "saved" | "fenced" }
	/** No member saved: Download failed, with every position's outcome. */
	| { kind: "failed"; outcome: string }
	/** A transient failure with tries left: verified members stay for the next try. */
	| { kind: "retry" }
	/** The links expired before any member saved: the intent expires as before. */
	| { kind: "expired" };

/** Whether a decoded or delivered member is final: another download cannot change it. */
function finalReason(error: unknown): MemberReason | null {
	if (error instanceof DeliveryPolicyError) return "link";
	if (error instanceof DamagedGalleryImage) return "decode";
	// A GIF, HEIF or TIFF is a type no set saves; staging refuses one outside the contract.
	if (error instanceof UnsupportedGalleryFormat) return "mime";
	if (error instanceof UnsupportedGalleryImage) return "profile";
	return null;
}

/** Rolls back a Retry missing positions publication whose links expired during it. */
class LinksExpired extends Error {}

type Entry = SetDelivery["set"][number];
const usable = (entry: Entry) => entry !== null && !("failed" in entry) && entry.url !== null;

/**
 * Positions the links deliver, together with those a member saved from an earlier read or a
 * carried file holds, so a revision never lists more saved than delivered.
 */
function delivered(
	links: SetDelivery,
	contract: SetSave,
	save: ReturnType<ReturnType<typeof galleryStorage>["imageSetAttempt"]>,
) {
	const gaps = new Set(save.gaps().map((outcome) => outcome.position));
	let count = 0;
	for (let position = 1; position <= contract.count; position++) {
		const entry = links.set[position - 1] ?? null;
		const saved = save.has(position) && !gaps.has(position);
		if (saved || (entry !== null && !("failed" in entry))) count++;
	}
	return count;
}

/**
 * Collects before every member's fetch, so neither this set's previous member nor a buffer left
 * by the slot's last save is still held. Dropping a buffer from scope frees nothing until the
 * collector runs: without a collection, two concurrent sets of 257 MiB 8K members peaked about
 * 600 MiB above two single 8K saves (`budget.qualification.test.ts`, multi-output image sets S3).
 */
function collectBeforeFetch() {
	Bun.gc(true);
}

/**
 * A later read (such as Refresh) during the backoff may list fewer positions or no usable link
 * for one. Such a position keeps the link observed earlier, so nothing delivered becomes
 * undelivered and no usable link becomes unavailable.
 */
export function observed(earlier: SetDelivery, later: SetDelivery): SetDelivery {
	// A sparse Refresh may fill gaps only in a delivery for the same acknowledged task.
	if (earlier.taskId !== later.taskId) return later;
	const length = Math.max(earlier.set.length, later.set.length);
	return {
		...later,
		set: Array.from({ length }, (_, at): Entry => {
			const before = earlier.set[at] ?? null;
			const after = later.set[at] ?? null;
			if (after === null || (!("failed" in after) && after.url === null && usable(before)))
				return before;
			return after;
		}),
	};
}

export function createSetSave({
	stopped,
	storage,
	verification,
	transport,
	transferImage,
	verify,
	signal,
	limit = retentionLimit,
}: {
	storage: ReturnType<typeof galleryStorage>;
	verification: ReturnType<typeof createSlots>;
	transport: Transport;
	transferImage: typeof downloadImage;
	stopped?: (id: string, token: string) => Promise<boolean>;
	verify: typeof verifyImage;
	signal: AbortSignal;
	limit?: number;
}) {
	const fetchMember = (
		id: string,
		token: string,
		url: string,
		profile: ReturnType<typeof namedProfile>,
	) =>
		transferImage(
			url,
			transport,
			signal,
			profile,
			undefined,
			stopped && (() => stopped(id, token)),
		);
	const retention = new Map<string, Retained>();
	/** Saved members so far of each set whose try is running. */
	const running = new Map<string, { saved: number; requested: number }>();
	/** Retained bytes of a running set while its predecessor files are checked, before it adopts them. */
	const checking = new Map<string, number>();
	const charged = () =>
		[...retention.values()].reduce((sum, entry) => sum + entry.bytes, 0) +
		[...checking.values()].reduce((sum, bytes) => sum + bytes, 0);
	/** Checked inside a publication just before commit: a shutdown rolls the manifest back. */
	const stopping = () => signal.throwIfAborted();

	function verifyMember(bytes: Buffer, profile: GalleryProfile) {
		return verification.run(signal, () => {
			// Transfer chunks and earlier decodes can become collectible while this member
			// downloads or waits for the slot. Reclaim them before allocating the 8K raster.
			if (profile === largeProfile) Bun.gc(true);
			return verify(bytes, profile);
		});
	}

	async function unlink(members: readonly StagedMember[]) {
		for (const member of members) await rm(member.staged, { force: true }).catch(() => {});
	}

	/** Re-check each retained member's size and SHA-256; a mismatch is unlinked. */
	async function intact(entry: Retained, expiring: boolean) {
		const bytes = namedProfile(entry.contract.profile).bytes;
		const kept: StagedMember[] = [];
		for (const member of entry.members) {
			if (await verification.run(signal, () => stagedIntact(member, bytes, signal)))
				kept.push(member);
			else
				await rm(member.staged, { force: true }).catch((error: unknown) => {
					// An admitted retry fails this try if it cannot remove the old file. The full
					// staging charge stays until reconciliation verifies cleanup.
					// Expiry writes no replacement and may publish the other verified members.
					if (!expiring) throw error;
				});
		}
		return kept;
	}

	/** A shutdown during the re-check still unlinks every retained member at once. */
	async function intactOrUnlink(entry: Retained, expiring = false) {
		try {
			return await intact(entry, expiring);
		} catch (error) {
			await unlink(entry.members);
			throw error;
		}
	}

	/** Unlink an entry's members, then stop charging them. */
	async function forget(id: string, entry: Retained) {
		try {
			await unlink(entry.members);
		} finally {
			if (retention.get(id) === entry) retention.delete(id);
		}
	}

	/**
	 * Download again over an unavailable set: each member of that revision whose final file still
	 * passes its size and SHA-256 check carries forward with its writing try, so only the rest
	 * are fetched and a failed transfer cannot retire an intact file. A check that cannot finish
	 * runs before any retained member is adopted: it puts `entry` back in retention, members and
	 * charge intact, for a later pass; only a shutdown unlinks them.
	 */
	async function intactFiles(id: string, contract: SetSave, entry: Retained | undefined) {
		// A running set's retained members stay charged while its predecessor files are checked, so a
		// failed check can put them back within the cap. Adopted members then count as the running set's.
		if (entry && !retention.has(id)) checking.set(id, entry.bytes);
		try {
			return await storage.intactMembers(id, contract, signal, (work) =>
				verification.run(signal, work),
			);
		} catch (error) {
			if (entry && signal.aborted) await forget(id, entry);
			else if (entry) retention.set(id, entry);
			throw error;
		} finally {
			checking.delete(id);
		}
	}

	function outcomeOf(contract: SetSave, count: number, gaps: readonly Gap[]) {
		return JSON.stringify({
			requested: contract.count,
			delivered: count,
			saved: 0,
			members: [...gaps].sort((a, b) => a.position - b.position),
		});
	}

	return {
		retained: (id: string) => retention.has(id),
		retainedMembers: (id: string): readonly StagedMember[] => retention.get(id)?.members ?? [],
		/** Whether the set's last expiry pass failed, so the next one waits for its backoff. */
		deferred: (id: string) => retention.get(id)?.deferred === true,
		progress: (id: string) => running.get(id) ?? null,
		/** Bytes retained by sets not running, or checking predecessor files before adopting them (D9). */
		charged,
		/** Remove, key replacement, a hold or shutdown: drop the entry and unlink at once. */
		async discard(id: string) {
			const entry = retention.get(id);
			if (entry) await forget(id, entry);
		},
		ids: () => [...retention.keys()],

		/** One try under the claim; on the last, a transfer still failing is final. */
		async run(
			id: string,
			token: string,
			contract: SetSave,
			delivery: SetDelivery,
			lastTry: boolean,
			linkExpired: () => boolean,
		): Promise<SetTry> {
			const profile = namedProfile(contract.profile);
			// A running set is not charged against the others' retention once it adopts its members.
			const entry = retention.get(id);
			retention.delete(id);
			const save = storage.imageSetAttempt(id, token, contract);
			const progress = { saved: 0, requested: contract.count };
			running.set(id, progress);
			const links = entry ? observed(entry.delivery, delivery) : delivery;
			try {
				// A position a later read delivered is no longer undelivered; the links decide it again.
				for (const final of entry?.gaps ?? [])
					if (final.reason !== "undelivered") save.settle(final);
				const carried = await intactFiles(id, contract, entry);
				if (entry) for (const member of await intactOrUnlink(entry)) save.adopt(member);
				for (const member of carried) if (!save.has(member.position)) save.carry(member);
				progress.saved = save.saved();
				const transient: SetPosition[] = [];
				let expired = false;
				let fetched = false;
				for (let position = 1; position <= contract.count; position++) {
					if (save.has(position)) continue;
					const item = links.set[position - 1];
					// This member and every later unresolved one, with no further request.
					if (item && !("failed" in item) && item.url !== null && !expired) expired = linkExpired();
					if (!item) save.settle(gap(position, "undelivered"));
					else if ("failed" in item) save.settle(gap(position, "provider"));
					else if (item.url === null) save.settle(gap(position, "link"));
					else if (expired) save.settle(gap(position, "expired"));
					else {
						collectBeforeFetch();
						fetched = true;
						try {
							const bytes = await fetchMember(id, token, item.url, profile);
							const info = await verifyMember(bytes, profile);
							signal.throwIfAborted();
							await save.stage(position, bytes, info);
							progress.saved = save.saved();
						} catch (error) {
							signal.throwIfAborted();
							const reason = finalReason(error);
							if (reason) save.settle(gap(position, reason));
							else transient.push(position);
						}
					}
				}
				// A shutdown during the last member's staging publishes nothing.
				signal.throwIfAborted();
				// Links that expired by the end of a fetch, even one refused for good, count as expired.
				// A transfer that failed as they expired cannot succeed on another try.
				if (fetched && linkExpired()) {
					for (const position of transient.splice(0)) save.settle(gap(position, "expired"));
					expired = true;
				}
				// Links that expired before any member saved expire the intent; no try counts.
				if (expired && !save.saved()) return { kind: "expired" };
				if (transient.length && !lastTry) {
					// Admit verified members in position order within the shared budget.
					let total = charged();
					const keep: StagedMember[] = [];
					for (const member of save.staged().sort((a, b) => a.position - b.position)) {
						if (total + member.size > limit) break;
						keep.push(member);
						total += member.size;
					}
					save.release(keep);
					retention.set(id, {
						contract,
						delivery: links,
						members: keep,
						gaps: save.gaps(),
						bytes: keep.reduce((sum, member) => sum + member.size, 0),
					});
					return { kind: "retry" };
				}
				for (const position of transient) save.settle(gap(position, "transfer"));
				const count = delivered(links, contract, save);
				if (!save.saved())
					return { kind: "failed", outcome: outcomeOf(contract, count, save.gaps()) };
				return { kind: "published", publication: await save.publish(count, stopping) };
			} finally {
				running.delete(id);
				await save.cleanup();
			}
		},

		/**
		 * The link expired before or during a try: every unresolved position is unavailable, and the
		 * retained members that pass their re-check publish with no request and no transfer slot.
		 * Null when nothing was retained, so the intent expires as before.
		 */
		async expire(id: string, token: string): Promise<SetTry | null> {
			const entry = retention.get(id);
			if (!entry) return null;
			// The entry stays charged until it publishes or unlinks its members.
			const carried = await intactFiles(id, entry.contract, entry).catch((error: unknown) => {
				entry.deferred = true;
				throw error;
			});
			const save = storage.imageSetAttempt(id, token, entry.contract);
			try {
				for (const final of entry.gaps) save.settle(final);
				for (const member of await intactOrUnlink(entry, true)) save.adopt(member);
				for (const member of carried) if (!save.has(member.position)) save.carry(member);
				for (let position = 1; position <= entry.contract.count; position++)
					if (!save.has(position)) save.settle(gap(position, "expired"));
				if (!save.saved()) return null;
				signal.throwIfAborted();
				return {
					kind: "published",
					publication: await save.publish(
						delivered(entry.delivery, entry.contract, save),
						stopping,
					),
				};
			} finally {
				// The members stay charged until cleanup has unlinked any it did not publish.
				try {
					await save.cleanup();
				} finally {
					if (retention.get(id) === entry) retention.delete(id);
				}
			}
		},

		/**
		 * Retry missing positions: fetch only the committed revision's unavailable positions and
		 * publish a new revision if any outcome changed while `revision` is still committed. Once the
		 * links expire it fetches and publishes nothing more.
		 */
		async missing(
			id: string,
			token: string,
			contract: SetSave,
			revision: { setAttempt: string; delivered: number },
			delivery: SetDelivery,
			linkExpired: () => boolean,
		) {
			const profile = namedProfile(contract.profile);
			const members = await storage.setMembers(id, revision.setAttempt);
			const save = storage.missingAttempt(id, token, contract, revision.setAttempt);
			let changed = false;
			try {
				for (const member of members) {
					if (member.state === "saved") save.carry(member);
					else if (member.state !== "unavailable") save.settle(member);
					else {
						const item = delivery.set[member.position - 1];
						const url = item && !("failed" in item) ? item.url : null;
						if (url === null) {
							save.settle(member);
							continue;
						}
						if (linkExpired()) return null;
						collectBeforeFetch();
						try {
							const bytes = await fetchMember(id, token, url, profile);
							const info = await verifyMember(bytes, profile);
							signal.throwIfAborted();
							await save.stage(member.position, bytes, info);
							changed = true;
						} catch (error) {
							signal.throwIfAborted();
							const reason = finalReason(error);
							// A deterministic refusal is final; a link or transfer failure stays unavailable.
							if (reason && reason !== "link") {
								save.settle(gap(member.position, reason));
								changed = true;
							} else save.settle(member);
						}
					}
				}
				signal.throwIfAborted();
				if (!changed || linkExpired()) return null;
				// The links may expire, or shutdown begin, during the renames or the manifest write.
				return await save.publish(revision.delivered, () => {
					stopping();
					if (linkExpired()) throw new LinksExpired();
				});
			} catch (error) {
				if (error instanceof LinksExpired) return null;
				throw error;
			} finally {
				await save.cleanup();
			}
		},

		async close() {
			for (const [id, entry] of [...retention]) await forget(id, entry);
		},
	};
}
