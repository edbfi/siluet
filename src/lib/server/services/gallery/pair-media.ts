import { constants } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { galleryImageLimits } from "../../../shared/gallery/limits";
import type { RuntimeInstallation } from "../../db/runtime-installation";
import { checkMember, memberStat } from "./file-integrity";
import { type PairRead, pairReader, pairSource } from "./pair-delivery";
import type { createSlots } from "./slots";
import type { VideoGuard } from "./video-response";

// Fixture-only playback, separate from the inert original attachment.
export async function openPairMedia(
	installation: RuntimeInstallation,
	reads: ReturnType<typeof createSlots>,
	access: PairRead,
	id: string,
	position: number,
	revision: string,
	head: boolean,
	request: AbortSignal,
	beforeBuffer: (signal: AbortSignal) => Promise<unknown> | undefined,
) {
	if (
		typeof id !== "string" ||
		typeof head !== "boolean" ||
		!(request instanceof AbortSignal) ||
		typeof revision !== "string" ||
		!/^[a-f0-9]{32}$/.test(revision)
	)
		return null;
	using reader = pairReader(installation, id, request);
	const { signal } = reader;
	const enabled = () => !signal.aborted && access.enabled();
	signal.throwIfAborted();
	const source = await pairSource(
		installation,
		id,
		{ position, revision },
		signal,
		access,
		"verified",
	);
	signal.throwIfAborted();
	if (!source || !enabled()) return null;
	const { delivery, path, size, digest, matches, recheck } = source;
	let mismatch = false;
	async function intact(file?: FileHandle) {
		if (!enabled()) return false;
		const descriptor = file && (await file.stat({ bigint: true }));
		const stat = await memberStat(path);
		if (!enabled()) return false;
		if (
			!stat?.isFile() ||
			!matches(stat) ||
			(descriptor && (!descriptor.isFile() || !matches(descriptor)))
		) {
			mismatch = true;
			return false;
		}
		return true;
	}
	const mime = "image/jpeg" as const;
	if (position === 2 && !head) {
		const release = await reads.take(signal);
		let handed = false;
		try {
			signal.throwIfAborted();
			if (!enabled()) return null;
			const checked = await checkMember(
				path,
				{ size, digest, acceptIdentity: matches },
				galleryImageLimits.bytes,
				true,
				signal,
				undefined,
				() => beforeBuffer(signal),
			);
			if (!checked?.bytes) {
				mismatch = true;
				return null;
			}
			if (!(await delivery.publish(true, () => intact()))) return null;
			if (!enabled()) return null;
			handed = true;
			return {
				kind: "image" as const,
				image: {
					mime,
					size,
					bytes: checked.bytes,
					release: reader.handoff(release),
				},
				guard: {
					enabled,
					signal,
					async release(last: boolean, enqueue: () => void) {
						const sent = await delivery.publish(last, async () => {
							enqueue();
							return true;
						});
						if (!sent) throw Error("Saved file unavailable.");
					},
				},
			};
		} finally {
			if (!handed) release();
			if (mismatch && enabled()) await recheck();
			signal.throwIfAborted();
		}
	}

	let file: FileHandle | undefined;
	let handed = false;
	try {
		const stat = await memberStat(path);
		if (!enabled()) return null;
		if (!stat?.isFile() || !matches(stat)) {
			mismatch = true;
			return null;
		}
		try {
			file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		} catch (error) {
			if ((await memberStat(path))?.isFile()) throw error;
			mismatch = true;
			return null;
		}
		const handle = file;
		if (!(await delivery.publish(true, () => intact(handle))) || !enabled()) return null;
		if (position === 2)
			return { kind: "head" as const, image: { mime, size }, guard: { enabled, signal } };
		const guard: VideoGuard = {
			leave: reader.handoff(),
			enabled,
			signal,
			async release(last, enqueue) {
				const send = async () => {
					if (!(await intact(handle)) || !enabled()) return false;
					enqueue();
					return true;
				};
				if (!(await delivery.publish(last, send))) throw Error("Saved file unavailable.");
			},
			async reinspect(corrupt) {
				if ((corrupt || mismatch) && enabled()) await recheck();
			},
		};
		handed = true;
		return { kind: "video" as const, video: { handle, size, digest }, guard };
	} finally {
		if (!handed) await file?.close();
		if (!head && mismatch && enabled()) await recheck();
		signal.throwIfAborted();
	}
}
