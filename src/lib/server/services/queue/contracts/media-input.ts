import { isToapisVideoGeneration } from "../../../../shared/media-catalog/queue-row";
import {
	flashEditOperation,
	seedanceEditOperation,
} from "../../../../shared/media-catalog/registry";
import { wanMediaAddress } from "../../../../shared/media-catalog/toapis-wan26";
import { seedanceReferenceKind } from "../../../../shared/video-studio/seedance-references";
import type { ImageJob } from "../../../db/image-job-store";
import type { reviewSigner } from "../review-signature";
import { mediaFile } from "./media-file";

// A provider can return a clip or sound the creator sent as if it were the result. On these ToAPIs
// operations the job's binding carries a signed tag for every link that was sent. The stored
// contract does not change. A job from before this rule holds just its accepted click, and keeps its
// behavior.

type Sign = Awaited<ReturnType<typeof reviewSigner>>;
type Claim = Pick<
	ImageJob,
	"id" | "provider" | "model" | "operation" | "contract" | "save_seconds"
> &
	Partial<Pick<ImageJob, "business_id">>;
const prefix = "media1.";
// The accepted click, one tag per link in wire order (`i` an image, `f` a clip or sound), the seal.
const proof = /^media1\.([0-9a-f]{64})((?:\.[if][0-9a-f]{64}){1,12})\.([0-9a-f]{64})$/;
const click = /^[0-9a-f]{64}$/;

// An edit returns a clip much like the one it was sent.
const editsClip = (key: Readonly<Record<string, unknown>>) =>
	isToapisVideoGeneration(key) &&
	key.operation === seedanceEditOperation.key.operation &&
	(key.model === seedanceEditOperation.key.model || key.model === flashEditOperation.key.model);

/** New jobs on these operations sign what they send. */
export function signsMedia(key: Readonly<Record<string, unknown>>) {
	const kind = seedanceReferenceKind(key);
	return kind === "video" || kind === "image-audio" || editsClip(key);
}

/**
 * Whether this job's links must prove that they are not what it sent. On these operations only the
 * exact earlier binding goes without, so a damaged one is held and never read as an earlier job.
 */
export const needsMediaProof = (
	job: Pick<ImageJob, "provider" | "model" | "operation" | "binding">,
) =>
	job.binding?.startsWith(prefix) === true ||
	(signsMedia({ ...job, route: "POST /v1/videos/generations" }) && !click.test(job.binding ?? ""));

/** The accepted click a replay must match, whether or not the inputs were signed since. */
export function acceptedMediaClick(binding: string) {
	return proof.exec(binding)?.[1] ?? binding;
}

// An image cannot pass the MP4 check, so it keeps its query. A clip or sound is compared by its
// file, because a store can sign the same file again.
const imageTag = (sign: Sign, id: string, url: URL) =>
	`i${sign("toapis-media-image-v1", id, wanMediaAddress(url))}`;
const fileTag = (sign: Sign, id: string, url: URL) =>
	`f${sign("toapis-media-file-v1", id, mediaFile(url))}`;

/** Read from the request itself, so no link that is sent can go unsigned. */
function wireTags(sign: Sign, id: string, body: Readonly<Record<string, unknown>>) {
	const tags: string[] = [];
	for (const [field, tag] of [
		["image_with_roles", imageTag],
		["video_with_roles", fileTag],
		["audio_with_roles", fileTag],
	] as const) {
		const items = body[field];
		if (items === undefined) continue;
		if (!Array.isArray(items)) throw new Error("Invalid media inputs.");
		for (const item of items) tags.push(tag(sign, id, new URL(item.url)));
	}
	return tags;
}

const seal = (sign: Sign, job: Claim, accepted: string, tags: readonly string[]) =>
	sign(
		"toapis-media-input-v1",
		job.id,
		job.provider,
		job.model,
		job.operation,
		job.business_id,
		job.contract,
		job.save_seconds,
		accepted,
		tags,
	);

export function mediaBinding(
	sign: Sign,
	job: Claim,
	accepted: string,
	body: Readonly<Record<string, unknown>>,
) {
	const tags = wireTags(sign, job.id, body);
	const binding = ["media1", accepted, ...tags, seal(sign, job, accepted, tags)].join(".");
	if (!click.test(accepted) || !proof.test(binding)) throw new Error("Invalid media inputs.");
	return binding;
}

/** Without an intact proof there is no answer, so nothing is shown or saved. */
export function signedMediaGuard(job: Claim & Pick<ImageJob, "binding">, sign: Sign | undefined) {
	const match = proof.exec(job.binding ?? "");
	if (!sign || !match) return { distinctOutput: undefined };
	const [, accepted, joined, signature] = match;
	const tags = joined.slice(1).split(".");
	if (signature !== seal(sign, job, accepted, tags)) return { distinctOutput: undefined };
	const parsed = (value: unknown) => (typeof value === "string" ? URL.parse(value) : null);
	const submittedFile = (value: unknown) => {
		const url = parsed(value);
		return !!url && tags.includes(fileTag(sign, job.id, url));
	};
	return {
		distinctOutput: (value: unknown) => {
			const url = parsed(value);
			return !!url && !submittedFile(value) && !tags.includes(imageTag(sign, job.id, url));
		},
		submittedFile,
	};
}
