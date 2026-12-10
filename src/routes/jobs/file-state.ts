import type { PageProps } from "./$types";

type Job = PageProps["data"]["jobs"][number];
export type FileSlot = NonNullable<Job["file"]>["slots"][number];

// A local-file edit's upload and edit boundary, when it says more than the job state.
const editStates = {
	claimed: "Preparing upload",
	uploading: "Uploading file",
	uploaded: "File uploaded · preparing edit",
	editing: "Submitting edit",
	unsent: "No upload or edit sent",
	stored: "File uploaded · edit not sent",
	"upload-unknown": "Upload outcome unknown · edit not sent",
	"edit-unknown": "May have been submitted",
	"upload-rejected": "Upload rejected · edit not sent",
	"edit-recorded": null,
} as const;

// A local-frame video's (G8c): the same boundaries, with the video in place of the edit.
const videoStates: Record<keyof typeof editStates, string | null> = {
	...editStates,
	uploaded: "File uploaded · preparing video",
	editing: "Submitting video",
	unsent: "No upload or video sent",
	stored: "File uploaded · video not sent",
	"upload-unknown": "Upload outcome unknown · video not sent",
	"upload-rejected": "Upload rejected · video not sent",
};

/** A frame takes "the" in a sentence ("Uploading the starting frame"); other slots keep theirs. */
const named = (label: string) => (/^(starting|ending) frame/.test(label) ? `the ${label}` : label);

/**
 * The phase label, counted from the file slots when a job uploads more than one file. A video's
 * local frames (G8c) say "video" where an edit says "edit".
 */
export function fileStateLabel(
	phase: NonNullable<Job["filePhase"]>,
	slots: readonly FileSlot[],
	video = false,
): string | null {
	const fileStates = video ? videoStates : editStates;
	const what = video ? "video" : "edit";
	const total = slots.length;
	if (total < 2) return fileStates[phase];
	// An unusable link was still uploaded.
	const uploaded = slots.filter(
		({ outcome }) => outcome === "stored" || outcome === "unusable",
	).length;
	const waiting = slots.some(({ outcome }) => outcome === "unsent");
	// A file waiting to retry is still the current one.
	const current = slots.findIndex(
		({ outcome }) => outcome === "uploading" || outcome === "retrying",
	);
	switch (phase) {
		case "uploading":
			return current < 0
				? fileStates.uploading
				: `Uploading ${named(slots[current].label)} · file ${current + 1} of ${total}`;
		case "uploaded":
			return waiting
				? `${uploaded} of ${total} files uploaded`
				: `${total} files uploaded · preparing ${what}`;
		case "stored":
			return `${uploaded} of ${total} files uploaded · ${what} not sent`;
		default:
			return fileStates[phase];
	}
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/**
 * A file job's count line: its source and reference images by role, a video's frames by role
 * (G8c), or its references without roles, then its files.
 */
export function fileCountLabel(file: {
	readonly references: number;
	readonly slots: readonly unknown[];
	readonly sources?:
		| { readonly references: number; readonly guides: number }
		| { readonly frames: readonly ("start" | "end")[] };
}) {
	const files = plural(file.slots.length, "file");
	if (!file.sources) return `${plural(file.references, "reference")} · ${files}`;
	if ("frames" in file.sources)
		return [
			...file.sources.frames.map((role) => (role === "start" ? "Starting frame" : "Ending frame")),
			files,
		].join(" · ");
	const { references, guides } = file.sources;
	return [
		plural(references, "source image"),
		...(guides ? [plural(guides, "reference image")] : []),
		files,
	].join(" · ");
}
