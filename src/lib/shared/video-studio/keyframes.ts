import { parseReferenceUrl } from "../image-studio/references";
import { grouped } from "../text";
import { labelFrameLimits } from "./frame-limits";
import { assetReviewDisclosure, fallbackPriceDisclosure } from "./seedance-review";

// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5/generation (2026-11-24):
// image_with_roles takes first_frame and last_frame, video_with_roles takes reference_video;
// a URL over 2,048 bytes is refused.
export const frameLabels = {
	first_frame: "Starting frame",
	last_frame: "Ending frame",
	reference_video: "Source clip",
} as const;
export type FrameRole = keyof typeof frameLabels;
const frameHint = "Public HTTP or HTTPS image URL, up to 2,048 UTF-8 bytes. Siluet never opens it.";
export const imageFrameHints = { first_frame: frameHint, last_frame: frameHint } as const;
/** The kind of media a role sends, as the estimator classifies it. */
export const roleMedia = (role: FrameRole) => (role === "reference_video" ? "video" : "image");
export type Frame = { role: FrameRole; url: string; hostname: string };
const maxFrameUrlBytes = 2048;

export const keyframeDisclosures = [
	assetReviewDisclosure,
	`ToAPIs requires adaptive framing. BytePlus says the video keeps the starting frame’s aspect ratio. Siluet sends the frame links without opening them. Gallery limits the video to ${grouped(labelFrameLimits.edge)} px per edge and ${grouped(labelFrameLimits.area)} total pixels.`,
	"Use still images within ToAPIs’ 30 MB limit. BytePlus lists JPEG, PNG, WebP, BMP, TIFF, GIF, HEIC and HEIF, 300–6,000 px per edge and a width-to-height ratio of 0.4–2.5. BytePlus refuses direct images that contain real human faces. Whether this route enforces those limits is unverified. Siluet does not check them.",
	"Actual usage and account charges are unknown.",
	fallbackPriceDisclosure,
];

/** Why one frame URL cannot be sent, or null. Nothing is fetched. */
export function frameUrlProblem(
	role: FrameRole,
	value: string,
	scheme: "http-or-https" | "https" = "http-or-https",
): string | null {
	const label = frameLabels[role];
	if (!value.trim()) return `Enter a public URL for the ${label.toLowerCase()}.`;
	const reference = parseReferenceUrl(value);
	if (!reference || (scheme === "https" && !/^https:/i.test(reference.url))) {
		const allowed = scheme === "https" ? "HTTPS" : "HTTP or HTTPS";
		return `${label} requires a public ${allowed} URL without credentials.`;
	}
	if (new TextEncoder().encode(reference.url).length > maxFrameUrlBytes)
		return `${label} exceeds 2,048 UTF-8 bytes.`;
	return null;
}

export const duplicateFrames =
	"Starting frame and Ending frame use the same URL. Choose two distinct frames.";

/** The exact frames of an operation's roles, in order, each `{ role, url }`. */
export function readFrames(
	roles: readonly FrameRole[],
	slots: unknown,
): { frames: Frame[] } | { error: string } {
	if (!Array.isArray(slots) || slots.length !== roles.length)
		return { error: "Supply exactly the frames this operation requires." };
	const frames: Frame[] = [];
	for (const [index, role] of roles.entries()) {
		const slot: unknown = slots[index];
		if (
			!slot ||
			typeof slot !== "object" ||
			Object.keys(slot).length !== 2 ||
			!("role" in slot) ||
			slot.role !== role ||
			!("url" in slot) ||
			typeof slot.url !== "string"
		)
			return { error: `Enter a public URL for the ${frameLabels[role].toLowerCase()}.` };
		const problem = frameUrlProblem(role, slot.url);
		const reference = parseReferenceUrl(slot.url);
		if (problem || !reference) return { error: problem ?? "Invalid frame URL." };
		if (frames.some((frame) => frame.url === reference.url)) return { error: duplicateFrames };
		frames.push({ role, url: reference.url, hostname: reference.hostname });
	}
	return { frames };
}

/** Review names each frame by role and host; the complete URL never returns. */
export function frameReviewLabels(frames: readonly Frame[]) {
	return frames.map(({ role, hostname }) => `${frameLabels[role]} · ${hostname}`);
}
