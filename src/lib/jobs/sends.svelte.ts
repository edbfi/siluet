import { isAttachmentId } from "#lib/core/attachment.ts";
import type {
	Refusal,
	RepeatOffer,
	RepeatRequest,
	SendReply,
	SendRequest,
} from "#lib/core/contract.ts";
import type { OutputKind } from "#lib/core/model.ts";
import { readRefusal } from "#lib/session/refusal.ts";

export type Delivery = {
	fetch: (url: string, init: RequestInit) => Promise<Response>;
	wait: (ms: number) => Promise<unknown>;
	onaccepted: () => void;
};

type Dependencies = Delivery & {
	/** A send no longer needs this attachment. Other sends or drafts may still need it. */
	release: (id: string) => void;
	/** Remember which uploads are complete when this attempt starts. */
	watchUploads: () => (awaited: string) => void;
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

/** Repeating a Send ID never makes a second job, so this is safe however the first try ended. */
const sendRetriesMs = [500, 1000, 2000, 4000, 8000, 15_000];

/** Draft sends and repeats share the same delivery and retry rules, even across pages. */
export class Sends {
	readonly #use: Dependencies;
	#pending = $state.raw<Send[]>([]);
	/** Rises when jobs were accepted. */
	accepted = $state(0);

	constructor(use: Dependencies) {
		this.#use = use;
	}

	get holdsWork() {
		return this.#pending.length > 0;
	}

	uses(id: string) {
		return this.#pending.some(
			({ request }) => "attachments" in request && request.attachments.includes(id),
		);
	}

	reset() {
		this.#pending = [];
		this.visibleRepeat = undefined;
	}

	add(output: OutputKind, request: Send["request"]) {
		const send: Send = { output, request, state: "sending" };
		this.#pending = [...this.#pending, send];
		return this.#deliver(send);
	}

	repeating(job: string) {
		return this.#pending.find(({ request }) => "repeat" in request && request.repeat === job);
	}

	/** When the original action leaves the page, its unanswered repeat stays within reach. */
	visibleRepeat = $state<string>();
	get missedRepeats() {
		return this.#pending.flatMap(({ request, state }) =>
			state === "failed" && "repeat" in request && request.repeat !== this.visibleRepeat
				? [request.repeat]
				: [],
		);
	}

	/** Reconnects use this press's ID, even after leaving the page that started it. */
	async repeat(job: string, offer: RepeatOffer) {
		if (!("estimate" in offer) || this.repeating(job)) return;
		const request = { sendId: crypto.randomUUID(), repeat: job, estimate: offer.estimate };
		return this.add(offer.output, request);
	}

	reconnecting(output: OutputKind) {
		return this.#pending.some(
			(send) => send.output === output && send.state === "retrying" && !("repeat" in send.request),
		);
	}

	failed(output: OutputKind, repeat?: string) {
		const failed = this.#pending.filter(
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
				for (const send of failed) {
					if (!this.#pending.includes(send)) continue;
					void this.#deliver(this.#change(send, { state: "sending", message: undefined }));
				}
			},
			dismiss: () => {
				for (const send of failed) this.#finish(send);
			},
		};
	}

	/** Replacing the entry invalidates callbacks from the previous attempt, even under the same ID. */
	#change(send: Send, change: Pick<Send, "state" | "message" | "isUnknown">) {
		const next = { ...send, ...change };
		this.#pending = this.#pending.map((other) => (other === send ? next : other));
		return next;
	}

	#finish(send: Send) {
		if (!this.#pending.includes(send)) return;
		this.#pending = this.#pending.filter((other) => other !== send);
		const { request } = send;
		if ("attachments" in request) for (const id of request.attachments) this.#use.release(id);
	}

	async #deliver(send: Send) {
		for (const pause of [0, ...sendRetriesMs]) {
			if (pause) {
				send = this.#change(send, { state: "retrying", isUnknown: true });
				await this.#use.wait(pause);
				if (!this.#pending.includes(send)) return;
			}
			const reupload = this.#use.watchUploads();
			const answer = await this.#post(send.request);
			// A reset discards every attempt and any answer that comes after it.
			if (!this.#pending.includes(send)) return;
			if (answer && "job" in answer) {
				for (const id of answer.awaited) reupload(id);
				this.#finish(send);
				this.accepted++;
				this.#use.onaccepted();
				return { job: answer.job };
			}
			if (answer) {
				// A refusal can arrive before the studio checks the ID of an earlier attempt.
				this.#change(send, { state: "failed", message: answer.message });
				return;
			}
		}
		this.#change(send, {
			state: "failed",
			isUnknown: true,
			message: "Siluet did not answer. Trying again never sends a job twice.",
		});
	}

	/** Nothing is returned when the outcome is unknown. */
	async #post(
		request: Send["request"],
	): Promise<{ job: string; awaited: string[] } | Refusal | undefined> {
		try {
			const response = await this.#use.fetch("/send", {
				method: "POST",
				headers: { "content-type": "application/json", accept: "application/json" },
				body: JSON.stringify(request),
			});
			if (!response.ok) {
				const { message, unsent } = await readRefusal(response);
				return response.status < 500 || unsent ? { message, unsent } : undefined;
			}
			const { jobs, awaited = [] }: Partial<SendReply> = await response.json();
			const expected = "repeat" in request ? 1 : request.jobs;
			if (!Array.isArray(jobs) || jobs.length !== expected || new Set(jobs).size !== expected)
				return;
			if (!jobs.every((id) => typeof id === "string" && id.trim())) return;
			if (
				!Array.isArray(awaited) ||
				!awaited.every(
					(id) =>
						isAttachmentId(id) && "attachments" in request && request.attachments.includes(id),
				)
			)
				return;
			return jobs[0] ? { job: jobs[0], awaited } : undefined;
		} catch {
			return;
		}
	}
}
