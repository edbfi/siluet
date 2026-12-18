import { setBounds } from "../../shared/gallery/image-set";
import { parseReferenceUrl } from "../../shared/image-studio/references";
import type { ProviderId } from "../../shared/providers/connections";
import { imageResultUrl, type TaskObservation } from "./image-job";

/** One-based like Gallery. For positioned layers, the base is 1 and Layer N is N + 1. */
export type ResultLink = Readonly<
	{ position: number; role: "primary" | "alternate" } & (
		| { state: "available"; url: string }
		| { state: "missing" | "failed" | "invalid" }
	)
>;

type Identity = { provider: ProviderId; taskId: string; model: string };
type Fields = Record<string, unknown>;
export type ResultFile =
	{ entry: Fields; url: unknown; alternate?: unknown } | { state: "failed" | "invalid" };
type ReportedIdentity = Omit<Identity, "model"> & { model?: string };
type Candidate = { model?: string; link: ResultLink };

// Some legacy status calls know only the task ID. Check reported models against the
// reserved job when consuming the original observation. Neither JSON, object spreads
// nor formatters inspecting a Save result get the private candidates or the raw reply.
const observations = new WeakMap<
	TaskObservation,
	ReportedIdentity & { candidates: Candidate[] | null; billingOnly: boolean }
>();

function matchingTask(observation: TaskObservation, expected: Identity) {
	const source = observations.get(observation);
	if (
		source?.provider === expected.provider &&
		source.taskId === expected.taskId &&
		(source.model === undefined || source.model === expected.model)
	)
		return source;
}

// On Refresh, a failed task or a rejected video output can settle billing only.
export function matchesBillingOnly(observation: TaskObservation, expected: Identity) {
	return matchingTask(observation, expected)?.billingOnly === true;
}

/** A matching empty completion can shorten retention. Rejected evidence cannot. */
export function observedResultLinks(
	observation: TaskObservation,
	expected: Identity,
): readonly ResultLink[] | null {
	const source = matchingTask(observation, expected);
	if (!source?.candidates || observation.kind !== "observed" || observation.state !== "completed")
		return null;
	return source.candidates.map(({ model, link }) =>
		model === undefined || model === expected.model
			? link
			: { position: link.position, role: link.role, state: "invalid" },
	);
}

/** Public syntax only. Preserve the exact signed string. Only Save resolves or connects. */
export function resultLinkUrl(value: unknown) {
	const url = imageResultUrl(value);
	return url?.isWellFormed() && parseReferenceUrl(url)?.url === url ? url : null;
}

// Save and Jobs must both reject a failed result, even if it includes a URL.
export function conflictingResult(fields: Fields) {
	return (
		fields.error != null ||
		fields.status === "failed" ||
		("success" in fields && fields.success !== true)
	);
}

export function conflictingOutput(file: ResultFile | undefined) {
	return !file || !("entry" in file) || conflictingResult(file.entry);
}

// false means contradictory evidence. An absent model is permitted on legacy reads.
function resultModel(taskId: string, model: string | undefined, fields: Fields) {
	return conflictingResult(fields) ? false : identityModel(taskId, model, fields);
}

function identityModel(taskId: string, model: string | undefined, fields: Fields) {
	if ("task_id" in fields && fields.task_id !== taskId) return false;
	for (const key of ["model", "model_id"]) {
		if (!(key in fields)) continue;
		const value = fields[key];
		if (typeof value !== "string" || !value || (model !== undefined && model !== value))
			return false;
		model = value;
	}
	return model;
}

function linkAt(position: number, role: ResultLink["role"], value: unknown): ResultLink {
	const url = resultLinkUrl(value);
	return url
		? { position, role, state: "available", url }
		: { position, role, state: value == null ? "missing" : "invalid" };
}

export function recordResultLinks(
	observation: TaskObservation,
	identity: ReportedIdentity,
	envelopes: readonly Fields[],
	files: readonly (ResultFile | undefined)[],
	video?: "ordinary" | "rejected",
) {
	if (observation.kind !== "observed") return;
	const { provider, taskId } = identity;
	const failed = provider === "toapis" && observation.state === "failed";
	if (!failed && observation.state !== "completed") return;
	const billingOnly = failed || video === "rejected";
	let model = identity.model;
	for (const envelope of envelopes) {
		const reported = billingOnly
			? identityModel(taskId, model, envelope)
			: resultModel(taskId, model, envelope);
		if (reported === false) return;
		model = reported;
	}
	// Preserve gaps on first completion, never a rejected URL.
	if (billingOnly && files.some((file) => file && "entry" in file)) {
		observations.set(observation, { provider, taskId, model, candidates: null, billingOnly });
		return;
	}
	const candidates: Candidate[] = [];
	for (const [index, file] of files.entries()) {
		const position = index + 1;
		if (!file || "state" in file) {
			candidates.push({
				model,
				link: { position, role: "primary", state: file?.state ?? "missing" },
			});
			continue;
		}
		const reported = resultModel(taskId, model, file.entry);
		// A lone file can be the only source of model evidence for the task.
		// In sets, isolate conflicts to their positions and keep valid siblings.
		if (reported === false) {
			if (files.length === 1) return;
			candidates.push({ model, link: { position, role: "primary", state: "invalid" } });
			continue;
		}
		if (files.length === 1) model = reported;
		candidates.push({ model: reported, link: linkAt(position, "primary", file.url) });
		if (file.alternate != null)
			candidates.push({ model: reported, link: linkAt(position, "alternate", file.alternate) });
	}
	// Keep the initial gaps, but don't shorten a prior link's lifetime when
	// a reported clip has no usable primary or alternate URL.
	const unusableClip =
		video === "ordinary" &&
		files.length > 0 &&
		!candidates.some(({ link }) => link.state === "available");
	observations.set(observation, {
		provider,
		taskId,
		model,
		candidates,
		billingOnly: billingOnly || unusableClip,
	});
}

export function validResultCount(count: number) {
	return Number.isInteger(count) && count >= setBounds.min && count <= setBounds.max;
}

/** Never select a winner for a duplicate index, even if only one URL is valid. */
export function putResultFile(
	files: (ResultFile | undefined)[],
	index: unknown,
	count: number,
	file: ResultFile,
) {
	if (typeof index === "number" && Number.isInteger(index) && index >= 0 && index < count)
		files[index] = files[index] ? { state: "invalid" } : file;
}
