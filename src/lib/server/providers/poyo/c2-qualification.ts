import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { sameQueueKey, type VideoQueueRow } from "../../../shared/media-catalog/queue-row";
import type { PoyoVideoBody } from "../../../shared/video-studio/poyo-video";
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
/** Append only. The offline candidate has no production issuance. */
export const c2Issuers: readonly C2Issuer[] = [];
export type C2Qualification = {
	readonly pins: C2Pins;
	readonly issuers: readonly C2Issuer[];
	/** A reviewed AVC result withdraws fresh HEVC admission, never historical Save. */
	readonly contradiction?: string;
};

const sha256 = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
// The literal sampled body in SPEC-first-saved-video, distinct from the settings-level scope.
const sample = "5b1d8667bf9a1346c3fcb0246bba0c2b5cba74a86c08a691717a87d30c3bbb92";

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
		contract: sha256({ candidate, pins, scope: literal ? { sample } : c2Profile }),
	};
}

/** A literal contradiction never changes the general row or the default in the composer. */
export function c2Projection(row: VideoQueueRow, current?: C2Qualification) {
	if (!current || current.contradiction !== undefined) return row;
	const candidate = c2Candidate(row, current.pins);
	return candidate &&
		current.issuers.some(
			({ digest, profile }) => digest === candidate.contract && profile === c2Profile,
		)
		? candidate
		: row;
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

/** Queue starts from the held row. Only a matching admission may relax its 1080p hold. */
export function c2Selection(
	row: VideoQueueRow,
	current: C2Qualification | undefined,
	resolution: unknown,
) {
	const projected = c2Projection(row, current);
	if (resolution !== "1080p") return { row: projected };
	if (projected !== row) return { row: projected, scope: c2Profile } as const;
	if (current?.contradiction) {
		const literal = c2Candidate(row, current.pins, true);
		if (literal?.contract === current.contradiction)
			return { row: literal, scope: "literal" } as const;
	}
	return null;
}
