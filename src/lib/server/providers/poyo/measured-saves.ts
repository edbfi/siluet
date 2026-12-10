// Save limits a review set from a recorded check (owner decisions, 2026-12-10): where an operation
// has no duration field and its documentation states no output length, the length Siluet measured
// on a paid check of that exact model and operation sets its Save limit, with basis `measured`.
// The record and its clip's facts stay beside the adapter; the clip itself stays outside Git.
import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import {
	saveAllowanceSeconds,
	saveSecondsProblem,
} from "../../../shared/video-studio/save-profile";
import wan22Fast from "./wan2.2-text-to-video-fast.check.json";

/** What a measured limit reads of one Poyo.ai check record. */
export type MeasuredRecord = {
	readonly model: string;
	readonly page: { readonly sha256: string };
	readonly request: { readonly body: { readonly model: string } };
	readonly download?: { readonly status: number; readonly sha256: string };
	readonly file: { readonly sha256: string; readonly duration: number };
	readonly outcome: string;
};

/** The committed Poyo.ai check records a measured limit may rest on. */
export const measuredRecords: readonly MeasuredRecord[] = [wan22Fast];

/** A record's digest, over its canonical JSON. */
export const measuredRecordDigest = (record: MeasuredRecord) =>
	createHash("sha256").update(canonicalJson(record)).digest("hex");

/**
 * One reviewed measured limit. It binds the record's digest, the model's catalog schema digest and
 * the docs page the record ran under, which states no output length. A re-pin that changes the
 * schema, such as one adding a duration field, drops it, and `catalog:drift` watches the page.
 */
export type MeasuredSave = {
	readonly model: string;
	readonly operation: string;
	readonly seconds: number;
	readonly reviewed: string;
	readonly record: string;
	/** The row's catalog schema SHA-256 when the check ran, unchanged at the current pin. */
	readonly catalog: string;
	/** The model's docs page, which states no output length, at the digest the record ran under. */
	readonly page: { readonly url: string; readonly sha256: string };
	/** The SHA-256 of the clip D6 measured and the presented duration it read, in seconds. */
	readonly clip: string;
	readonly measured: number;
};

export const measuredSaves: readonly MeasuredSave[] = [
	// Checked 2026-12-09 at 480p and 16:9; the clip lasts 5.031 s (161 frames at 32 fps), so a
	// 5 s limit with Gallery's 1 s allowance saves it. One clip cannot show every clip's length,
	// which is why the limit is measured, not documented.
	{
		model: "wan2.2-text-to-video-fast",
		operation: "text-to-video",
		seconds: 5,
		reviewed: "2026-12-10",
		record: "b2392038a5dc04f58e896833dc4166fba065ddfbdba2ff36b433f429cf162d5e",
		catalog: "f894b36fac4f397c25d9f917a1be7583ef60392f0b68a56fddf092bfe9495a6d",
		page: {
			url: "https://docs.poyo.ai/api-manual/video-series/wan2.2-text-to-video-fast.md",
			sha256: "6c3555aa59d1bd40b80a9ce8188bce5e99aac40c55ecfdd77a0541e574d0da61",
		},
		clip: "ad10271a0a696d82304c5bbd0a3e4d9c039faa609b5cd9794a7dcda281b34118",
		measured: 5.031,
	},
];

/** What a measured limit reads of a derived row. */
export type MeasuredRow = {
	readonly model: string;
	readonly catalog: string | null;
	/** Whether the row documents a duration field in any form, a gap or a construct included. */
	readonly durationField: boolean;
};

/**
 * Why a reviewed measured limit does not hold for one row's operation, or null. It needs no
 * duration field, the schema and docs page the record ran under, a record of that exact model
 * that settled an MP4 whose clip the review names, and a limit of 1–60 s that the measured length
 * fits within Gallery's allowance.
 */
export function measuredSaveProblem(
	entry: MeasuredSave,
	row: MeasuredRow,
	records: readonly MeasuredRecord[] = measuredRecords,
) {
	if (row.durationField) return "the row documents a duration field";
	if (entry.model !== row.model || entry.catalog !== row.catalog)
		return "the review binds another schema";
	const record = records.find((candidate) => candidate.model === entry.model);
	if (!record || measuredRecordDigest(record) !== entry.record)
		return "no committed record matches the review";
	if (
		record.request.body.model !== entry.model ||
		record.outcome !== "mp4" ||
		record.page.sha256 !== entry.page.sha256 ||
		record.download?.status !== 200 ||
		record.download.sha256 !== record.file.sha256 ||
		record.file.sha256 !== entry.clip ||
		record.file.duration !== entry.measured
	)
		return "the record does not show the measured clip";
	if (saveSecondsProblem(entry.seconds) !== null) return "the limit is not 1–60 whole seconds";
	if (!(entry.measured > 0 && entry.measured <= entry.seconds + saveAllowanceSeconds))
		return "the measured length exceeds the limit and its allowance";
	return null;
}

/** The measured Save limit of one row's operation and how it was set, or null without one. */
export function measuredSaveFor(row: MeasuredRow, operation: string) {
	const entry = measuredSaves.find(
		(candidate) => candidate.model === row.model && candidate.operation === operation,
	);
	if (!entry || measuredSaveProblem(entry, row) !== null) return null;
	return {
		seconds: entry.seconds,
		quote: `Poyo.ai documents no output length and no duration field. Siluet measured ${entry.measured} s on its recorded check of this mode (clip ${entry.clip.slice(0, 7)}), reviewed ${entry.reviewed}.`,
	};
}
