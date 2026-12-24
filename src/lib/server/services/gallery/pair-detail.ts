import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { originalName } from "../../db/gallery-original";
import type { StudioDatabase } from "../../db/installation";
import {
	firstPairWork,
	seedanceCompletionWork,
	unexpiredRetirementRetry,
} from "../../db/pair-completion";
import { pin, publication } from "../../db/pair-delivery";
import { type PairFile, pairFile } from "../../db/pair-verification";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { isSharedOriginal } from "../queue/review-signature";
import { fileIdentity, memberStat } from "./file-integrity";
import type { PairRead, SeedanceOriginals } from "./pair-delivery";
import { hasPairPoster } from "./poster-storage";

type Work = NonNullable<Awaited<ReturnType<typeof firstPairWork>>>;
type Position = PairFile["position"];
const failureReasons = [
	"disk",
	"expired",
	"invalid-link",
	"destination",
	"download",
	"read",
] as const;
type Job = { position: Position } & (
	| { status: "queued" | "active" | "missing" | "unavailable" | "changed" | "unchecked" }
	| { status: "failed"; reason?: (typeof failureReasons)[number] }
	| { status: "result-unsupported"; reason?: "container" | "result" }
	| ({ revision: string; size: number } & (
			| { status: "verifying" | "verified" }
			| { status: "damaged"; reason?: "container" | "decode"; replacement?: "active" | "queued" }
			| {
					status: "unsupported";
					reason?: "format" | "codec" | "duration" | "dimensions" | "size" | "profile";
			  }
	  ))
);
type Member = {
	job: Job;
	file?: PairFile;
	preview?: ReturnType<typeof publication>;
};

function reason<T extends string>(value: unknown, ...allowed: T[]) {
	for (const reason of allowed) if (value === reason) return { reason };
	return {};
}

// Validate both publications before looking at either path. A corrupt saved row
// invalidates the observation. A missing file only affects its own position.
export function preparePairMember(
	work: Work,
	position: Position,
	now: number,
	seedance = false,
): Member | null {
	const m = work.members.find((member) => member.position === position);
	if (!m) return null;
	if (!m.original) {
		const detail = m.details && JSON.parse(m.details).reason;
		switch (m.outcome) {
			case "pending":
				return { job: { position, status: m.attempt ? "active" : "queued" } };
			case "missing":
				return { job: { position, status: "missing" } };
			case "failed":
				return { job: { position, status: "failed", ...reason(detail, ...failureReasons) } };
			case "unsupported":
				return {
					job: { position, status: "result-unsupported", ...reason(detail, "container", "result") },
				};
			default:
				return null;
		}
	}
	if (!m.available) return { job: { position, status: "unavailable" } };
	const file = pairFile(work, m);
	if (!file) return null;
	const ref = { position, revision: file.revision, size: file.size };
	switch (m.classification) {
		case "verified": {
			const preview = publication(file, seedance);
			return preview ? { file, preview, job: { ...ref, status: "verified" } } : null;
		}
		case "pending":
			return { file, job: { ...ref, status: "verifying" } };
		case "damaged": {
			const job: Job = { ...ref, status: "damaged", ...reason(m.reason, "container", "decode") };
			if (m.attempt || m.candidate) job.replacement = "active";
			else if (m.due !== null || unexpiredRetirementRetry(work.job, m, now))
				job.replacement = "queued";
			return { file, job };
		}
		case "unsupported":
			return {
				file,
				job: {
					...ref,
					status: "unsupported",
					...reason(m.reason, "format", "codec", "duration", "dimensions", "size", "profile"),
				},
			};
		default:
			return null;
	}
}

function galleryMember({ job: { position, status }, file, preview }: Member, poster = false) {
	if (status !== "verified" || !preview || !file) return { position, status };
	const { width, height, saved_at, duration_ms } = preview;
	return {
		position,
		status,
		revision: file.revision,
		size: file.size,
		width,
		height,
		savedAt: saved_at,
		...(duration_ms === null
			? { mime: "image/jpeg" as const }
			: {
					mime: "video/mp4" as const,
					durationMs: duration_ms,
					...(poster ? { poster: true as const } : {}),
				}),
	};
}

export function pinnedPublication({ file, preview }: Member) {
	return file && preview ? { ...pin(file), ...preview } : undefined;
}

function comparison(video: Member, frame: Member) {
	if (!frame.preview) return {};
	if (!video.preview) return { comparison: "video-unavailable" as const };
	const equal =
		video.preview.width === frame.preview.width && video.preview.height === frame.preview.height;
	return { comparison: equal ? ("equal" as const) : ("mismatch" as const) };
}

export async function currentPairFile(
	installation: Pick<RuntimeInstallation, "directory">,
	file: Pick<PairFile, "revision" | "size" | "file_identity">,
) {
	const stat = await memberStat(join(installation.directory, originalName(file.revision)));
	return (
		!!stat?.isFile() && stat.size === BigInt(file.size) && fileIdentity(stat) === file.file_identity
	);
}

/** Withhold a member whose file is gone, replaced or cannot be checked. */
export async function checkPairMember(
	installation: Pick<RuntimeInstallation, "directory">,
	member: Member,
) {
	const { file } = member;
	if (!file) return;
	const status = await currentPairFile(installation, file).then(
		(current) => (current ? undefined : "changed"),
		() => "unchecked" as const,
	);
	if (!status) return;
	member.job = { position: file.position, status };
	member.preview = undefined;
}

// A read-only fixture snapshot. Byte delivery authenticates every reference again.
export async function pairDetail(
	installation: RuntimeInstallation,
	scope: { offlinePair: PairRead; withPoster: boolean } | SeedanceOriginals,
	id: string,
	request: AbortSignal,
) {
	if (!(request instanceof AbortSignal)) return null;
	const seedance = "seedance" in scope;
	const access = seedance ? scope.seedance : scope.offlinePair;
	const read = seedance ? seedanceCompletionWork : firstPairWork;
	const signal = AbortSignal.any([request, runtimeEntry(installation).closing.signal]);
	const enabled = () => {
		signal.throwIfAborted();
		return access.enabled();
	};
	if (!enabled() || typeof id !== "string" || !isSharedOriginal(id)) return null;
	const observe = async (db: StudioDatabase) => {
		if (!enabled()) return;
		const work = await read(db, id, Number.MAX_SAFE_INTEGER, "settle");
		if (!enabled() || !work) return;
		const now = access.now();
		const video = preparePairMember(work, 1, now, seedance);
		const frame = preparePairMember(work, 2, now, seedance);
		if (video && frame) return { video, frame };
	};
	let poster: ReturnType<typeof pinnedPublication>;
	if (!seedance && scope.withPoster) {
		const pair = await installation.use(observe);
		if (!enabled() || !pair) return null;
		const pinned = pinnedPublication(pair.video);
		if (pinned && (await hasPairPoster(installation.directory, pinned.revision))) poster = pinned;
	}
	const result = await installation.use(async (db) => {
		const pair = await observe(db);
		if (!pair) return null;
		const { video, frame } = pair;
		for (const member of [video, frame]) {
			if (!enabled()) return null;
			await checkPairMember(installation, member);
			if (!enabled()) return null;
		}
		return {
			jobs: [video.job, frame.job] as const,
			gallery:
				video.preview || frame.preview
					? {
							members: [
								galleryMember(
									video,
									!!poster && isDeepStrictEqual(poster, pinnedPublication(video)),
								),
								galleryMember(frame),
							] as const,
							...comparison(video, frame),
						}
					: null,
		};
	});
	return enabled() ? result : null;
}
