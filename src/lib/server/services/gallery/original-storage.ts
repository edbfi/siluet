import { link, readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { deliveryRevision } from "../../db/delivery-revision";
import {
	type Classification,
	discardSeedanceCapture,
	type Identity,
	type OriginalClaim,
	originalName,
	originalRecords,
} from "../../db/gallery-original";
import { stagingWriters } from "../../db/gallery-staging";
import type { Installation, InstallationTransaction } from "../../db/installation";
import {
	commitPairCapture,
	commitSeedancePairCapture,
	type PairCapture,
} from "../../db/pair-capture";
import { pairRemoval } from "../../db/pair-removal";
import type { Charge } from "../../db/pair-removal-receipt";
import { type BoundRetirement, pairRetirements } from "../../db/pair-retirement";
import type { PairRetry } from "../../db/pair-retry";
import { pairSettlement } from "../../db/pair-settlement";
import { isRuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { captureDiskFull, type captureOriginal, cleanupCapture } from "./capture";
import {
	checkMember,
	fileIdentity,
	memberStat,
	memberUnchanged,
	sameIdentity,
} from "./file-integrity";
import { pairPosterFilename, pairPosterName } from "./pair-poster-name";
import { reconcilePairFiles } from "./pair-verification";
import { type Publication, syncDirectory } from "./storage";

export const stopKey = ({
	generation,
	position,
	token,
}: Pick<Charge, "position" | "token" | "generation">) => `${generation}/${position}/${token}`;
type Captured = Awaited<ReturnType<typeof captureOriginal>>;
const attempt =
	/^capture-([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\.part$/;
const original = /^original-[a-f0-9]{32}$/;

export { deliveryRevision } from "../../db/delivery-revision";

/** Consume exactly the private attempt returned by captureOriginal.
 * Pair members transfer ownership independently under their own claims. */
async function publishCapture(
	directory: string,
	discardOriginal: ReturnType<typeof originalRecords>["discard"],
	claim: OriginalClaim | PairCapture,
	file: Captured,
	commit: (identity: Identity, unchanged: () => Promise<boolean>) => Promise<boolean>,
): Promise<Publication> {
	const name = basename(file.path);
	const transfer = attempt.exec(name)?.[1];
	if (!transfer || file.path !== join(directory, name)) throw new Error("Invalid capture path.");
	const revision =
		"writer" in claim
			? deliveryRevision(claim.writer.job, claim.writer.token, claim.writer.position, file.digest)
			: claim.reviewed
				? deliveryRevision(claim.reviewed, claim.attempt, claim.position, file.digest)
				: transfer.replaceAll("-", "");
	const path = join(directory, originalName(revision));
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
		await discardOriginal(revision, () => rm(path, { force: true }));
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
		if (await commit(identity, checked.unchanged)) return "saved";
	} catch (error) {
		await cleanupCapture(discard, captureDiskFull(error));
		throw error;
	}
	await cleanupCapture(discard);
	return "fenced";
}

export function seedancePairPublisher(installation: Installation) {
	return (claim: PairCapture, file: Captured) =>
		publishCapture(
			installation.directory,
			(revision, unlink) => discardSeedanceCapture(installation, revision, unlink),
			claim,
			file,
			async (identity, unchanged) =>
				"writer" in claim && commitSeedancePairCapture(installation, claim, identity, unchanged),
		);
}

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
	async function unlinkPairAndSync(
		files: { position: 1 | 2; revision: string }[],
		live: () => boolean,
	) {
		for (const { position, revision } of files) {
			const paths = [pathOf(revision)];
			if (position === 1) {
				const poster = join(directory, pairPosterName(revision));
				paths.push(poster, `${poster}.part`);
			}
			for (const path of paths) {
				if (!live()) throw Error("Pair cleanup stopped");
				const stat = await memberStat(path);
				if (stat && !stat.isFile())
					throw Error("Unexpected entry at a reserved original or poster");
				if (!live()) throw Error("Pair cleanup stopped");
				if (stat) await rm(path, { force: true });
			}
		}
		if (!live()) throw Error("Pair cleanup stopped");
		await syncDirectory(directory);
	}
	function jointRemoval(enabled: () => boolean, swept = false) {
		const entry = isRuntimeInstallation(installation) ? runtimeEntry(installation) : undefined;
		const live = () => !!entry && !entry.closing.signal.aborted && enabled();
		const removal = pairRemoval(installation, live);
		return {
			pending: removal.pending,
			async finish(id: string) {
				const result = await removal.finish(
					id,
					(charge) => {
						const key = stopKey(charge);
						if (swept && entry && live()) {
							const stopped = entry.pairStops.get(id) ?? new Set<string>();
							stopped.add(key);
							entry.pairStops.set(id, stopped);
						}
						return entry?.pairStops.get(id)?.has(key) === true;
					},
					(files) => unlinkPairAndSync(files, live),
				);
				if (result === "complete") entry?.pairStops.delete(id);
				return result;
			},
		};
	}
	async function retire(revision: string) {
		await records.finishRemoval(revision, () => unlinkAndSync(revision));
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
				(file) => unlinkPairAndSync([file], () => !signal.aborted && enabled()),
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
		publish(claim: OriginalClaim | PairCapture, file: Captured) {
			return publishCapture(directory, records.discard, claim, file, (identity, unchanged) =>
				"writer" in claim
					? commitPairCapture(installation, claim, identity, unchanged)
					: records.publish(claim, identity, unchanged),
			);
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
		jointRemoval: (enabled: () => boolean) => jointRemoval(enabled),
		/** Startup only, before transfers start. Never submit or request a new delivery. */
		async recover(permit?: () => boolean) {
			const closing = isRuntimeInstallation(installation)
				? runtimeEntry(installation).closing.signal
				: undefined;
			const offlinePair = permit && (() => !closing?.aborted && permit());
			const enabled = offlinePair?.() === true;
			const settlement =
				enabled && offlinePair ? pairSettlement(installation, offlinePair) : undefined;
			const charges = (await settlement?.pairCleanupCharges()) ?? [];
			if (enabled && offlinePair) {
				const retirements = pairRetirements(installation, offlinePair);
				for (const row of await retirements.pending()) {
					if (row.retirement.candidate) continue;
					await retirements
						.finish(row, (file) => unlinkPairAndSync([file], offlinePair))
						.catch(() => {
							/* The durable charge remains for a later pass. */
						});
				}
			}
			const keep = new Set<string>();
			const owners = new Map<string, string>();
			const { reservations, paired } = await records.pairRemovals();
			const attempts = new Set(
				(await installation.use((db) => stagingWriters(db, "recovery"))).map((w) => w.attempt),
			);
			const runtime = isRuntimeInstallation(installation) ? runtimeEntry(installation) : undefined;
			// A partial has a random name. Until the sweep syncs, its charge could
			// belong to any interrupted attempt, including an ordinary capture.
			if (runtime) runtime.unsweptAttempts = attempts;
			let skipped = !reservations;
			const removals =
				enabled && offlinePair ? jointRemoval(offlinePair, !!reservations) : undefined;
			const jobs = (await removals?.pending()) ?? [];
			for (const revision of reservations ?? []) keep.add(originalName(revision));
			for (const row of await records.recover()) {
				if (enabled) owners.set(row.revision, row.job_id);
				const checked = row.ordinary ? await inspect(row) : row;
				if (row.ordinary && !checked.available && checked.candidate) continue;
				keep.add(originalName(row.revision));
			}
			let removed = false;
			for (const entry of await readdir(directory, { withFileTypes: true })) {
				if (closing?.aborted || (enabled && !offlinePair?.())) break;
				if (enabled && offlinePair && reservations && entry.isFile()) {
					const poster = pairPosterFilename.exec(entry.name);
					if (poster) {
						const [, revision, part] = poster;
						if (reservations.has(revision)) continue;
						const owner = owners.get(revision);
						if (owner !== undefined && (!part || !(await records.ownsPairVideo(owner, revision))))
							continue;
						if (!offlinePair()) break;
						await rm(join(directory, entry.name), { force: true });
						removed = true;
						continue;
					}
				}
				if (attempt.test(entry.name) && paired) {
					if (!enabled || !reservations) {
						skipped = true;
						continue;
					}
					if (!entry.isFile()) throw Error("Unexpected entry at a reserved partial");
				}
				if (!entry.isFile() && !entry.isSymbolicLink()) continue;
				if (
					attempt.test(entry.name) ||
					(reservations && original.test(entry.name) && !keep.has(entry.name))
				) {
					await rm(join(directory, entry.name), { force: true });
					removed = true;
				}
			}
			if (removed || charges.length || jobs.length || attempts.size) await syncDirectory(directory);
			if (closing?.aborted || (enabled && !offlinePair?.())) return;
			if (runtime && !skipped && !closing?.aborted && (!enabled || offlinePair?.()))
				runtime.unsweptAttempts = undefined;
			if (!offlinePair?.()) return;
			// A damaged receipt blocks the orphan sweep and new transfer acknowledgements,
			// but other jobs can still authenticate and retire their exact files.
			for (const { id } of jobs) {
				if (!offlinePair()) return;
				const result = await removals?.finish(id).catch(() => "quarantined");
				if (result === "quarantined" && offlinePair()) runtime?.pairRemovalFailures.add(id);
			}

			if (reservations)
				for (const charge of charges) await settlement?.reconcilePairCleanup(charge);
		},
	};
}
