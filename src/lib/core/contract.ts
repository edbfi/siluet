import type { Charge } from "./driver";
import type { JobState } from "./job";
import type { Json, JsonObject } from "./json";
import type { MediaItem } from "./media";
import type { ModelKey, OutputKind } from "./model";
import type { Estimate } from "./price";

// What pages and the server tell each other.

/** Page loads that show jobs depend on it. */
export const jobsKey = "siluet:jobs";
/** Page loads that show models and prices depend on it. */
export const modelsKey = "siluet:models";

/**
 * Set to `true` on a request that nobody asked for, such as the refresh of an open tab. It does not count
 * as use of the studio. The page's `fetch` decides it for every read, unless the caller already has.
 */
export const automaticHeader = "x-siluet-automatic";

/** After how many unused minutes the studio can lock. */
export const lockAfterChoices = [15, 60, 480] as const;
export type LockAfter = (typeof lockAfterChoices)[number];
export const isLockAfter = (value: unknown): value is LockAfter =>
	(lockAfterChoices as readonly unknown[]).includes(value);

/** A provider as a studio page knows it. */
export type Provider = {
	id: string;
	name: string;
	/** Fields that Siluet sets itself. */
	reservedFields: string[];
	/** A key is saved, so jobs can be sent. */
	connected: boolean;
};

/** `POST /attachments/<id>` takes the file as its body, with its name in this header, URI-encoded. */
export const fileNameHeader = "x-file-name";
/** A tab may let go of an attachment another tab still has in a draft. */
export const workspaceHeader = "x-siluet-workspace";
/** Set to `true` once the user agreed to send an image whose metadata could not be removed. */
export const unchangedHeader = "x-send-unchanged";
/** Larger files are refused. */
export const maxAttachmentBytes = 100 * 1024 * 1024;
export type AttachmentReply = {
	/** `cleaned`: metadata was removed. `as-is`: the file goes to the provider unchanged. */
	treatment: "cleaned" | "as-is";
};

/** `POST /send`: one press of Send. Repeating a `sendId` returns the first answer again. */
export type SendRequest = {
	sendId: string;
	model: ModelKey;
	/** Local files stand in it by their attachment ID. */
	input: JsonObject;
	/** Every attachment ID that `input` uses. */
	attachments: string[];
	/** Clip lengths the browser measured for the estimate, by attachment ID. */
	clipSeconds?: Record<string, number>;
	/** Saved inputs that must still be here. The tab cannot upload them again. */
	held?: string[];
	jobs: number;
	/** The estimate for one job, as the user saw it. */
	estimate: Estimate;
	/** When the catalog that the estimate comes from was built. */
	catalogBuiltAt: string;
	/** The job that waits for this one, such as for its mask. */
	continues?: string;
};
/** Generate again always sends one job. The server reads its request from the original job. */
export type RepeatRequest = {
	sendId: string;
	repeat: string;
	estimate: Extract<Estimate, { known: true }>;
};
export type RepeatOffer = { output: OutputKind } & (
	| { estimate: RepeatRequest["estimate"] }
	| { reason: string }
);
export type SendReply = {
	jobs: string[];
	/** Files that these jobs wait for. The page uploads again what the studio has deleted meanwhile. */
	awaited?: string[];
};

/** Jobs that one press of Send can make. */
export const jobLimit = 20;

/** Any refusal of a request on these routes, as `{ message }` with a 4xx status. */
export type Refusal = {
	message: string;
	/** An attachment could not be cleaned. It is accepted when repeated with `unchangedHeader`. */
	uncleaned?: true;
	/** The files that cannot be read, so that a download has to go without them. */
	unavailable?: string[];
	/** Written by the browser itself, with status 503: the request never reached its route. */
	unsent?: true;
};

/** What the user can do about a job now. `POST /jobs/<id>/<action>` */
export type JobAction =
	/** Nothing has been sent yet. */
	| "cancel"
	/** Send an upload that failed again, or go on after a key change. */
	| "resume"
	/** Ask the provider about the task now. */
	| "check"
	/** Save the missing files now. */
	| "save"
	/** Forget the job. Its saved files stay in Gallery. */
	| "remove";

/** Bytes of a file handed over so far. */
export type Transfer = { sent: number; total: number };

export type ActivityItem = {
	job: string;
	/** The model's name. */
	title: string;
	/** The provider's name. */
	provider: string;
	state: JobState;
	/** Percent, as the provider reports it. */
	progress?: number;
	upload?: Transfer;
	/** Nothing more happens until the owner acts. */
	paused?: true;
	/**
	 * Changes with whatever else pages show of the job, such as its message and files, and says nothing
	 * about them. It is also new after a restart.
	 */
	details: string;
};

/** What `GET /activity` answers. It never holds a prompt, file name, link or provider text. */
export type Activity = {
	/** Jobs that are under way or need the owner, most urgent first. */
	items: ActivityItem[];
	/** How many more there are. */
	more: number;
	/** Ended jobs whose charge is still awaited. */
	charging: string[];
	/** The version of the models and prices, as a studio page shows it. */
	catalog: string;
	/** Another value once a file was saved or removed, or lost its job. */
	files: string;
	/** Changes when cleanup removes saved inputs, without discarding prompt searches. */
	inputs?: string;
	/** The newest saved result, without its file ID or name. */
	latest?: { seq: number; job: string | null };
	/** Another value once saved prompts were deleted, and after a restart. */
	deletion: string;
};

export type JobSummary = ActivityItem & {
	/** The first line of its prompt, if prompts were saved. */
	promptLine?: string;
	model: ModelKey;
	output: OutputKind;
	createdAt: number;
	/** Jobs of one press of Send share it. `position` starts at 1. */
	batch: { id: string; position: number; jobs: number };
	/** The provider's ID for the work, once it has accepted the job. */
	task?: string;
	/** Saved files. */
	files: MediaItem[];
	/** Until when the provider keeps files that are not saved yet. */
	saveBy?: number;
	estimate: Estimate;
	/** It went on with another job's task, so its charge covers the earlier steps too. */
	continues?: true;
	charge?: Charge;
	/** Why the job is in this state: the provider's own words, or what Siluet waits for. */
	message?: string;
	actions: JobAction[];
};

/** A job on Home that is under way or needs the owner. */
export type OpenJob = ActivityItem &
	Pick<JobSummary, "promptLine" | "message" | "createdAt" | "batch">;

export type JobDetail = JobSummary & {
	/** Absent when prompts were not saved. */
	input?: JsonObject;
	/** Options that are safe to keep in any case, with the label each had. */
	options: { label: string; value: Json }[];
	/** Result links at the provider that still work. Anyone with a link can open the file. */
	links: { url: string; expiresAt?: number }[];
	/** The request that continues the task. */
	next?: { operation: string; input: JsonObject };
	/** Other jobs that did, or continue, the same task. */
	related: string[];
};

/** Lists come newest first. `next` is the cursor of the following page. */
export type Page<Item> = {
	items: Item[];
	next?: string;
	previous?: string;
	scanned?: number;
	moreToScan?: boolean;
	deletion?: string;
};
export type GalleryItem = MediaItem & {
	kind: OutputKind | "other";
	job?: string;
	/** The first line of its job's prompt, if prompts were saved. */
	promptLine?: string;
	title: string;
	savedAt: number;
	size: number;
};

/** A picture or video on Home. */
export type RecentFile = Omit<GalleryItem, "kind" | "size">;

export type GalleryPage = Page<GalleryItem> & {
	/** As in `Activity`, from before the items were read. */
	deletion: string;
};

/** A request that waits in a studio until the user sends it. */
export type Filling = {
	/** The model it uses, or the job it continues. */
	name: string;
	output: OutputKind;
	model: ModelKey;
	input: JsonObject;
	optionsOnly?: boolean;
	/** Prepared copies that can be used in place, each by its ID in the request. */
	retained?: {
		id: string;
		type: string;
		size: number;
		treatment: AttachmentReply["treatment"];
		seconds?: number;
	}[];
	/** Where to replace an input if neither the studio nor the tab still has it. */
	fileLabels?: Record<string, string>;
	/** The job whose task it continues. */
	continues?: string;
};
