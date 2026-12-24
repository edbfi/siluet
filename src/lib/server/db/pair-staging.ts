import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { isFresh } from "../../shared/providers/inventory";
import { resultExpiresAt } from "../services/jobs/result-window";
import { capture } from "../services/queue/contracts/original-delivery";
import { chargeStagedSave, imageStagingLimit, roomForStagedSave } from "./gallery-staging";
import { currentCredential, type ImageJob } from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { sameDelivery } from "./job-delivery";
import {
	firstPairWork,
	type PairMember,
	seedanceCompletionWork,
	uncommittedPairToken,
} from "./pair-completion";
import { pairListing, seedanceListing } from "./pair-dispatch";
import { validPairGeneration } from "./pair-intent";
import { nextProviderStart } from "./provider-gate";
import { providerStore } from "./provider-store";
import { readAllowedAt } from "./status-cycle";
import { toapisCredentialPrefix } from "./toapis-credential";

type Position = 1 | 2;
export type PairReservation = {
	job: ImageJob;
	position: Position;
	generation: number;
	cause: PairMember["cause"];
	previousRevision?: string;
};
export type PairWriter = PairReservation & {
	token: string;
	claimedAt: number;
	due: number;
	tries: number;
	rank: number;
	releaseWriter: () => void;
};
export type PairSlot = Pick<
	PairWriter,
	"previousRevision" | "position" | "rank" | "due" | "tries" | "generation" | "cause"
>;
export type PairQueue = {
	job: ImageJob;
	end: number;
	readAfter: number;
	positions: (PairSlot & { blocked: boolean; end: number })[];
}[];
// The worker checks readable credentials and available slots. Position zero
// is an ordinary job, 1 needs a video slot and 2 an image slot.
export type CanSchedule = (job: ImageJob, slot: 0 | PairSlot) => boolean;
type Earlier = (
	tx: InstallationTransaction,
	id: string,
	position: 0 | Position,
	time: number,
	canSchedule: CanSchedule,
) => Promise<boolean>;

export type SeedanceReady = (job: ImageJob, slot: PairSlot, time: number) => boolean;
type Profile<Ready = SeedanceReady> =
	| "happywan"
	| { credentials: ReturnType<typeof providerStore>; ready: Ready; previousRevision?: string };
type Access = Profile<SeedanceReady | "consumed">;

function workReader(profile: Access) {
	return profile === "happywan" ? firstPairWork : seedanceCompletionWork;
}

// A sibling may have its own active writer.
// Every pending member must still own its original charge or empty rank.
async function candidate(
	profile: Access,
	tx: InstallationTransaction,
	id: string,
	position: Position,
	time: number,
	expected?: ImageJob,
	attempt: string | null = null,
	purpose: "retrieve" | "commit" = "retrieve",
) {
	const work = await workReader(profile)(tx, id, time, purpose);
	const member = work?.members.find((m) => m.position === position);
	if (
		!work ||
		!member ||
		(profile !== "happywan" && (member.original ?? undefined) !== profile.previousRevision) ||
		member.cleanup ||
		member.attempt !== attempt ||
		member.due === null ||
		member.due > time ||
		(purpose !== "commit" && time >= (member.cutoff ?? Infinity))
	)
		return;
	if (profile !== "happywan" && profile.ready !== "consumed") {
		const slot = pendingSlot(member);
		if (!slot || !profile.ready(work.job, slot, time)) return;
	}
	return authority(profile, tx, work, time, purpose, expected);
}

type PairWork = NonNullable<Awaited<ReturnType<typeof firstPairWork>>>;

// Compare against this transaction's snapshot. The sibling may have made
// independent progress since a writer was issued.
function onlyWriterChanged(
	before: PairWork,
	after: PairWork,
	position: Position,
	token: string | null,
	claimedAt: number | null,
) {
	return (
		isDeepStrictEqual(before.job, after.job) &&
		isDeepStrictEqual(
			after.members,
			before.members.map((m) =>
				m.position === position
					? {
							...m,
							attempt: token,
							claimed_at: claimedAt,
							staging_token: token,
							bytes: token ? capture.bytes : 0,
						}
					: m,
			),
		)
	);
}

// Damage retries need fresh retrieval authority even before there is a rank.
export async function pairAuthority(
	tx: InstallationTransaction,
	job: ImageJob,
	time: number,
	credentials: "happywan" | ReturnType<typeof providerStore>,
) {
	const profile: Access =
		credentials === "happywan" ? "happywan" : { credentials, ready: "consumed" };
	const work = await workReader(profile)(tx, job.id, time);
	return work && authority(profile, tx, work, time, "retrieve", job);
}

async function authority(
	profile: Access,
	tx: InstallationTransaction,
	work: PairWork,
	time: number,
	purpose: "retrieve" | "commit",
	expected?: ImageJob,
) {
	const { job } = work;
	// Refresh can advance the shared clock after the last primary left the tracker.
	if (
		job.updated_at !== null &&
		(!Number.isSafeInteger(job.updated_at) || job.updated_at < 0 || time < job.updated_at)
	)
		return;
	const id = job.id;
	if (
		!(await tx.get(sql`SELECT 1 FROM image_job WHERE id=${id}
		${expected ? sql`AND ${sameDelivery(expected)}` : sql.empty()}
		AND ${currentCredential} AND EXISTS (SELECT 1 FROM provider_credential WHERE provider=image_job.provider
			AND instr(ciphertext,${toapisCredentialPrefix})=1)`))
	)
		return;
	const checkedAt =
		profile === "happywan"
			? await pairListing(tx, job, time, purpose)
			: await seedanceListing(tx, profile.credentials, job, time, purpose);
	if (checkedAt !== null) return { job, checkedAt, members: work.members };
}

// A cached primary belongs to the exact intent and its
// currently charged writer. Recheck both ranks even after admission.
export const claimedPairWork = claimedWork.bind(null, "happywan");

// Admission and revalidation still require the tracker's readiness check.
// During capture the writer owns the primary and must retain the exact charge.
export function pairCaptureReaders(installation: Installation, family: "happywan" | "seedance") {
	const profile: Access =
		family === "happywan"
			? "happywan"
			: { credentials: providerStore(installation), ready: "consumed" };
	return {
		claimed: claimedWork.bind(null, profile),
		async published(tx: InstallationTransaction, job: ImageJob, time: number) {
			const work = await workReader(profile)(tx, job.id, time, "commit");
			return work && authority(profile, tx, work, time, "commit", job);
		},
	};
}

export function seedanceCaptureWork(installation: Installation) {
	return pairCaptureReaders(installation, "seedance").claimed;
}

async function claimedWork(
	profile: Access,
	tx: InstallationTransaction,
	claim: PairWriter,
	time: number,
	purpose: "retrieve" | "commit" = "retrieve",
) {
	const { position, token, generation, cause, claimedAt, due, rank, previousRevision, tries } =
		claim;
	const job = { ...claim.job };
	if (!token) return;
	const access =
		profile !== "happywan" && profile.ready === "consumed"
			? { ...profile, previousRevision }
			: profile;
	const work = await candidate(access, tx, job.id, position, time, job, token, purpose);
	if (
		!work?.members.some(
			(m) =>
				m.position === position &&
				m.generation === generation &&
				m.cause === cause &&
				m.claimed_at === claimedAt &&
				m.due === due &&
				m.rank === rank &&
				(m.original ?? undefined) === previousRevision &&
				m.tries === tries,
		)
	)
		return;
	return work;
}

// Use the member read under the claim fence. The shortlist may predate a retry or unblock.
export function pendingSlot(member: PairWork["members"][number]): PairSlot | undefined {
	const { position, rank, due, tries, generation, cause, original } = member;
	if (rank === null || due === null) return;
	return { position, rank, due, tries, generation, cause, previousRevision: original ?? undefined };
}

// Each fixture sees only its own pair type. Before sharing a worker,
// compare ready HappyWan and Seedance ranks in one queue.
async function earlierPair(
	profile: Profile,
	tx: InstallationTransaction,
	id: string,
	position: 0 | Position,
	time: number,
	canSchedule: CanSchedule,
) {
	const rows = await tx.all<{
		job_id: string;
		media_position: Position;
	}>(sql`SELECT job_id,media_position FROM gallery_staging
		WHERE media_position<>0 AND attempt IS NULL AND position<(SELECT position FROM gallery_staging
			WHERE job_id=${id} AND media_position=${position}) ORDER BY position`);
	for (const row of rows) {
		const ready = await candidate(profile, tx, row.job_id, row.media_position, time);
		if (!ready) continue;
		const target = ready.members.find((m) => m.position === row.media_position);
		const slot = target && pendingSlot(target);
		if (slot && canSchedule(ready.job, slot)) return true;
	}
	return false;
}

export function pairStaging(
	installation: Installation,
	enabled: (() => boolean) | undefined,
	earlierOrdinary: Earlier,
) {
	return staging("happywan", installation, enabled, earlierOrdinary);
}

// Direct first-completion fixtures have no worker or recovery API.
export function seedanceStaging(
	installation: Installation,
	enabled: () => boolean,
	earlierOrdinary: Earlier,
	ready: SeedanceReady,
) {
	const profile = { credentials: providerStore(installation), ready };
	const { claimPairStaged, releasePairStaged } = staging(
		profile,
		installation,
		enabled,
		earlierOrdinary,
	);
	return {
		claimPairStaged,
		releasePairStaged,
		// Only the tracker that inspected this pending original can offer it for admission.
		claimInspected(
			reservation: PairReservation,
			options: ClaimOptions,
			member: PairWork["members"][number],
			unchanged: () => Promise<boolean>,
		) {
			if (!member.original || !unchanged || member.original !== reservation.previousRevision)
				return;
			return staging(profile, installation, enabled, earlierOrdinary, {
				member: { ...member },
				unchanged,
			}).claimPairStaged(reservation, options);
		},
		async revalidate(writer: PairWriter, clock: () => number) {
			const claim = { ...writer, job: { ...writer.job } };
			if (!enabled()) return false;
			return installation.use((db) =>
				db.transaction(async (tx) => {
					const time = clock();
					const work = await claimedWork(
						{ ...profile, previousRevision: claim.previousRevision },
						tx,
						claim,
						time,
					);
					if (!work) return false;
					const end = clock();
					const member = work.members.find((m) => m.position === claim.position);
					return (
						Number.isSafeInteger(end) &&
						end >= time &&
						isFresh(work.checkedAt, end) &&
						end < Math.min(member?.cutoff ?? Infinity, resultExpiresAt(work.job) ?? 0) &&
						enabled() &&
						ready(work.job, claim, end)
					);
				}),
			);
		},
	};
}

type ClaimOptions = {
	clock: () => number;
	limit: number;
	canSchedule: CanSchedule;
	refresh?: (time: number, slot: PairSlot) => boolean;
	priorUnchanged?: () => Promise<boolean>;
	reserveWriter: (token: string) => undefined | (() => void);
};

function staging(
	profile: Profile,
	installation: Installation,
	enabled: (() => boolean) | undefined,
	earlierOrdinary: Earlier,
	inspected?: { member: PairWork["members"][number]; unchanged: () => Promise<boolean> },
) {
	const earlier: Earlier = async (tx, id, position, time, canSchedule) => {
		if (await earlierOrdinary(tx, id, position, time, canSchedule)) return true;
		return (
			(position !== 0 || !!enabled?.()) && earlierPair(profile, tx, id, position, time, canSchedule)
		);
	};
	return {
		earlierStaged: earlier,
		// Read-only shortlist. A pending row alone cannot arm a transfer or a read.
		async stagedPairs(
			time: number,
			clock: () => number,
			only?: string,
		): Promise<PairQueue | undefined> {
			if (!enabled?.() || !Number.isSafeInteger(time)) return;
			return installation.use((db) =>
				db.transaction(async (tx) => {
					// A sibling may have settled since the scan began. Validate both
					// members at the transaction time, but keep the original rolling gate.
					const at = clock();
					if (!Number.isSafeInteger(at) || at < time) return;
					const ids = await tx.all<{ job_id: string }>(
						sql`SELECT DISTINCT job_id FROM gallery_pair_member WHERE hold IS NULL AND due IS NOT NULL
 ${only === undefined ? sql`` : sql`AND job_id=${only}`}`,
					);
					if (!ids.length) return [];
					const gate = await nextProviderStart(tx, "toapis", "query", time);
					const queue = [];
					for (const { job_id } of ids) {
						const work = await firstPairWork(tx, job_id, at, "settle");
						if (!work) continue;
						const { job } = work;
						const end = resultExpiresAt(job);
						if (end === null || (!end && job.expires_at !== 0)) continue;
						const positions = [];
						for (const member of work.members) {
							const slot = pendingSlot(member);
							if (slot)
								positions.push({
									...slot,
									end: Math.min(member.cutoff ?? Infinity, end),
									blocked: member.attempt !== null || member.cleanup !== null,
								});
						}
						queue.push({
							job,
							end,
							positions,
							readAfter: Math.max(gate, readAllowedAt(job)),
						});
					}
					return enabled() ? queue : undefined;
				}),
			);
		},
		async claimPairStaged(reservation: PairReservation, options: ClaimOptions) {
			const { position, generation, cause, previousRevision } = reservation;
			const job = { ...reservation.job };
			if (!enabled?.() || (position !== 1 && position !== 2)) return;
			// Earlier ranks have not been inspected. Never lend them this authorization.
			const admission =
				profile !== "happywan" && inspected ? { ...profile, previousRevision } : profile;
			const withdrawn = new Error("Pair reservation withdrawn");
			const refresh = new Error("An earlier Save is due");
			let release: (() => void) | undefined;
			try {
				return await installation.use((db) =>
					db.transaction(
						async (tx) => {
							const time = options.clock();
							if (!Number.isSafeInteger(time)) return;
							const ready = await candidate(admission, tx, job.id, position, time, job);
							if (!ready) return;
							const target = ready.members.find((m) => m.position === position);
							if (!target || target.generation !== generation || target.cause !== cause) return;
							if (inspected && !isDeepStrictEqual(target, inspected.member)) return;
							const slot = pendingSlot(target);
							if (
								!slot ||
								slot.previousRevision !== previousRevision ||
								!options.canSchedule(ready.job, slot)
							)
								return;
							if (options.refresh?.(time, slot)) return "refresh" as const;
							if (await earlier(tx, job.id, position, time, options.canSchedule))
								return "refresh" as const;
							if (
								!(await roomForStagedSave(
									tx,
									job.id,
									capture.bytes,
									Math.min(options.limit, imageStagingLimit),
									position,
								))
							)
								return "capacity" as const;
							if (inspected && !(await inspected.unchanged())) return "refresh" as const;
							const token = crypto.randomUUID();
							if (
								!(await tx.get(sql`SELECT 1 WHERE ${uncommittedPairToken(token)}
									AND NOT EXISTS (SELECT 1 FROM gallery_pair_member WHERE attempt=${token})
									AND NOT EXISTS (SELECT 1 FROM gallery_staging WHERE attempt=${token})`)) ||
								!enabled()
							)
								return;
							release = options.reserveWriter(token);
							if (!release) return "capacity" as const;
							const member =
								await tx.get(sql`UPDATE gallery_pair_member SET attempt=${token},claimed_at=${time}
						WHERE job_id=${job.id} AND position=${position} AND generation=${generation} AND cause=${cause}
									AND attempt IS NULL RETURNING position`);
							if (!member || !(await chargeStagedSave(tx, job.id, token, capture.bytes, position)))
								throw withdrawn;
							const charged = await candidate(admission, tx, job.id, position, time, job, token);
							// The fallback can disappear between the local inspection and admission.
							if (
								!inspected &&
								previousRevision &&
								options.priorUnchanged &&
								!(await options.priorUnchanged())
							)
								throw refresh;
							const check = options.clock();
							if (!Number.isSafeInteger(check) || check < time) throw withdrawn;
							// A slot may open within the same clock tick. An older Save can
							// also become due while we read the queue.
							if (await earlier(tx, job.id, position, check, options.canSchedule)) throw refresh;
							if (inspected && !(await inspected.unchanged())) throw refresh;
							const end = options.clock();
							if (!Number.isSafeInteger(end) || end < check) throw withdrawn;
							if (options.refresh?.(end, slot)) throw refresh;
							if (
								!enabled() ||
								(profile !== "happywan" && !profile.ready(ready.job, slot, end)) ||
								!charged ||
								!onlyWriterChanged(ready, charged, position, token, time) ||
								!isFresh(charged.checkedAt, end) ||
								end >= Math.min(target.cutoff ?? Infinity, resultExpiresAt(ready.job) ?? 0)
							)
								throw withdrawn;
							// The caller owns the permit only after commit. It releases
							// the slot when the writer stops, before verification.
							return {
								job: ready.job,
								claimedAt: time,
								...slot,
								token,
								releaseWriter: release,
							};
						},
						{ behavior: "immediate" },
					),
				);
			} catch (error) {
				release?.();
				if (error === refresh) return "refresh" as const;
				if (error !== withdrawn) throw error;
				return;
			}
		},
		// After a clean stop and file cleanup. Disabling new reservations must
		// not strand a writer. Never retire a committed capture through this path.
		async releasePairStaged({
			job: issued,
			claimedAt,
			position,
			generation,
			cause,
			token,
			rank,
			due,
			tries,
			previousRevision,
		}: PairWriter) {
			if (
				!enabled ||
				!validPairGeneration(generation, cause) ||
				!token ||
				!Number.isSafeInteger(claimedAt)
			)
				return false;
			const job = { ...issued };
			return installation.use((db) =>
				db.transaction(
					async (tx) => {
						const before = await workReader(profile)(tx, job.id, Number.MAX_SAFE_INTEGER, "settle");
						if (!before) return false;
						const owned = sql`WHERE job_id=${job.id} AND position=${position} AND attempt=${token} AND claimed_at=${claimedAt}
							AND generation=${generation} AND cause=${cause} AND due=${due} AND tries=${tries}
							AND ${uncommittedPairToken(token)}
							AND EXISTS (SELECT 1 FROM image_job WHERE ${sameDelivery(job)})
							AND NOT EXISTS (SELECT 1 FROM gallery_original WHERE job_id=${job.id} AND position=${position} AND candidate=1)
							AND (SELECT revision FROM gallery_original WHERE job_id=${job.id} AND position=${position} AND candidate=0) IS ${previousRevision ?? null}
							AND json_extract(details,'$.previousRevision') IS ${previousRevision ?? null}
							AND EXISTS (SELECT 1 FROM gallery_staging WHERE job_id=${job.id} AND media_position=${position} AND position=${rank} AND bytes=${capture.bytes} AND attempt=${token})`;
						if (!(await tx.get(sql`SELECT 1 FROM gallery_pair_member ${owned}`))) return false;
						const row = await tx.get(sql`UPDATE gallery_pair_member SET attempt=NULL,claimed_at=NULL
							${owned} RETURNING position`);
						if (
							!row ||
							!(await tx.get(sql`UPDATE gallery_staging SET attempt=NULL,bytes=0
							WHERE job_id=${job.id} AND media_position=${position} AND attempt=${token} RETURNING position`))
						)
							throw Error("Pair charge was not released");
						const after = await workReader(profile)(tx, job.id, Number.MAX_SAFE_INTEGER, "settle");
						if (!after || !onlyWriterChanged(before, after, position, null, null))
							throw Error("Pair charge was not released");
						return true;
					},
					{ behavior: "immediate" },
				),
			);
		},
	};
}
