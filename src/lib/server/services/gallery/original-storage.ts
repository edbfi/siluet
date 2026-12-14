import { link, readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import {
	type Classification,
	type OriginalClaim,
	originalName,
	originalRecords,
} from "../../db/gallery-original";
import type { Installation } from "../../db/installation";
import type { captureOriginal } from "./capture";
import { checkMember, memberStat } from "./image-set";
import { identity } from "./reads/files";
import { type Publication, syncDirectory } from "./storage";

type Captured = Awaited<ReturnType<typeof captureOriginal>>;
const attempt =
	/^capture-([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\.part$/;
const original = /^original-[a-f0-9]{32}$/;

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
		if (stat?.isFile() && stat.size === BigInt(row.size) && identity(stat) === row.file_identity)
			return row;
		const checked = await checkMember(path, row, row.size, false, signal);
		if (checked && (await checked.unchanged())) {
			const file_identity = identity(checked.identity);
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
	}
	return {
		async get(jobId: string, position: number, signal?: AbortSignal, revision?: string) {
			const row = await records.get(jobId, position);
			if (!row || (revision !== undefined && row.revision !== revision)) return null;
			signal?.throwIfAborted();
			return withPath(await inspect(row, signal));
		},
		async list(jobId: string) {
			return (await records.list(jobId)).map(withPath);
		},
		async pending() {
			return (await records.pending()).map(withPath);
		},
		/** Consume exactly the private attempt returned by captureOriginal. The caller
		 * settles the D9 claim when all positions have finished. */
		async publish(claim: OriginalClaim, file: Captured): Promise<Publication> {
			const name = basename(file.path);
			const revision = attempt.exec(name)?.[1].replaceAll("-", "");
			if (!revision || file.path !== join(directory, name))
				throw new Error("Invalid capture path.");
			const path = pathOf(revision);
			let linked = false;
			try {
				// The new name cannot replace another revision. Make it durable before the row.
				await link(file.path, path);
				linked = true;
				await rm(file.path);
				await syncDirectory(directory);
				const checked = await checkMember(path, file, file.size, false);
				if (!checked) throw new Error("The captured original failed its integrity check.");
				const saved = await records.publish(
					claim,
					{
						revision,
						size: file.size,
						digest: file.digest,
						file_identity: identity(checked.identity),
					},
					checked.unchanged,
				);
				if (saved) return "saved";
			} catch (error) {
				try {
					await rm(file.path, { force: true });
				} finally {
					if (linked && !(await records.find(revision))) await retire(revision);
				}
				throw error;
			}
			await retire(revision);
			return "fenced";
		},
		async classify(revision: string, outcome: Classification) {
			const row = await records.find(revision);
			if (row?.classification !== "pending" || !row.available) return false;
			const checked = await checkMember(pathOf(revision), row, row.size, false);
			// A prior copy can disappear while the replacement is being verified.
			// Refresh availability before deciding whether it is safe to discard the retry.
			if (checked && row.candidate) {
				const prior = await records.get(row.job_id, row.position);
				if (prior) await inspect(prior);
			}
			const { updated, retired } = await records.classify(
				revision,
				outcome,
				async () => !!checked && (await checked.unchanged()),
			);
			if (retired) {
				await retire(retired);
				await records.finishRemoval(retired);
			}
			return updated;
		},
		/** Startup only, before transfers start. Never submit or request a new delivery. */
		async recover() {
			const keep = new Set<string>();
			for (const row of await records.recover()) {
				const checked = await inspect(row);
				if (!checked.available && checked.candidate) continue;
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
			if (removed) await syncDirectory(directory);
		},
	};
}
