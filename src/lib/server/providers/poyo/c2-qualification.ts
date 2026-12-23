import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { sameQueueKey, type VideoQueueRow } from "../../../shared/media-catalog/queue-row";
import type { RowSchemas } from "../../../shared/media-catalog/schema";
import type { PoyoVideoBody } from "../../../shared/video-studio/poyo-video";
import december14 from "./seedance-2.5-c2.2026-12-14.json";
import december18 from "./seedance-2.5-c2.2026-12-18.json";
import december19 from "./seedance-2.5-c2.2026-12-19.json";
import december21 from "./seedance-2.5-c2.2026-12-21.json";
import december21Examples from "./seedance-2.5-c2.2026-12-21-examples.json";
import reissue from "./seedance-2.5-c2.2026-12-22.json";
import { textFrameRoute } from "./text-frame-qualification";

export const c2Key = {
	provider: "poyo",
	model: "seedance-2.5",
	route: textFrameRoute,
	operation: "text-to-video",
} as const;
export const c2Profile = "seedance-2.5-hvc1-main10-bt709-v1";
export const c2Options = {
	aspect_ratio: "16:9",
	duration: 4,
	generate_audio: false,
	resolution: "1080p",
} as const;

export type C2Pins = Readonly<Record<"provider" | "status" | "maker" | "host", string>>;
export type C2Issuer = { readonly digest: string; readonly profile: typeof c2Profile };
// Sampling and issuance are distinct. Only the regenerated settings-level digest issues claims.
const sampledRow = "5fab5f15763264bc81b6c9536362615f5e5037f9fa23a8e6111881558f756137";
const originalAdmission: C2Issuer = {
	digest: "07f38b08e5ecc379a69e04bee18915ca35a3c5743e1e6ede4a7440d925df724b",
	profile: c2Profile,
};
export const c2Admission: C2Issuer = {
	digest: reissue.admissionRowSha256,
	profile: c2Profile,
};
export const c2AutoAdmission = {
	digest: "d4bf2a2215a6eb18ccb57f43755c2fd3c8ee42d9b80b4df03c2db4e26fdbbb3d",
	heldDigest: "5824c497e9aa1d96618bb7005fca717cda4440a2a72bca67b9e9d6c5895c3328",
	profile: c2Profile,
} as const;
/** Append only. Save does not depend on the current catalog or fresh admission. */
export const c2Issuers: readonly C2Issuer[] = [
	originalAdmission,
	{ digest: december14.admissionRowSha256, profile: c2Profile },
	{ digest: december18.admissionRowSha256, profile: c2Profile },
	{ digest: december19.admissionRowSha256, profile: c2Profile },
	{ digest: december21.admissionRowSha256, profile: c2Profile },
	{ digest: december21Examples.admissionRowSha256, profile: c2Profile },
	c2Admission,
	c2AutoAdmission,
];
export type C2Qualification = {
	readonly pins: C2Pins;
	/** An issuer without `heldDigest` binds the original sampled row. */
	readonly issuers: readonly (C2Issuer & { readonly heldDigest?: string })[];
	/** A reviewed AVC result withdraws fresh HEVC admission, never historical Save. */
	readonly contradiction?: string;
};

const sha256 = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");

export const c2Input = "a111be3789d0bad2c0c918fc59ff626db35f64e5aae6af68c670cbe5f8c3c921";
export function c2AutoSchemas(schemas: RowSchemas) {
	return [schemas.catalog, schemas.rest].every(
		(entry) => !!entry?.schema && entry.sha256 === c2Input && sha256(entry.schema) === c2Input,
	);
}

// The literal sampled body in SPEC-first-saved-video, distinct from the settings-level scope.
const sample = "5b1d8667bf9a1346c3fcb0246bba0c2b5cba74a86c08a691717a87d30c3bbb92";

const admissionDigest = (candidate: VideoQueueRow, pins: C2Pins, literal = false) =>
	sha256({ candidate, pins, scope: literal ? { sample } : c2Profile });

function issuedBase(current: C2Qualification, digest: string) {
	const issuer = current.issuers.find(
		(issuer) => issuer.digest === digest && issuer.profile === c2Profile,
	);
	return issuer && (issuer.heldDigest ?? sampledRow);
}

/** Bind the original row, projected choices and reviewed sources before comparing with issuance. */
export function c2Candidate(
	row: VideoQueueRow,
	pins: C2Pins,
	literal = false,
): VideoQueueRow | undefined {
	if (
		!sameQueueKey(row.key, c2Key) ||
		row.save?.seconds !== 30 ||
		row.d4.d4 !== "closed-absent" ||
		![row.contract, pins.provider, pins.status, pins.maker, pins.host].every((pin) =>
			/^[a-f0-9]{64}$/.test(pin),
		)
	)
		return;
	const { cells } = row;
	const target = cells?.held.find(
		({ cell, state }) =>
			state === "pending" && cell.resolution === "1080p" && cell.aspect_ratio === "16:9",
	);
	if (!cells || !target) return;
	const { resolution, ...rest } = c2Options;
	const verified = {
		[resolution]: Object.fromEntries(Object.entries(rest).map(([name, value]) => [name, [value]])),
	};
	const candidate = {
		...row,
		fields: row.fields.map((field) => ({
			...field,
			...(field.wire === "resolution" && { verified }),
			...(!literal &&
				Object.hasOwn(c2Options, field.wire) && {
					preselect: c2Options[field.wire as keyof typeof c2Options],
				}),
		})),
		cells: {
			...cells,
			offered: [...cells.offered, target.cell],
			held: cells.held.filter((entry) => entry !== target),
		},
	};
	return {
		...candidate,
		contract: admissionDigest(candidate, pins, literal),
	};
}

/** A literal contradiction never changes the general row or the default in the composer. */
export function c2Projection(row: VideoQueueRow, current?: C2Qualification) {
	if (!current || current.contradiction !== undefined) return row;
	const candidate = c2Candidate(row, current.pins);
	return candidate && issuedBase(current, candidate.contract) === row.contract ? candidate : row;
}

export function c2BodyMatches(body: PoyoVideoBody, literal: boolean) {
	const prompt = body.input.prompt;
	return (
		typeof prompt === "string" &&
		prompt.length > 0 &&
		canonicalJson(body) ===
			canonicalJson({ model: c2Key.model, input: { prompt, ...c2Options } }) &&
		(!literal || sha256(body) === sample)
	);
}

/** Never promote a held server row during Queue. Recheck the entire projected row
 * against the sampled contract and current evidence, including its default and verified tier. */
export function c2Selection(
	row: VideoQueueRow,
	current: C2Qualification | undefined,
	resolution: unknown,
) {
	if (row.cells?.offered.some((cell) => cell.resolution === c2Options.resolution)) {
		// Inconsistent pins stale the entire projection until it is regenerated.
		const contract = current && issuedBase(current, row.contract);
		if (
			!current ||
			!contract ||
			current.contradiction !== undefined ||
			admissionDigest({ ...row, contract }, current.pins) !== row.contract
		)
			return null;
		return resolution === c2Options.resolution ? ({ row, scope: c2Profile } as const) : { row };
	}
	// Auto is valid only on a complete projection that retained the sampled 1080p choice.
	if (row.cells?.offered.some((cell) => cell.aspect_ratio === "auto")) return null;
	if (resolution !== c2Options.resolution) return { row };
	if (current?.contradiction && row.contract === sampledRow) {
		const literal = c2Candidate(row, current.pins, true);
		if (literal?.contract === current.contradiction)
			return { row: literal, scope: "literal" } as const;
	}
	return null;
}
