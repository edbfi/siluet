import { link, readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { deliveryRevision } from "../../db/delivery-revision";
import {
	type Classification,
	type OriginalClaim,
	originalName,
	originalRecords,
} from "../../db/gallery-original";
import type { Installation, InstallationTransaction } from "../../db/installation";
import { commitPairCapture, type PairCapture } from "../../db/pair-capture";
import { type BoundRetirement, pairRetirements } from "../../db/pair-retirement";
import type { PairRetry } from "../../db/pair-retry";
import { pairSettlement } from "../../db/pair-settlement";
import { captureDiskFull, type captureOriginal, cleanupCapture } from "./capture";
import {
	checkMember,
	fileIdentity,
	memberStat,
	memberUnchanged,
	sameIdentity,
} from "./file-integrity";
import { reconcilePairFiles } from "./pair-verification";
import { type Publication, syncDirectory } from "./storage";

type Captured = Awaited<ReturnType<typeof captureOriginal>>;
const attempt =
	/^capture-([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\.part$/;
const original = /^original-[a-f0-9]{32}$/;

export { deliveryRevision } from "../../db/delivery-revision";

/** Owns capture files independently of the preview and composition manifests. */
export function originalStorage(installation: Installation) {
	const { directory } = installation;
	const records = originalRecords(installation);
	const pathOf = (revision: string) => join(directory, originalName(revision));
	type Row = Awaited<ReturnType<typeof records.list>>[number];
	const withPath = (row: Row) => ({ ...row, path: pathOf(row.revision) });
	// A restored backup can have a different file identity. Rehash only changed
	// files, with fixed-size reads outside the database transaction.
	async function inspect(row: Row, signal?: AbortSignal) {
		if (!row.available) return row;
		const path = pathOf(row.revision);
		const stat = await memberStat(path);
		if (
			stat?.isFile() &&
			stat.size === BigInt(row.size) &&
			fileIdentity(stat) === row.file_identity
		)
			return row;
		const checked = await checkMember(path, row, row.size, false, signal);
		if (checked && (await checked.unchanged())) {
			const file_identity = fileIdentity(checked.identity);
			await records.reidentify(row, file_identity);
			return { ...row, file_identity };
		}
		signal?.throwIfAborted();
		await records.missing(row);
		return { ...row, available: 0 };
	}
	async function retire(revision: string) {
		await rm(pathOf(revision), { force: true });
		await syncDirectory(directory);
		await records.finishRemoval(revision);
	}
	async function unlinkAndSync(revision: string) {
		await rm(pathOf(revision), { force: true });
		await syncDirectory(directory);
	}
	// Hash only changed survivors. A timed rejection can be the last copy
	// left after a restart. Confirm its digest before reversing the removal.
	async function inspectRetirement(
		{ retirement: r, survivor, available }: BoundRetirement,
		signal?: AbortSignal,
	) {
		if (!r.candidate) return;
		// A later file at a lost revision cannot restore its publication.
		// Still authenticate the rejected candidate before discarding the only remaining copy.
		const path = pathOf(r.survivor);
		const stat = available ? await memberStat(path) : null;
		if (
			stat?.isFile() &&
			BigInt(survivor.size) === stat.size &&
			fileIdentity(stat) === survivor.file_identity
		)
			return { survivor: survivor.file_identity, unchanged: () => memberUnchanged(path, stat) };
		const checked = available && (await checkMember(path, survivor, survivor.size, false, signal));
		if (checked) return { survivor: fileIdentity(checked.identity), unchanged: checked.unchanged };
		// Pin absence or invalid bytes too. A restored candidate may now be
		// the only intact copy and must be inspected again before removal.
		const candidatePath = pathOf(r.revision);
		const before = await memberStat(candidatePath);
		const candidate = await checkMember(
			candidatePath,
			{ size: r.candidate.size, digest: r.digest },
			r.candidate.size,
			false,
			signal,
		);
		return {
			candidate: candidate ? fileIdentity(candidate.identity) : undefined,
			unchanged: async (removed: boolean) => {
				const after = available ? await memberStat(path) : null;
				if (stat && after ? !sameIdentity(stat, after) : stat !== after) return false;
				if (removed) return !(await memberStat(candidatePath));
				if (candidate) return candidate.unchanged();
				const current = await memberStat(candidatePath);
				return before && current ? sameIdentity(before, current) : before === current;
			},
		};
	}
	return {
		pendingPairRetirements: (enabled: () => boolean) =>
			pairRetirements(installation, enabled).pending(),
		async retirePair(
			row: BoundRetirement,
			enabled: () => boolean,
			retry: PairRetry,
			signal: AbortSignal,
		) {
			const inspection = await inspectRetirement(row, signal);
			await pairRetirements(installation, enabled).finish(
				row,
				unlinkAndSync,
				inspection,
				retry,
				signal,
			);
		},
		async get(jobId: string, position: number, signal?: AbortSignal, revision?: string) {
			const row = await records.get(jobId, position);
			if (!row || (revision !== undefined && row.revision !== revision)) return null;
			signal?.throwIfAborted();
			return withPath(await inspect(row, signal));
		},
		async list(jobId: string) {
			return (await records.list(jobId)).map(withPath);
		},
		async written(jobId: string, attempt: string) {
			return (await records.written(jobId, attempt)).map(withPath);
		},
		async pending() {
			return (await records.pending()).map(withPath);
		},
		// The offline fixture reconciles pair originals before scheduling any reads.
		async pendingPairs(enabled: () => boolean) {
			return reconcilePairFiles(installation, enabled);
		},
		/** Consume exactly the private attempt returned by captureOriginal.
		 * Pair members transfer ownership independently under their own claims. */
		async publish(claim: OriginalClaim | PairCapture, file: Captured): Promise<Publication> {
			const name = basename(file.path);
			const transfer = attempt.exec(name)?.[1];
			if (!transfer || file.path !== join(directory, name))
				throw new Error("Invalid capture path.");
			const revision =
				"writer" in claim
					? deliveryRevision(
							claim.writer.job,
							claim.writer.token,
							claim.writer.position,
							file.digest,
						)
					: claim.reviewed
						? deliveryRevision(claim.reviewed, claim.attempt, claim.position, file.digest)
						: transfer.replaceAll("-", "");
			const path = pathOf(revision);
			let linked = false;
			let partial = true;
			// Retire each name once, even if the other unlink or the final sync fails.
			const discardAttempt = async () => {
				if (!partial) return;
				await rm(file.path, { force: true });
				partial = false;
			};
			const discardRevision = async () => {
				if (!linked) return;
				// A lost commit reply can leave the revision owned by the database.
				if (!(await records.find(revision))) await rm(path, { force: true });
				linked = false;
			};
			const discard = async () => {
				const results = await Promise.allSettled([discardAttempt(), discardRevision()]);
				const failures = results.filter((result) => result.status === "rejected");
				if (failures.length)
					throw (failures.find(({ reason }) => captureDiskFull(reason)) ?? failures[0]).reason;
				await syncDirectory(directory);
			};
			try {
				// The new name cannot replace another revision. Make it durable before the row.
				await link(file.path, path);
				linked = true;
				await rm(file.path);
				partial = false;
				await syncDirectory(directory);
				const checked = await checkMember(path, file, file.size, false);
				if (!checked) throw new Error("The captured original failed its integrity check.");
				const identity = {
					revision,
					size: file.size,
					digest: file.digest,
					file_identity: fileIdentity(checked.identity),
				};
				const saved =
					"writer" in claim
						? await commitPairCapture(installation, claim, identity, checked.unchanged)
						: await records.publish(claim, identity, checked.unchanged);
				if (saved) return "saved";
			} catch (error) {
				await cleanupCapture(discard, captureDiskFull(error));
				throw error;
			}
			await cleanupCapture(discard);
			return "fenced";
		},
		async classify(
			revision: string,
			outcome: Classification,
			settle?: (
				tx: InstallationTransaction,
				retained: Row["classification"],
				signature: string,
			) => Promise<void>,
		) {
			const row = await records.find(revision);
			if (row?.classification !== "pending" || !row.available) return false;
			const checked = await checkMember(pathOf(revision), row, row.size, false);
			const classify = (inspectedPrior?: string) =>
				records.classify(
					revision,
					outcome,
					async () => !!checked && (await checked.unchanged()),
					checked && settle
						? (tx, retained) => settle(tx, retained, fileIdentity(checked.identity))
						: undefined,
					inspectedPrior,
				);
			let result = await classify();
			if (result.fallback) {
				await inspect(result.fallback);
				result = await classify(result.fallback.revision);
			}
			const { updated, retired } = result;
			if (retired) await retire(retired);
			return updated;
		},
		async retryRetired(jobId: string) {
			for (const { revision } of await records.retiredReplacements(jobId)) await retire(revision);
		},
		/** Startup only, before transfers start. Never submit or request a new delivery. */
		async recover(offlinePair?: () => boolean) {
			const settlement = offlinePair && pairSettlement(installation, offlinePair);
			const charges = (await settlement?.pairCleanupCharges()) ?? [];
			if (offlinePair) {
				const retirements = pairRetirements(installation, offlinePair);
				for (const row of await retirements.pending()) {
					if (row.retirement.candidate) continue;
					await retirements.finish(row, unlinkAndSync).catch(() => {
						/* The durable charge remains for a later pass. */
					});
				}
			}
			const keep = new Set<string>();
			for (const { revision } of await records.pairRemovals()) keep.add(originalName(revision));
			for (const row of await records.recover()) {
				const checked = row.ordinary ? await inspect(row) : row;
				if (row.ordinary && !checked.available && checked.candidate) continue;
				keep.add(originalName(row.revision));
			}
			let removed = false;
			for (const entry of await readdir(directory, { withFileTypes: true })) {
				if (!entry.isFile() && !entry.isSymbolicLink()) continue;
				if (attempt.test(entry.name) || (original.test(entry.name) && !keep.has(entry.name))) {
					await rm(join(directory, entry.name), { force: true });
					removed = true;
				}
			}
			if (removed || charges.length) await syncDirectory(directory);
			for (const charge of charges) await settlement?.reconcilePairCleanup(charge);
		},
	};
}
