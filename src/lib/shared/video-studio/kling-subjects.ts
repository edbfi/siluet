import { isPublicReferenceUrl } from "../image-studio/file-edit";
import { klingLinkProblem } from "./kling-references";
import { maxLinkLength } from "./poyo-references";

/** A Kling 3.0 Standard pair's subject: 2–4 image links or one video link, under a lasting name. */
export type NamedSubject = {
	name: string;
	description?: string;
	views?: string[];
	clip?: string;
};
/** Siluet's limits, taken from Kling's own API. Poyo.ai states none. */
export const maxSubjects = 3;
export const maxDescription = 100;

/**
 * The next number, after the last one used. It never goes back, so a removed subject's tag cannot
 * come to mean another one. The first subject also starts after every tag the prompt already has,
 * such as one Run again restored. `@element_1` also reads as the start of `@element_12`, so both
 * are never in use together.
 */
export function nextSubject(last: number, subjects: readonly { name: string }[], prompt: string) {
	let next = last;
	// Nine digits stay far below the longest name. No draft counts up to a longer tag.
	if (!subjects[0])
		for (const [, tag] of prompt.matchAll(/@element_(\d{1,9})/g)) next = Math.max(next, +tag);
	// Every number in use is lower, so only its name can start the new one.
	do next++;
	while (subjects.some(({ name }) => `element_${next}`.startsWith(name)));
	return next;
}

/**
 * The prompt's whole tags that name no subject, so `@element_1foo` is not `@element_1`. Other
 * scripts write no space after a tag, so it ends at the first character no name can have.
 */
export const missingSubjects = (prompt: string, subjects: readonly { name: string }[]) =>
	[...new Set(prompt.match(/@element_\w+/g))].filter(
		(tag) => !subjects.some(({ name }) => tag === `@${name}`),
	);

/**
 * Why each named subject's links cannot be sent yet, its description under `<name>-text`, and
 * `frames` when a frame is no public link: `empty` while nothing wrong was entered.
 */
export type SubjectProblems = Partial<Record<string, string>>;

/**
 * Every problem at once, so each subject explains itself. The subjects are trimmed, and the two
 * frames may share a link.
 */
export function subjectProblems(subjects: readonly NamedSubject[], frames: readonly string[]) {
	const problems: SubjectProblems = {};
	const links = frames.map((url) => url.trim());
	// A frame's link keeps the rules it has without subjects. Only a placeholder is refused as well.
	if (subjects[0] && !links.every(isPublicReferenceUrl))
		problems.frames = links.every((url) => !url || isPublicReferenceUrl(url)) ? "empty" : "frames";
	const seen = new Set(links);
	for (const { name, views, clip, description = "" } of subjects) {
		const sent = views ?? [clip ?? ""];
		// The same check as at Queue: public, never an upload's placeholder, and valid Unicode.
		const form = views ? "link" : "clip";
		const wrong = sent
			.map((url) =>
				isPublicReferenceUrl(url) && url.isWellFormed() ? klingLinkProblem(url, form) : form,
			)
			.find(Boolean);
		const repeated = sent.some((url) => seen.size === seen.add(url).size);
		if (views && (views.length < 2 || views.length > 4)) problems[name] = "views";
		else if (wrong) problems[name] = wrong;
		else if (repeated) problems[name] = "repeat";
		if ([...description].length > maxDescription || !description.isWellFormed())
			problems[`${name}-text`] = "description";
	}
	return problems;
}

/** The subjects as sent and measured: trimmed, without empty lines or an empty description. */
export const trimSubjects = (subjects: readonly NamedSubject[]): NamedSubject[] =>
	subjects.map((subject) => ({
		...subject,
		description: subject.description?.trim() || undefined,
		views: subject.views?.map((url) => url.trim()).filter(Boolean),
		clip: subject.clip?.trim(),
	}));

// The rest runs on the server alone.

const overlaps = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);
const plain = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => typeof value === "string" && value.length <= maxLinkLength;

/**
 * A list of subjects by shape alone, within the given limits. Its links are not checked. Kling
 * limits a name to 20 characters, which leaves twelve digits, so counting on never reaches it.
 */
export function isSubjectList(
	value: unknown,
	limits: { subjects: number; views: number } = { subjects: maxSubjects, views: 4 },
): value is NamedSubject[] {
	return (
		Array.isArray(value) &&
		value.length > 0 &&
		value.length <= limits.subjects &&
		Array.from(value).every(
			(subject, i) =>
				plain(subject) &&
				Object.keys(subject).every((key) =>
					["name", "description", "views", "clip"].includes(key),
				) &&
				typeof subject.name === "string" &&
				/^element_[1-9]\d{0,11}$/.test(subject.name) &&
				!value.slice(0, i).some(({ name }) => overlaps(name, subject.name as string)) &&
				(subject.description === undefined || text(subject.description)) &&
				(Object.hasOwn(subject, "views")
					? !Object.hasOwn(subject, "clip") &&
						Array.isArray(subject.views) &&
						subject.views.length <= limits.views &&
						Array.from(subject.views).every((url) => text(url) && url.trim())
					: text(subject.clip)),
		)
	);
}

/** The links a subject sends, in order. */
export const subjectLinks = ({ views, clip }: NamedSubject) => views ?? [clip ?? ""];

/** Poyo.ai's `kling_elements`. */
export const subjectInput = (subjects: readonly NamedSubject[]) =>
	trimSubjects(subjects).map(({ name, description, views, clip }) => ({
		name,
		...(description && { description }),
		...(views ? { element_input_urls: views } : { element_input_video_urls: [clip as string] }),
	}));

/** The exact `kling_elements` Siluet sends beside two frames, and nothing else. */
export function validSubjectInput(value: unknown, frames: unknown) {
	if (
		!Array.isArray(value) ||
		!Array.isArray(frames) ||
		!frames.every((url) => typeof url === "string")
	)
		return false;
	const subjects = value.map((item: unknown) => {
		if (!plain(item)) return null;
		const { element_input_urls: views, element_input_video_urls: clips, ...subject } = item;
		return {
			...subject,
			...(views !== undefined && { views }),
			...(clips !== undefined && {
				clip: Array.isArray(clips) && clips.length === 1 ? clips[0] : null,
			}),
		};
	});
	return (
		isSubjectList(subjects) &&
		!Object.keys(subjectProblems(subjects, frames)).length &&
		JSON.stringify(subjectInput(subjects)) ===
			JSON.stringify(
				value.map(({ name, description, ...media }) => ({
					name,
					...(description !== undefined && { description }),
					...media,
				})),
			)
	);
}

export const hasSubjectClip = (input: Readonly<Record<string, unknown>>) =>
	Array.isArray(input.kling_elements) &&
	input.kling_elements.some(
		(item) => plain(item) && Object.hasOwn(item, "element_input_video_urls"),
	);
