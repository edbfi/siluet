import { createContext } from "svelte";
import type { Attachment, Upload } from "#lib/composer/attachments.ts";
import { type Draft, emptyDraft, type Sending } from "#lib/composer/composer.svelte.ts";
import { PromptReview } from "#lib/composer/prompt-review.svelte.ts";
import { newAttachmentId } from "#lib/core/attachment.ts";
import {
	type AttachmentReply,
	type Filling,
	fileNameHeader,
	maxAttachmentBytes,
	type RepeatOffer,
	type RepeatRequest,
	type SendReply,
	type SendRequest,
	unchangedHeader,
	workspaceHeader,
} from "#lib/core/contract.ts";
import { kindOfFile } from "#lib/core/form/media.ts";
import { attachmentIds, replaceFiles, type Values } from "#lib/core/form/request.ts";
import { type MediaItem, mediaUrl, shownAs } from "#lib/core/media.ts";
import type { OutputKind } from "#lib/core/model.ts";
import { readFile } from "#lib/media/read-file.ts";
import { readRefusal } from "./refusal.ts";

type UploadInit = {
	method: string;
	headers: Record<string, string>;
	body: File;
	signal: AbortSignal;
	onProgress: (loaded: number, total: number) => void;
};
type Dependencies = {
	fetch: (url: string, init: RequestInit) => Promise<Response>;
	upload: (url: string, init: UploadInit) => Promise<Response>;
	wait: (ms: number) => Promise<unknown>;
	/** Reads how long a clip is. */
	measure: (file: File, kind: "video") => Promise<number | undefined>;
	/** Jobs were accepted. */
	onaccepted: () => void;
};

/** One press of Send that has no answer yet, or was refused. */
type Send = {
	output: OutputKind;
	request: SendRequest | RepeatRequest;
	state: "sending" | "retrying" | "failed";
	message?: string;
	/** No answer came to one of its tries, so its jobs may exist all the same. */
	isUnknown?: boolean;
};
/** What stood in a studio before an earlier job filled it. */
type Filled = {
	name: string;
	continues: boolean;
	previous: Draft;
	previousReview: PromptReview;
	/** What it was filled with. The draft holds the same values until the user edits them. */
	values: Values;
	leftOut: Draft["leftOut"];
	missingFiles: number;
	missingLabels: string[];
	optionsOnly: boolean;
};

const noAnswer = "Siluet did not answer.";
const tooLarge = "It is larger than 100 MB.";
/** Repeating a Send ID never makes a second job, so this is safe however the first try ended. */
const sendRetriesMs = [500, 1000, 2000, 4000, 8000, 15_000];
/**
 * Reads again when the first try is cut off, as by a new session under the same login. Firefox also
 * does it to every open request of a page when a download starts.
 */
const twice = <T>(read: () => Promise<T>, signal: AbortSignal) =>
	read().catch(() => {
		signal.throwIfAborted();
		return read();
	});
const attachmentUrl = (id: string) => `/attachments/${encodeURIComponent(id)}`;
export const reuseUrl = (job: string) => `/jobs/${encodeURIComponent(job)}/reuse`;

/**
 * What a tab holds while the user moves between pages: both drafts, uploads to the studio, and sends
 * that are not answered yet. It lives in memory only, and is emptied when the login ends.
 */
export class Workspace {
	#draftHeaders = { [workspaceHeader]: crypto.randomUUID() };
	#requestedDraft = false;
	readonly #use: Dependencies;
	#drafts = $state.raw<Partial<Record<OutputKind, Draft>>>({});
	#filled = $state.raw<Partial<Record<OutputKind, Filled>>>({});
	#reviews = $state.raw({ image: this.#newReview(), video: this.#newReview() });
	#sends = $state.raw<Send[]>([]);
	uploads = $state.raw<Record<string, Upload>>({});
	/** Rises when jobs were accepted. */
	accepted = $state(0);

	/** Files by ID, kept after sending so that Edit draft can attach them once more. */
	readonly #files = new Map<string, Attachment>();
	readonly #transfers = new Map<string, AbortController>();
	readonly #sent = new Set<string>();
	/** Files that no draft uses any more. */
	readonly #detached = new Set<string>();
	/** Rises when everything held so far belongs to an earlier login. */
	#login = 0;

	constructor(use: Dependencies) {
		this.#use = use;
	}

	/** Closing the tab now would lose something: a draft, a file on its way, or a send. */
	get holdsWork() {
		const drafts = [
			...Object.values(this.#drafts),
			...Object.values(this.#filled).flatMap((filled) => filled?.previous ?? []),
		];
		return (
			Object.values(this.#reviews).some((review) => review.holdsWork) ||
			Object.values(this.#filled).some((filled) => filled?.previousReview.holdsWork) ||
			this.#transfers.size > 0 ||
			this.#sends.length > 0 ||
			// Everything else in a draft follows from the user's choice of a model.
			drafts.some(({ model, attachments }) => model || attachments.length)
		);
	}

	releaseDrafts() {
		if (!this.#requestedDraft && !Object.keys(this.uploads).length) return;
		void this.#use
			.fetch("/attachments", { method: "DELETE", headers: this.#draftHeaders, keepalive: true })
			.catch(() => {});
	}

	reset() {
		this.releaseDrafts();
		this.#requestedDraft = false;
		this.#draftHeaders = { [workspaceHeader]: crypto.randomUUID() };
		for (const review of Object.values(this.#reviews)) review.clear();
		for (const filled of Object.values(this.#filled)) filled?.previousReview.clear();
		this.#login++;
		for (const transfer of this.#transfers.values()) transfer.abort();
		for (const held of [this.#files, this.#transfers, this.#sent, this.#detached]) held.clear();
		this.#drafts = {};
		this.#filled = {};
		this.#sends = [];
		this.uploads = {};
	}

	draft(output: OutputKind) {
		return this.#drafts[output] ?? emptyDraft;
	}
	setDraft(output: OutputKind, draft: Draft) {
		this.#drafts = { ...this.#drafts, [output]: draft };
	}

	/** The review of this draft's prompt. */
	review(output: OutputKind) {
		return this.#reviews[output];
	}
	#newReview() {
		return new PromptReview((url, init) => this.#use.fetch(url, init));
	}

	/** Why the draft holds what it does, when an earlier job filled it. */
	filled(output: OutputKind) {
		return this.#filled[output];
	}

	/** A late answer must not replace a newer draft, or cross a change of login. */
	async edit(
		job: string,
		signal: AbortSignal,
	): Promise<{ output: OutputKind } | { message: string } | undefined> {
		const login = this.#login;
		const before = { image: this.draft("image"), video: this.draft("video") };
		// The studio can hold inputs even when navigation cuts off the reply.
		this.#requestedDraft = true;
		const response = await this.#use.fetch(reuseUrl(job), {
			method: "POST",
			headers: this.#draftHeaders,
			signal,
		});
		if (!response.ok) return readRefusal(response);
		const filling: Filling = await response.json();
		if (login !== this.#login) return;
		const { output } = filling;
		const now = this.draft(output);
		// Finishing an upload is not an edit. Typing in the meantime is.
		const changes = ["model", "values", "leftOut", "json", "jobs", "arrived"] as const;
		if (signal.aborted || changes.some((key) => now[key] !== before[output][key])) {
			this.#drop(filling.retained ?? []);
			if (signal.aborted) return;
			return { message: "Your draft changed. Open this job’s draft again to replace it." };
		}
		this.fill(filling);
		return { output };
	}

	/** Puts an earlier job's request into its studio. It sends nothing. */
	fill({
		name,
		output,
		model,
		input,
		continues,
		optionsOnly = false,
		retained = [],
		fileLabels = {},
	}: Filling) {
		const current = this.draft(output);
		const filled = this.#filled[output];
		// Reviewing a copy leaves the draft unchanged until the owner applies an edit.
		const review = this.review(output);
		const isCopy =
			filled?.values === current.values &&
			!current.json?.error &&
			!current.arrived?.length &&
			filled.leftOut === current.leftOut;
		const previous = filled && isCopy ? filled.previous : current;
		const previousReview = filled && isCopy ? filled.previousReview : review;
		const replaced = isCopy ? current : filled?.previous;
		const replacedReview = isCopy ? review : filled?.previousReview;
		replacedReview?.clear();
		this.#reviews = { ...this.#reviews, [output]: this.#newReview() };
		const attachments = new Map<string, Attachment>();
		const used = new Set(attachmentIds(input));
		const waiting: string[] = [];
		for (const [at, { id, type, treatment, seconds }] of retained.entries()) {
			const kind = kindOfFile({ type, name: "" });
			if (!kind || (!optionsOnly && !used.has(id))) continue;
			const known = this.#files.get(id);
			const name = known?.name ?? fileLabels[id] ?? `Saved ${kind} ${at + 1}`;
			// A tab can still preview its original. The send uses only the prepared copy.
			attachments.set(id, {
				id,
				name,
				kind,
				retained: true,
				file: known?.file,
				seconds: seconds ?? known?.seconds,
			});
			this.uploads = { ...this.uploads, [id]: { state: "done", treatment } };
			if (!used.has(id)) waiting.push(id);
		}
		for (const id of used) {
			if (attachments.has(id)) continue;
			const known = this.#files.get(id);
			// The studio lets go of a sent file, so it is uploaded once more under an ID of its own.
			if (known?.file || known?.saved) attachments.set(id, { ...known, id: newAttachmentId() });
		}
		const values = replaceFiles(input, (id) => attachments.get(id)?.id) as Values;
		const missing = [...used].filter((id) => !attachments.has(id));
		const leftOut = waiting.length ? { values: {}, files: waiting } : undefined;
		this.setDraft(output, {
			model,
			values,
			attachments: [...attachments.values()],
			leftOut,
			continues,
		});
		this.#filled = {
			...this.#filled,
			[output]: {
				name,
				continues: !!continues,
				previous,
				previousReview,
				values,
				leftOut,
				optionsOnly,
				missingFiles: missing.length,
				missingLabels: missing.flatMap((id) => fileLabels[id] ?? []),
			},
		};
		for (const attachment of attachments.values())
			if (!attachment.retained) this.attach(attachment);
		if (replaced) this.#drop(replaced.attachments);
	}

	/** Goes back to what the user had before. */
	restore(output: OutputKind) {
		const filled = this.#filled[output];
		if (!filled) return;
		const { attachments } = this.draft(output);
		this.review(output).clear();
		this.#reviews = { ...this.#reviews, [output]: filled.previousReview };
		// Removing a shared file from the copy did not remove it from this draft.
		for (const { id } of filled.previous.attachments) this.#detached.delete(id);
		this.setDraft(output, filled.previous);
		this.#filled = { ...this.#filled, [output]: undefined };
		this.#drop(attachments);
	}

	/** Keeps the filled draft and lets the one before it go. */
	dismissFilled(output: OutputKind) {
		const filled = this.#filled[output];
		if (!filled) return;
		filled.previousReview.clear();
		this.#filled = { ...this.#filled, [output]: undefined };
		this.#drop(filled.previous.attachments);
	}

	/** A retained input can be in both drafts. Keep it when the other one takes over. */
	#drop(files: { id: string }[]) {
		const active = new Set(
			Object.values(this.#drafts).flatMap(({ attachments }) => attachments.map(({ id }) => id)),
		);
		for (const { id } of files) if (!active.has(id)) this.detach(id);
	}

	/**
	 * Adds a saved file to the draft of a studio, which finds a place for it. It sends nothing.
	 * Returns why the file cannot be used. Once `left` aborts, the draft stays as it is.
	 */
	async take(output: OutputKind, { id: file, name, type }: MediaItem, left: AbortSignal) {
		const login = this.#login;
		const isOver = () => left.aborted || login !== this.#login;
		const kind = shownAs(type);
		if (!kind) return "Only images and videos can be used.";
		let size: number;
		try {
			const init = { method: "HEAD", cache: "no-store", signal: left } as const;
			const response = await twice(() => this.#use.fetch(mediaUrl(file), init), left);
			if (isOver()) return;
			if (response.status === 404) return "This file is no longer in Gallery.";
			if (!response.ok) return (await readRefusal(response)).message;
			size = Number(response.headers.get("content-length"));
		} catch {
			return isOver() ? undefined : `${noAnswer} Try again.`;
		}
		if (size > maxAttachmentBytes) return `${name} cannot be used. ${tooLarge}`;
		const draft = this.draft(output);
		const { attachments, arrived = [] } = draft;
		// A file that is there already is only shown again.
		const known = attachments.find(({ saved }) => saved?.id === file);
		const added = known ?? { id: newAttachmentId(), name, kind, saved: { id: file, type, size } };
		this.setDraft(output, {
			...draft,
			attachments: known ? attachments : [...attachments, added],
			arrived: [...arrived, added.id],
		});
		if (!known) this.attach(added);
	}

	attach(attachment: Attachment) {
		this.#files.set(attachment.id, attachment);
		void this.upload(attachment.id);
	}

	detach(id: string) {
		this.#detached.add(id);
		this.#letGo(id);
	}

	/** Reads a saved file for the attachment that is a copy of it. A text says why it cannot. */
	async #read(id: string, signal: AbortSignal, onprogress: (loaded: number) => void) {
		const { name, saved } = this.#files.get(id) ?? {};
		if (!name || !saved) return noAnswer;
		const { type, size } = saved;
		const read = async () => {
			const response = await this.#use.fetch(mediaUrl(saved.id), { cache: "no-store", signal });
			if (response.status === 404) return "It is no longer in Gallery.";
			if (!response.ok) return (await readRefusal(response)).message;
			const file = await readFile(response, { name, type }, maxAttachmentBytes, onprogress);
			// A large file comes without its length, so the browser does not notice a missing end.
			if (file && size && file.size !== size) throw new Error("The file is not complete.");
			return file ?? tooLarge;
		};
		const file = await twice(read, signal);
		signal.throwIfAborted();
		if (typeof file === "string") return file;
		this.#complete(id, { file });
		return file;
	}

	/** Adds what is known of a file by now, wherever it is held. */
	#complete(id: string, change: Partial<Attachment>) {
		const known = this.#files.get(id);
		if (!known) return;
		this.#files.set(id, { ...known, ...change });
		const completed = (draft: Draft): Draft => ({
			...draft,
			attachments: draft.attachments.map((held) =>
				held.id === id ? { ...held, ...change } : held,
			),
		});
		const holds = (draft?: Draft) => draft?.attachments.some((held) => held.id === id);
		for (const output of ["image", "video"] as const) {
			const draft = this.#drafts[output];
			if (draft && holds(draft)) this.setDraft(output, completed(draft));
			const filled = this.#filled[output];
			if (filled && holds(filled.previous))
				this.#filled = {
					...this.#filled,
					[output]: { ...filled, previous: completed(filled.previous) },
				};
		}
	}

	/** Uploads a file to the studio, or does it again. A saved file is read first. */
	async upload(id: string, unchanged = false): Promise<void> {
		const { file: held, saved, kind, seconds } = this.#files.get(id) ?? {};
		const size = held?.size ?? saved?.size;
		if (size === undefined || this.#transfers.has(id)) return;
		if (size > maxAttachmentBytes) {
			this.uploads = { ...this.uploads, [id]: { state: "failed", message: tooLarge } };
			return;
		}
		const transfer = new AbortController();
		this.#transfers.set(id, transfer);
		const show = (upload: Upload) => {
			if (!transfer.signal.aborted) this.uploads = { ...this.uploads, [id]: upload };
		};
		// Reading a saved file is the first half of its way.
		const before = held ? 0 : size;
		show({ state: "sending", loaded: 0, total: before + size });
		try {
			const file =
				held ??
				(await this.#read(id, transfer.signal, (loaded) =>
					show({ state: "sending", loaded, total: before + size }),
				));
			if (typeof file === "string") return show({ state: "failed", message: file });
			if (saved && kind === "video" && seconds === undefined)
				void this.#use
					.measure(file, kind)
					.then((length) => this.#complete(id, { seconds: length ?? 0 }));
			const response = await this.#use.upload(attachmentUrl(id), {
				method: "POST",
				headers: {
					accept: "application/json",
					...this.#draftHeaders,
					[fileNameHeader]: encodeURIComponent(file.name),
					...(unchanged && { [unchangedHeader]: "true" }),
				},
				body: file,
				signal: transfer.signal,
				onProgress: (loaded, total) =>
					show({ state: "sending", loaded: before + loaded, total: before + total }),
			});
			if (response.ok) {
				const { treatment }: AttachmentReply = await response.json();
				show({ state: "done", treatment });
			} else {
				const { message, uncleaned } = await readRefusal(response);
				show({ state: "failed", message, uncleaned });
			}
		} catch (error) {
			if (this.#transfers.get(id) !== transfer) return;
			// The session changed under the same login. The studio takes a file only once under its ID.
			if (error instanceof DOMException && error.name === "AbortError") {
				this.#transfers.delete(id);
				return this.upload(id, unchanged);
			}
			show({ state: "failed", message: noAnswer });
		} finally {
			// Another transfer may have taken its place.
			if (this.#transfers.get(id) === transfer) {
				this.#transfers.delete(id);
				this.#letGo(id);
			}
		}
	}

	/** The studio deletes the files of a draft that stays open for days, while this tab still has them. */
	#uploadAgain(id: string) {
		const upload = this.uploads[id];
		if (upload?.state === "done") void this.upload(id, upload.treatment === "as-is");
	}

	/** Lets the studio delete a file, once nothing here can still ask for it. */
	#letGo(id: string) {
		if (!this.#detached.has(id)) return;
		if (
			this.#sends.some(
				({ request }) => "attachments" in request && request.attachments.includes(id),
			)
		)
			return;
		// A retained file can be in the filled draft and the draft it temporarily replaced.
		const uses = (draft: Draft) => draft.attachments.some((file) => file.id === id);
		if (Object.values(this.#filled).some((filled) => filled && uses(filled.previous))) return;
		if (
			Object.values(this.#drafts).some((draft) =>
				draft.attachments.some((file) => file.id === id && file.retained),
			)
		)
			return;
		// A job that was sent waits for this file.
		if (this.#sent.has(id) && this.uploads[id] && this.uploads[id]?.state !== "done") return;
		this.#transfers.get(id)?.abort();
		this.#transfers.delete(id);
		this.#detached.delete(id);
		if (!this.#sent.has(id)) this.#files.delete(id);
		const { [id]: _, ...uploads } = this.uploads;
		this.uploads = uploads;
		void this.#use
			.fetch(attachmentUrl(id), { method: "DELETE", headers: this.#draftHeaders })
			.catch(() => {});
	}

	/** Sent files that did not upload and that no draft shows any more. */
	readonly stranded = $derived.by(() => {
		const shown = new Set(
			Object.values(this.#drafts).flatMap((draft) => draft.attachments.map(({ id }) => id)),
		);
		return Object.entries(this.uploads).flatMap(([id, { state }]) =>
			state === "failed" && this.#sent.has(id) && !shown.has(id)
				? [{ id, name: this.#files.get(id)?.name ?? "A file" }]
				: [],
		);
	});

	/** Takes one press of Send, from a page with the catalog of this date. The caller goes on at once. */
	send(output: OutputKind, sending: Sending, catalogBuiltAt: string) {
		const attachments = sending.attachments.map(({ id }) => id);
		const measured = sending.attachments.flatMap(({ id, seconds = 0 }) =>
			seconds > 0 && Number.isFinite(seconds) ? [[id, seconds] as const] : [],
		);
		const held = sending.attachments.filter((file) => file.retained).map(({ id }) => id);
		for (const id of attachments) if (!held.includes(id)) this.#sent.add(id);
		const request: SendRequest = {
			...sending,
			attachments,
			catalogBuiltAt,
			...(measured.length && { clipSeconds: Object.fromEntries(measured) }),
			...(held.length && { held }),
		};
		this.#sends = [...this.#sends, { output, request, state: "sending" }];
		void this.#deliver(request);
	}

	repeating(job: string) {
		return this.#sends.find(({ request }) => "repeat" in request && request.repeat === job);
	}

	/** When the original action leaves the page, its unanswered repeat stays within reach. */
	visibleRepeat = $state<string>();
	get missedRepeats() {
		return this.#sends.flatMap(({ request, state }) =>
			state === "failed" && "repeat" in request && request.repeat !== this.visibleRepeat
				? [request.repeat]
				: [],
		);
	}

	/** Reconnects use this press's ID, even after leaving the page that started it. */
	async repeat(job: string, offer: RepeatOffer) {
		if (!("estimate" in offer) || this.repeating(job)) return;
		const request = { sendId: crypto.randomUUID(), repeat: job, estimate: offer.estimate };
		this.#sends = [...this.#sends, { output: offer.output, request, state: "sending" }];
		return this.#deliver(request);
	}

	reconnecting(output: OutputKind) {
		return this.#sends.some(
			(send) => send.output === output && send.state === "retrying" && !("repeat" in send.request),
		);
	}

	failedSends(output: OutputKind, repeat?: string) {
		const failed = this.#sends.filter(
			({ request, state, output: studio }) =>
				studio === output &&
				state === "failed" &&
				("repeat" in request ? request.repeat === repeat : repeat === undefined),
		);
		const last = failed.at(-1);
		if (!last) return;
		return {
			count: failed.length,
			unknown: failed.filter((send) => send.isUnknown).length,
			message: last.message ?? "",
			retry: () => {
				for (const { request } of failed) {
					this.#change(request.sendId, {
						state: "sending",
						message: undefined,
					});
					void this.#deliver(request);
				}
			},
			dismiss: () => {
				for (const { request } of failed) this.#finish(request);
			},
		};
	}

	#change(sendId: string, change: Partial<Send>) {
		this.#sends = this.#sends.map((send) =>
			send.request.sendId === sendId ? { ...send, ...change } : send,
		);
	}

	#finish(sent: Send["request"]) {
		this.#sends = this.#sends.filter(({ request }) => request.sendId !== sent.sendId);
		if ("attachments" in sent) for (const id of sent.attachments) this.#letGo(id);
	}

	async #deliver(request: Send["request"]) {
		const login = this.#login;
		for (const pause of [0, ...sendRetriesMs]) {
			if (pause) {
				this.#change(request.sendId, { state: "retrying", isUnknown: true });
				await this.#use.wait(pause);
			}
			if (login !== this.#login) return;
			const answer = await this.#post(request);
			if (login !== this.#login) return;
			if (answer && "job" in answer) {
				this.#finish(request);
				this.accepted++;
				this.#use.onaccepted();
				return answer;
			}
			if (answer) {
				const { message, unsent } = answer;
				// Only the studio's own answer settles what became of earlier tries.
				const settled = unsent ? {} : { isUnknown: false };
				return this.#change(request.sendId, { state: "failed", message, ...settled });
			}
		}
		this.#change(request.sendId, {
			state: "failed",
			isUnknown: true,
			message: `${noAnswer} Trying again never sends a job twice.`,
		});
	}

	/** Nothing is returned when the outcome is unknown. */
	async #post(request: Send["request"]) {
		const before = this.uploads;
		try {
			const response = await this.#use.fetch("/send", {
				method: "POST",
				headers: { "content-type": "application/json", accept: "application/json" },
				body: JSON.stringify(request),
			});
			if (!response.ok) {
				const refusal = await readRefusal(response);
				return response.status < 500 || refusal.unsent ? refusal : undefined;
			}
			const { jobs, awaited = [] }: SendReply = await response.json();
			// An upload that has changed since then may have arrived after the studio wrote this.
			for (const id of awaited) if (this.uploads[id] === before[id]) this.#uploadAgain(id);
			return jobs[0] ? { job: jobs[0] } : undefined;
		} catch {
			return;
		}
	}
}

export const [getWorkspace, setWorkspace] = createContext<Workspace>();
