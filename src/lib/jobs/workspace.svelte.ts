import { createContext } from "svelte";
import type { Attachment, Upload } from "#lib/composer/attachments.ts";
import { newAttachmentId } from "#lib/composer/attachments.ts";
import { type Draft, emptyDraft, type Sending } from "#lib/composer/composer.svelte.ts";
import { attachmentIds, replaceFiles, type Values } from "#lib/composer/values.ts";
import type { EnhanceResult } from "#lib/core/enhancer.ts";
import type { OutputKind } from "#lib/core/model.ts";
import type { Filling } from "./reuse.ts";
import {
	type AttachmentReply,
	fileNameHeader,
	maxAttachmentBytes,
	type Refusal,
	type SendReply,
	type SendRequest,
	unchangedHeader,
} from "./types.ts";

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
	/** Jobs were accepted. */
	onaccepted: () => void;
};

/** One press of Send that has no answer yet, or was refused. */
type Send = {
	output: OutputKind;
	request: SendRequest;
	state: "sending" | "retrying" | "failed";
	message?: string;
	/** No answer came, so its jobs may exist all the same. */
	isUnknown?: boolean;
};
/** What stood in a studio before an earlier job filled it. */
type Filled = {
	name: string;
	continues: boolean;
	previous: Draft;
	previousReview: ReturnType<typeof emptyReview>;
	/** What it was filled with. The draft holds the same values until the user edits them. */
	values: Values;
	missingFiles: number;
	optionsOnly: boolean;
};

function emptyReview() {
	return {
		source: "",
		candidate: undefined as string | undefined,
		revision: 0,
		notes: false,
		instructions: "",
		error: "",
		pending: undefined as AbortController | undefined,
		critique: undefined as Extract<EnhanceResult, { critique: string }> | undefined,
		selected: [] as string[],
	};
}

function hasReview(review: ReturnType<typeof emptyReview>) {
	return !!review.pending || review.candidate !== undefined || !!review.instructions;
}

const noAnswer = "Siluet did not answer.";
/** Repeating a Send ID never makes a second job, so this is safe however the first try ended. */
const sendRetriesMs = [500, 1000, 2000, 4000, 8000, 15_000];
const attachmentUrl = (id: string) => `/attachments/${encodeURIComponent(id)}`;

/**
 * What a tab holds while the user moves between pages: both drafts, uploads to the studio, and sends
 * that are not answered yet. It lives in memory only, and is emptied when the login ends.
 */
export class Workspace {
	readonly #use: Dependencies;
	#drafts = $state.raw<Partial<Record<OutputKind, Draft>>>({});
	#filled = $state.raw<Partial<Record<OutputKind, Filled>>>({});
	readonly reviews = $state({ image: emptyReview(), video: emptyReview() });
	#sends = $state.raw<Send[]>([]);
	uploads = $state.raw<Record<string, Upload>>({});
	/** Rises when jobs were accepted. */
	accepted = $state(0);

	/** Files by ID, kept after sending so that Run again can attach them once more. */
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
			Object.values(this.reviews).some(hasReview) ||
			Object.values(this.#filled).some((filled) => filled && hasReview(filled.previousReview)) ||
			this.#transfers.size > 0 ||
			this.#sends.length > 0 ||
			drafts.some(
				({ written, json, attachments }) => written || json?.error || attachments.length > 0,
			)
		);
	}

	clearReview(output: OutputKind) {
		const review = this.reviews[output];
		review.pending?.abort();
		Object.assign(review, emptyReview());
	}

	reset() {
		this.clearReview("image");
		this.clearReview("video");
		for (const filled of Object.values(this.#filled)) filled?.previousReview.pending?.abort();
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

	/** Why the draft holds what it does, when an earlier job filled it. */
	filled(output: OutputKind) {
		return this.#filled[output];
	}

	/** Puts an earlier job's request into its studio. It sends nothing. */
	fill({ name, output, model, input, continues, optionsOnly = false }: Filling) {
		const current = this.draft(output);
		const filled = this.#filled[output];
		// Reviewing a copy leaves the draft unchanged until the owner applies an edit.
		const review = this.reviews[output];
		const isCopy = filled?.values === current.values && !current.json?.error;
		const previous = filled && isCopy ? filled.previous : current;
		const previousReview = filled && isCopy ? filled.previousReview : review;
		const replaced = isCopy ? current : filled?.previous;
		const replacedReview = isCopy ? review : filled?.previousReview;
		replacedReview?.pending?.abort();
		this.reviews[output] = emptyReview();
		const attachments = new Map<string, Attachment>();
		const used = new Set(attachmentIds(input));
		for (const id of used) {
			const known = this.#files.get(id);
			// The studio lets go of a sent file, so it is uploaded once more under an ID of its own.
			if (known?.file) attachments.set(id, { ...known, id: newAttachmentId() });
		}
		const values = replaceFiles(input, (id) => attachments.get(id)?.id) as Values;
		this.setDraft(output, {
			model,
			values,
			attachments: [...attachments.values()],
			written: true,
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
				optionsOnly,
				missingFiles: used.size - attachments.size,
			},
		};
		for (const attachment of attachments.values()) this.attach(attachment);
		for (const { id } of replaced?.attachments ?? []) this.detach(id);
	}

	/** Goes back to what the user had before. */
	restore(output: OutputKind) {
		const filled = this.#filled[output];
		if (!filled) return;
		const { attachments } = this.draft(output);
		this.clearReview(output);
		this.reviews[output] = filled.previousReview;
		this.setDraft(output, filled.previous);
		this.#filled = { ...this.#filled, [output]: undefined };
		for (const { id } of attachments) this.detach(id);
	}

	/** Keeps the filled draft and lets the one before it go. */
	dismissFilled(output: OutputKind) {
		const filled = this.#filled[output];
		if (!filled) return;
		filled.previousReview.pending?.abort();
		this.#filled = { ...this.#filled, [output]: undefined };
		for (const { id } of filled.previous.attachments) this.detach(id);
	}

	attach(attachment: Attachment) {
		this.#files.set(attachment.id, attachment);
		void this.upload(attachment.id);
	}

	detach(id: string) {
		this.#detached.add(id);
		this.#letGo(id);
	}

	/** Uploads a file to the studio, or does it again. */
	async upload(id: string, unchanged = false): Promise<void> {
		const file = this.#files.get(id)?.file;
		if (!file || this.#transfers.has(id)) return;
		if (file.size > maxAttachmentBytes) {
			const message = "It is larger than 100 MB.";
			this.uploads = { ...this.uploads, [id]: { state: "failed", message } };
			return;
		}
		const transfer = new AbortController();
		this.#transfers.set(id, transfer);
		const show = (upload: Upload) => {
			if (!transfer.signal.aborted) this.uploads = { ...this.uploads, [id]: upload };
		};
		show({ state: "sending", loaded: 0, total: file.size });
		try {
			const response = await this.#use.upload(attachmentUrl(id), {
				method: "POST",
				headers: {
					accept: "application/json",
					[fileNameHeader]: encodeURIComponent(file.name),
					...(unchanged && { [unchangedHeader]: "true" }),
				},
				body: file,
				signal: transfer.signal,
				onProgress: (loaded, total) => show({ state: "sending", loaded, total }),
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
		}
		if (this.#transfers.get(id) !== transfer) return;
		this.#transfers.delete(id);
		this.#letGo(id);
	}

	/** The studio deletes the files of a draft that stays open for days, while this tab still has them. */
	#uploadAgain(id: string) {
		const upload = this.uploads[id];
		if (upload?.state === "done") void this.upload(id, upload.treatment === "as-is");
	}

	/** Lets the studio delete a file, once nothing here can still ask for it. */
	#letGo(id: string) {
		if (!this.#detached.has(id)) return;
		if (this.#sends.some(({ request }) => request.attachments.includes(id))) return;
		// A job that was sent waits for this file.
		if (this.#sent.has(id) && this.uploads[id]?.state !== "done") return;
		this.#transfers.get(id)?.abort();
		this.#transfers.delete(id);
		this.#detached.delete(id);
		if (!this.#sent.has(id)) this.#files.delete(id);
		const { [id]: _, ...uploads } = this.uploads;
		this.uploads = uploads;
		void this.#use.fetch(attachmentUrl(id), { method: "DELETE" }).catch(() => {});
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
		for (const id of attachments) this.#sent.add(id);
		const request: SendRequest = { ...sending, attachments, catalogBuiltAt };
		this.#sends = [...this.#sends, { output, request, state: "sending" }];
		void this.#deliver(request);
	}

	reconnecting(output: OutputKind) {
		return this.#sends.some((send) => send.output === output && send.state === "retrying");
	}

	failedSends(output: OutputKind) {
		const failed = this.#sends.filter((send) => send.output === output && send.state === "failed");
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
						isUnknown: false,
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

	#finish({ sendId, attachments }: SendRequest) {
		this.#sends = this.#sends.filter(({ request }) => request.sendId !== sendId);
		for (const id of attachments) this.#letGo(id);
	}

	async #deliver(request: SendRequest) {
		const login = this.#login;
		for (const pause of [0, ...sendRetriesMs]) {
			if (pause) {
				this.#change(request.sendId, { state: "retrying" });
				await this.#use.wait(pause);
			}
			if (login !== this.#login) return;
			const answer = await this.#post(request);
			if (login !== this.#login) return;
			if (answer === "accepted") {
				this.#finish(request);
				this.accepted++;
				this.#use.onaccepted();
				return;
			}
			if (answer) return this.#change(request.sendId, { state: "failed", message: answer.message });
		}
		this.#change(request.sendId, {
			state: "failed",
			isUnknown: true,
			message: `${noAnswer} Trying again never sends a job twice.`,
		});
	}

	/** Nothing is returned when the outcome is unknown. */
	async #post(request: SendRequest) {
		const before = this.uploads;
		try {
			const response = await this.#use.fetch("/send", {
				method: "POST",
				headers: { "content-type": "application/json", accept: "application/json" },
				body: JSON.stringify(request),
			});
			if (response.status >= 500) return;
			if (!response.ok) return await readRefusal(response);
			const { jobs, awaited = [] }: SendReply = await response.json();
			// An upload that has changed since then may have arrived after the studio wrote this.
			for (const id of awaited) if (this.uploads[id] === before[id]) this.#uploadAgain(id);
			return jobs.length ? "accepted" : undefined;
		} catch {
			return;
		}
	}
}

export async function readRefusal(response: Response): Promise<Refusal> {
	const body = await response.json().catch(() => null);
	return typeof body?.message === "string"
		? body
		: { message: "Siluet could not do this. Try again." };
}

export const [getWorkspace, setWorkspace] = createContext<Workspace>();
