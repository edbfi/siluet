import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import {
	klingSetSave,
	type SetPosition,
	setPositions,
} from "../../../shared/gallery/kling-image-set";
import { standardProfile } from "../../../shared/gallery/limits";
import { type GalleryMember, gallerySetStore, insertSet } from "../../db/gallery-set";
import type { Installation } from "../../db/installation";
import { UnsupportedGalleryImage } from "./verify-image";

const uuid = "[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}";
const token = new RegExp(`^${uuid}$`);
export const setFilename = new RegExp(`^gallery-set-[a-f0-9]{64}-${uuid}-[12](\\.part)?$`);

export function memberName(id: string, attempt: string, position: SetPosition) {
	if (!token.test(attempt) || (position !== 1 && position !== 2))
		throw new Error("Invalid image set filename.");
	const hash = createHash("sha256").update(id).digest("hex");
	return `gallery-set-${hash}-${attempt}-${position}`;
}

export const memberPaths = (directory: string, id: string, attempt: string) =>
	setPositions.map((position) => join(directory, memberName(id, attempt, position)));

/** Each attempt owns unique names, including after a rename or an ambiguous commit. */
export function imageSetAttempt(
	installation: Installation,
	id: string,
	attempt: string,
	publish: (
		write: (tx: Parameters<typeof insertSet>[0]) => Promise<void>,
	) => Promise<"saved" | "fenced">,
	sync: () => Promise<void>,
) {
	const paths = memberPaths(installation.directory, id, attempt);
	const staged = paths.map((path) => `${path}.part`);
	const members: Partial<Record<SetPosition, GalleryMember>> = {};
	const store = gallerySetStore(installation);
	return {
		async stage(
			position: SetPosition,
			bytes: Buffer,
			info: { mime: string; width: number; height: number },
		) {
			const { mime, width, height } = info;
			if (
				mime !== klingSetSave.mime ||
				width !== klingSetSave.width ||
				height !== klingSetSave.height
			)
				throw new UnsupportedGalleryImage();
			if (!bytes.length || bytes.length > standardProfile.bytes)
				throw new Error("Invalid image set member length.");
			const file = await open(staged[position - 1], "wx", 0o600);
			try {
				await file.writeFile(bytes);
				await file.sync();
			} finally {
				await file.close();
			}
			members[position] = {
				position,
				mime,
				width,
				height,
				size: bytes.length,
				digest: createHash("sha256").update(bytes).digest("hex"),
			};
		},
		async publish() {
			const { 1: first, 2: second } = members;
			if (!first || !second) throw new Error("Image set is incomplete.");
			return publish(async (tx) => {
				for (const position of setPositions)
					await rename(staged[position - 1], paths[position - 1]);
				await sync();
				await insertSet(tx, id, attempt, first, second);
			});
		},
		async cleanup() {
			// With unavailable storage, leave final files for startup's indexed sweep.
			const published = await store.published(id, attempt).catch(() => true);
			for (const path of published ? staged : [...staged, ...paths])
				await rm(path, { force: true }).catch(() => {});
		},
	};
}

function invalidMemberPath(error: unknown) {
	return (
		error instanceof Error &&
		"code" in error &&
		(error.code === "ENOENT" || error.code === "ELOOP" || error.code === "EISDIR")
	);
}

async function memberStat(path: string) {
	try {
		return await lstat(path, { bigint: true });
	} catch (error) {
		if (invalidMemberPath(error)) return null;
		throw error;
	}
}

/** Hash with fixed reads. Only the member being served is retained in memory. */
export async function checkMember(
	path: string,
	member: GalleryMember,
	retain: boolean,
	signal?: AbortSignal,
) {
	if (!Number.isSafeInteger(member.size) || member.size < 1 || member.size > standardProfile.bytes)
		return null;
	try {
		const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const before = await file.stat({ bigint: true });
			if (!before.isFile() || before.size !== BigInt(member.size)) return null;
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
				digest.update(bytes.subarray(start, start + bytesRead));
				offset += bytesRead;
			}
			const after = await file.stat({ bigint: true });
			if (before.ctimeNs !== after.ctimeNs || before.size !== after.size)
				throw new Error("The saved image set changed during verification.");
			if (offset !== member.size || digest.digest("hex") !== member.digest) return null;
			return {
				bytes: retain ? bytes : null,
				unchanged: async () => {
					const current = await memberStat(path);
					if (
						!current?.isFile() ||
						current.dev !== after.dev ||
						current.ino !== after.ino ||
						current.size !== after.size
					)
						return false;
					if (current.ctimeNs !== after.ctimeNs)
						throw new Error("The saved image set changed during verification.");
					return true;
				},
			};
		} finally {
			await file.close();
		}
	} catch (error) {
		// Only a confirmed missing or invalid file makes the manifest unavailable.
		signal?.throwIfAborted();
		if (invalidMemberPath(error)) return null;
		// Some special files, including sockets, refuse open before the descriptor can be checked.
		if (error instanceof Error && "code" in error && !(await memberStat(path))?.isFile())
			return null;
		throw error;
	}
}
