// An ordered set of 2–15 images saved from one request (multi-output image sets spec).

/** The fewest and most images one set holds. */
export const setBounds = { min: 2, max: 15 } as const;

/** A member's 1-based position in request or delivery order. */
export type SetPosition = number;

export function isSetPosition(value: unknown): value is SetPosition {
	return (
		typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= setBounds.max
	);
}

/** The route segment of a member, or null when it names no position. */
export function parseSetPosition(segment: string) {
	if (!/^[1-9][0-9]?$/.test(segment)) return null;
	const position = Number(segment);
	return isSetPosition(position) ? position : null;
}

export type SetMime = "image/png" | "image/jpeg" | "image/webp";
/** The Gallery profile a set's members save under (G13, G13b). */
export type SetProfile = "standard" | "8k";

/** Save contract v2: what the claim binds for an ordered set. */
export type SetSave = {
	readonly version: 2;
	readonly kind: "ordered-image-set";
	readonly count: number;
	readonly mimes: readonly SetMime[];
	readonly profile: SetProfile;
};

export function orderedSetSave(
	count: number,
	mimes: readonly SetMime[],
	profile: SetProfile,
): SetSave {
	return { version: 2, kind: "ordered-image-set", count, mimes, profile };
}

const mimes = new Set<unknown>(["image/png", "image/jpeg", "image/webp"]);

/** A stored contract's save terms, or null when they are not a valid v2 set contract. */
export function readSetSave(value: unknown): SetSave | null {
	if (typeof value !== "object" || value === null) return null;
	const save = value as Record<string, unknown>;
	if (
		Object.keys(save).length !== 5 ||
		save.version !== 2 ||
		save.kind !== "ordered-image-set" ||
		typeof save.count !== "number" ||
		!Number.isInteger(save.count) ||
		save.count < setBounds.min ||
		save.count > setBounds.max ||
		(save.profile !== "standard" && save.profile !== "8k") ||
		!Array.isArray(save.mimes) ||
		save.mimes.length < 1 ||
		!save.mimes.every((mime) => mimes.has(mime)) ||
		new Set(save.mimes).size !== save.mimes.length
	)
		return null;
	return orderedSetSave(save.count, save.mimes as SetMime[], save.profile);
}

export function sameSetSave(a: SetSave, b: SetSave) {
	return (
		a.count === b.count &&
		a.profile === b.profile &&
		a.mimes.length === b.mimes.length &&
		a.mimes.every((mime, index) => b.mimes[index] === mime)
	);
}

/** A position's final outcome. */
export type MemberState = "saved" | "refused" | "failed" | "unavailable" | "undelivered";

/**
 * Why a position holds no saved image. Siluet writes only these codes, so nothing a provider
 * sends reaches Jobs, Gallery or the database.
 */
export const memberReasons = {
	/** The decoder warned: the file is damaged. */
	decode: "refused",
	/** The image is outside the Gallery profile. */
	profile: "refused",
	/** The image type is outside the set's contract. */
	mime: "refused",
	/** The provider reported this image failed. */
	provider: "failed",
	/** The provider returned no image for this position. */
	undelivered: "undelivered",
	/** The link failed the delivery policy before any request. */
	link: "unavailable",
	/** The provider's link expired before this image downloaded. */
	expired: "unavailable",
	/** Save could not finish the transfer or publish the preview. */
	transfer: "unavailable",
} as const satisfies Record<string, Exclude<MemberState, "saved">>;

export type MemberReason = keyof typeof memberReasons;

export type MemberOutcome =
	| { position: SetPosition; state: "saved" }
	| { position: SetPosition; state: Exclude<MemberState, "saved">; reason: MemberReason };

/** Requested, delivered and saved counts with each position's outcome. */
export type SetSummary = {
	requested: number;
	delivered: number;
	saved: number;
	members: MemberOutcome[];
};

/** Each reason as Jobs and Gallery state it. */
export const memberReasonText: Record<MemberReason, string> = {
	decode: "The image file is damaged.",
	profile: "The image is outside Gallery's limits.",
	mime: "The image type is not one this set saves.",
	provider: "The provider reported this image failed.",
	undelivered: "The provider did not deliver this image.",
	link: "The provider's link was not usable.",
	expired: "The provider's link expired before this image downloaded.",
	transfer: "The image could not be saved.",
};

/** "N images" when every requested image saved, otherwise "k of N". */
export function setBadge({ requested, saved }: Pick<SetSummary, "requested" | "saved">) {
	return saved === requested ? `${requested} images` : `${saved} of ${requested}`;
}

/** Gallery's words for a set. The Kling series keeps its shipped panel wording. */
export function setWords(series: boolean | undefined) {
	return series
		? {
				title: "Image series",
				kind: "image series",
				member: "Panel",
				list: "Panels in this series",
			}
		: { title: "Image set", kind: "image set", member: "Image", list: "Images in this set" };
}

/** What Remove deletes: the saved members only. The Kling series keeps its panel wording. */
export function removalWords(saved: number, series: boolean | undefined) {
	const noun = series ? "panel" : "image";
	if (saved === 1) return `the saved ${noun}`;
	if (series && saved === 2) return "both panels";
	return `all ${saved} saved ${noun}s`;
}
