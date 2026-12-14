import { link, lstat, mkdir, open, readdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { layerFileName, mediaFileName } from "../../../shared/gallery/file-name";
import type { SetPosition } from "../../../shared/gallery/image-set";
import { largestImageBytes } from "../../../shared/gallery/limits";
import { galleryStagingStore } from "../../db/gallery-staging";
import { type RuntimeInstallation, runtimeEntry } from "../../db/runtime-installation";
import { hasDiskSpace, ScratchFull } from "../media-staging/scratch";
import { videoByteLimit } from "../video-media/limits";
import { checkMember, type FileIdentity } from "./image-set";
import { createSlots } from "./slots";
import { type galleryStorage, syncDirectory } from "./storage";

const partial =
	/^\.siluet-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.part$/;
type Source = NonNullable<Awaited<ReturnType<ReturnType<typeof galleryStorage>["exportSource"]>>>;

async function privateFolder(path: string) {
	const info = await lstat(path);
	return info.isDirectory() && info.uid === process.getuid?.() && !(info.mode & 0o077);
}

async function copy(source: Source, folder: string, name: string, signal: AbortSignal) {
	const nonce = crypto.randomUUID();
	const temp = join(folder, `.siluet-${nonce}.part`);
	const target = join(folder, name.replace(".", `-${nonce}.`));
	const file = await open(temp, "wx", 0o600);
	try {
		let identity: FileIdentity;
		const limit = source.mime === "video/mp4" ? videoByteLimit : largestImageBytes;
		try {
			const valid = await checkMember(source.path, source, limit, false, signal, async (chunk) => {
				signal.throwIfAborted();
				await file.writeFile(chunk);
			});
			if (!valid || !(await valid.unchanged())) {
				await source.unavailable();
				return null;
			}
			identity = valid.identity;
			await file.sync();
		} finally {
			await file.close();
		}
		// Check the copy itself before publishing it. A hard link adds a name atomically
		// and unlike rename it can never replace an earlier export.
		const checked = await checkMember(temp, source, limit, false, signal);
		if (!checked) throw new Error("The export copy failed its integrity check.");
		const path = await source.publish(identity, async () => {
			if (!(await checked.unchanged())) throw new Error("The export copy changed.");
			signal.throwIfAborted();
			await link(temp, target);
			return target;
		});
		if (!path) return null;
		// Publication transfers ownership. Never unlink the public name, even if a
		// directory sync fails: the creator may already have replaced the file.
		try {
			await syncDirectory(folder);
			await syncDirectory(dirname(folder));
			return { path };
		} catch {
			return { path, syncUnconfirmed: true };
		}
	} finally {
		// Once published, a cleanup failure must not invite another
		// export. Startup sweeps any private .part name left behind.
		await unlink(temp).catch(() => {});
	}
}

export function originalExports(
	installation: RuntimeInstallation,
	storage: ReturnType<typeof galleryStorage>,
) {
	const folder = join(installation.directory, "exports");
	const slots = createSlots(1);
	const staging = galleryStagingStore(installation);
	return {
		async recover() {
			try {
				if (!(await privateFolder(folder))) return;
			} catch (error) {
				if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
				throw error;
			}
			for (const file of await readdir(folder, { withFileTypes: true }))
				if (file.isFile() && partial.test(file.name)) await unlink(join(folder, file.name));
		},
		exportOriginal(id: string, request: AbortSignal, position?: SetPosition) {
			const entry = runtimeEntry(installation);
			const signal = AbortSignal.any([request, entry.closing.signal]);
			return slots.run(signal, async () => {
				if (entry.exporting) throw new Error("An export is already in progress.");
				const done = Promise.withResolvers<void>();
				const active = { settled: done.promise, bytes: 0 };
				entry.exporting = active;
				try {
					const source = await storage.exportSource(id, signal, position);
					if (!source) return null;
					await mkdir(folder, { mode: 0o700, recursive: true });
					if (!(await privateFolder(folder)))
						throw new Error("The exports directory must be private.");
					// Count pending S2 writes, active image reservations (including sets)
					// and room for the one video writer. Published files already reduce bavail.
					const images = (await staging.charged()).reduce(
						(sum, c) => sum + (c.attempt ? c.bytes : 0),
						0,
					);
					const pending = images + videoByteLimit + (entry.pendingScratch?.() ?? 0);
					if (!hasDiskSpace(folder, pending + source.size)) throw new ScratchFull();
					active.bytes = source.size;
					signal.throwIfAborted();
					const name = source.positioned
						? layerFileName(id, source.mime, position ?? 1)
						: mediaFileName(id, source.mime, position, source.series);
					return await copy(source, folder, name, signal);
				} finally {
					entry.exporting = undefined;
					done.resolve();
				}
			});
		},
	};
}
