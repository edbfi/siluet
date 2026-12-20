import { createHash } from "node:crypto";
import { open, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { standardProfile } from "../../../shared/gallery/limits";
import {
	fitsCanvas,
	type LayerBox,
	type LayerText,
	layerMetadataBytes,
	parseMediaPosition,
} from "../../../shared/gallery/positioned-layers";
import {
	type PositionedHeader,
	type PositionedMember,
	positionedMembers,
} from "../../db/gallery-positioned";
import type { InstallationTransaction } from "../../db/installation";
import { closeAfterFailure } from "../media-staging/disk-space";
import { type BeforeImageBuffer, checkMember, memberStat, memberUnchanged } from "./file-integrity";
import { UnsupportedGalleryImage } from "./verify-image";

const uuid = "[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}";
const token = new RegExp(`^${uuid}$`);
export const positionedFilename = new RegExp(
	`^gallery-layer-([a-f0-9]{64})-${uuid}-(meta|[1-9][0-9]?|100)$`,
);
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const filename = (id: string, attempt: string, position: number | "meta") => {
	if (
		!token.test(attempt) ||
		(position !== "meta" && parseMediaPosition(String(position)) === null)
	)
		throw new Error("Invalid positioned image filename.");
	return `gallery-layer-${hash(id)}-${attempt}-${position}`;
};

export const positionedFiles = (id: string, header: PositionedHeader) => [
	filename(id, header.attempt, "meta"),
	...Array.from({ length: header.delivered }, (_, index) =>
		filename(id, header.attempt, index + 1),
	),
];

/** Download again can leave retired files outside the current manifest until cleanup succeeds. */
export async function removePositionedFiles(directory: string, id: string) {
	const jobHash = hash(id);
	for (const name of await readdir(directory))
		if (positionedFilename.exec(name)?.[1] === jobHash)
			await rm(join(directory, name), { force: true });
}

type PositionedManifest = {
	header: PositionedHeader;
	members: PositionedMember[];
};

export async function positionedManifest(
	db: Pick<InstallationTransaction, "all">,
	id: string,
	header: PositionedHeader,
): Promise<PositionedManifest | null> {
	const members = await positionedMembers(db, id);
	const [base] = members;
	if (
		!base ||
		members.length !== header.delivered ||
		!members.every(
			(member, index) =>
				member.position === index + 1 &&
				(index === 0 || (member.box && fitsCanvas(member.box, base.width, base.height))),
		)
	)
		return null;
	return { header, members };
}

export async function positionedPresent(
	directory: string,
	id: string,
	manifest: PositionedManifest,
) {
	const { header, members } = manifest;
	const names = positionedFiles(id, header);
	const sizes = [header.metadata_size, ...members.map(({ size }) => size)];
	for (const [index, name] of names.entries()) {
		const stat = await memberStat(join(directory, name));
		if (!stat?.isFile() || stat.size !== BigInt(sizes[index])) return false;
	}
	return true;
}

export async function readPositionedText(directory: string, id: string, header: PositionedHeader) {
	const path = join(directory, filename(id, header.attempt, "meta"));
	const metadata = await checkMember(
		path,
		{
			digest: header.metadata_digest,
			size: header.metadata_size,
		},
		layerMetadataBytes,
		true,
	);
	if (!metadata?.bytes || !(await memberUnchanged(path, metadata.identity, true))) return null;
	try {
		const parsed: unknown = JSON.parse(metadata.bytes.toString("utf8"));
		return Array.isArray(parsed) && parsed.length === header.delivered
			? (parsed as LayerText[])
			: null;
	} catch {
		return null;
	}
}

export async function readPositionedMember(
	directory: string,
	id: string,
	manifest: PositionedManifest,
	position: number,
	mode: "read" | "head" | "export",
	signal?: AbortSignal,
	beforeBuffer?: BeforeImageBuffer,
) {
	const member = manifest.members[position - 1];
	if (!member) return null;
	const path = join(directory, filename(id, manifest.header.attempt, position));
	const source = { mime: member.mime, size: member.size, digest: member.digest, path };
	// The copy verifies the selected member while writing, before publication.
	if (mode === "export") return { ...source, bytes: null };
	const result = await checkMember(
		path,
		member,
		standardProfile.bytes,
		mode === "read",
		signal,
		undefined,
		beforeBuffer,
	);
	return result && (await memberUnchanged(path, result.identity, true))
		? { ...source, bytes: result.bytes }
		: null;
}

async function writeFile(path: string, bytes: Buffer) {
	const file = await open(path, "wx", 0o600);
	try {
		await file.writeFile(bytes);
		await file.sync();
	} catch (error) {
		return closeAfterFailure(file, error);
	}
	await file.close();
	return { size: bytes.length, digest: hash(bytes) };
}

/** Each immutable file belongs to this one fence. Until publication, the staging charge owns it. */
export function positionedAttempt(
	directory: string,
	id: string,
	attempt: string,
	requested: number,
) {
	const members: PositionedMember[] = [];
	const text: LayerText[] = [];
	const cancellation = new AbortController();
	// Writes are sequential. Remove must drain the current open/write/close, not a provider read.
	let pending: ReturnType<typeof writeFile> | undefined;
	async function write(position: number | "meta", bytes: Buffer) {
		cancellation.signal.throwIfAborted();
		pending = writeFile(join(directory, filename(id, attempt, position)), bytes);
		const stored = await pending;
		cancellation.signal.throwIfAborted();
		return stored;
	}
	return {
		signal: cancellation.signal,
		async cancel() {
			cancellation.abort();
			// Even a failed write can leave a file for Remove's scan.
			await pending?.catch(() => {});
		},
		async stage(
			bytes: Buffer,
			image: Pick<PositionedMember, "mime" | "width" | "height">,
			box: LayerBox | null,
			metadata: LayerText,
		) {
			const position = members.length + 1;
			if (position > requested || bytes.length < 1 || bytes.length > standardProfile.bytes)
				throw new UnsupportedGalleryImage();
			const info = await write(position, bytes);
			members.push({ position, ...image, ...info, box });
			text.push(metadata);
		},
		async finish() {
			if (!members.length) throw new UnsupportedGalleryImage();
			const metadata = Buffer.from(JSON.stringify(text), "utf8");
			if (metadata.length > layerMetadataBytes) throw new UnsupportedGalleryImage();
			const stored = await write("meta", metadata);
			return {
				header: {
					attempt,
					requested,
					delivered: members.length,
					metadata_size: stored.size,
					metadata_digest: stored.digest,
				},
				members,
			};
		},
	};
}
