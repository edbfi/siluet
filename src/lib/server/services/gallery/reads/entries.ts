import { isKlingSet } from "../../../../shared/gallery/kling-image-set";
import * as items from "../../../db/gallery-items";
import { positionedHeader } from "../../../db/gallery-positioned";
import { type gallerySetStore, type SavedMember, savedMembers } from "../../../db/gallery-set";
import type { Installation } from "../../../db/installation";
import { memberPath } from "../image-set";
import { positionedManifest, positionedPresent, readPositionedText } from "../positioned-storage";
import { hasPoster, posterRevision, readPoster } from "../poster-storage";
import { singleAvailable, statFile } from "./files";

export const isSeries = (row: items.GalleryItem) =>
	isKlingSet({
		provider: row.job_provider ?? undefined,
		model: row.job_model ?? undefined,
		operation: row.job_operation,
	});

/** Gallery tiles and details describe the current revision, without exposing its file paths or digests. */
export function galleryEntries(
	installation: Installation,
	sets: ReturnType<typeof gallerySetStore>,
) {
	const { directory, use } = installation;
	const update = items.liveUpdate(installation);

	async function filesPresent(id: string, members: readonly SavedMember[]) {
		for (const member of members)
			if (!(await statFile(memberPath(directory, id, member), member.size))) return false;
		return true;
	}

	async function entry(row: items.GalleryItem, detail = false) {
		let available = row.state === "saved";
		const members = row.set_attempt ? await sets.members(row.job_id, row.set_attempt) : undefined;
		const saved = members && savedMembers(members);
		const positioned = row.positioned_attempt
			? await use((db) => positionedHeader(db, row.job_id))
			: undefined;
		const manifest = positioned
			? await use((db) => positionedManifest(db, row.job_id, positioned))
			: null;
		const layerText =
			positioned && available && detail
				? await readPositionedText(directory, row.job_id, positioned)
				: null;
		if (available && positioned) {
			available = Boolean(
				manifest &&
					(!detail || layerText) &&
					(await positionedPresent(directory, row.job_id, manifest)),
			);
			if (!available) await items.markPositionedUnavailable(update, row.job_id, positioned);
		} else if (available && row.mime !== "video/mp4" && row.set_attempt) {
			available =
				members?.length === row.requested &&
				!!saved?.length &&
				(await filesPresent(row.job_id, saved));
			if (!available) await sets.unavailable(row.job_id, row.set_attempt);
		} else if (available) {
			available = await singleAvailable(directory, update, row);
		}
		const video = available && row.mime === "video/mp4";
		const poster =
			video && (detail ? await readPoster(directory, row) : await hasPoster(directory, row));
		return {
			...(poster && { poster: true }),
			...(detail && video && { revision: posterRevision(row) }),
			jobId: row.job_id,
			mime: row.mime,
			savedAt: row.saved_at,
			...(row.mime === "video/mp4" && { duration: row.duration }),
			...(row.video_codec &&
				row.video_colour && { codec: row.video_codec, colour: row.video_colour }),
			width: row.width,
			height: row.height,
			/** The saved file's bytes, which an image download reserves in the tab. */
			size: row.size,
			...(members &&
				saved && {
					/** The Kling series, which keeps its shipped panel wording. */
					series: isSeries(row),
					set: {
						requested: row.requested ?? members.length,
						delivered: row.delivered ?? saved.length,
						saved: saved.length,
					},
					members: members.map((member) =>
						member.state === "saved"
							? {
									position: member.position,
									state: member.state,
									mime: member.mime,
									width: member.width,
									height: member.height,
									size: member.size,
								}
							: { position: member.position, state: member.state, reason: member.reason },
					),
				}),
			...(positioned && { layerCount: positioned.delivered - 1 }),
			...(available &&
				detail &&
				layerText &&
				manifest && {
					layers: manifest.members.map(({ digest: _digest, ...member }, index) => ({
						...member,
						...layerText[index],
					})),
				}),
			available,
		};
	}

	return {
		async list() {
			const rows = await use(items.galleryList);
			const entries = [];
			for (const row of rows) entries.push(await entry(row));
			if (!entries.length) return entries;
			const visible = await use(items.visibleGalleryIds);
			return entries.filter((item) => visible.has(item.jobId));
		},
		async get(id: string, view: "detail" | "tile" = "detail") {
			const row = await use((db) => items.galleryWithJob(db, id));
			if (!row || row.state === "deleting") return null;
			const detail = await entry(row, view === "detail" || row.mime !== "video/mp4");
			const current = await use((db) => items.galleryMedia(db, id));
			return current && current.state !== "deleting" ? detail : null;
		},
		/** Whether a job is the Kling series, whose downloads keep their panel names. */
		async series(id: string) {
			const job = await use((db) => items.galleryJob(db, id));
			return Boolean(job && isKlingSet(job));
		},
	};
}
