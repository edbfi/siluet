import { untrack } from "svelte";
import { activePollMs, idlePollMs } from "#lib/shared/activity/poller.ts";
import { showQueueIntent } from "#lib/shared/activity/queue-intent.ts";
import type { SessionInit } from "#lib/shared/owner/authenticated-fetch.ts";
import { sessionClient } from "#lib/shared/owner/session-client.ts";
import type { BatchPreview } from "./batch.ts";
import type { LocalCopies } from "./local-copy.svelte.ts";

export type Provisional = {
	provisional: true;
	token: string;
	deadline: number;
	unresolved: string[];
};
export type Approval = {
	acceptUploadCost: boolean;
	acceptUnknown: boolean;
	acknowledgeD4?: true;
	acceptTerms?: true;
};
type Update = { composer: string; revision: number; close?: true };

type Notify = (body: Update, signal?: AbortSignal) => Promise<boolean>;
type PreviewRequest = { composer: string; revision: number; preview: string };
export type ClaimTarget = {
	composer: string;
	key?: string;
	bytes: string;
	batch: string;
	position: number;
};

type Intent = {
	deadline: number;
	accepted: (Approval & { whenReady: string }) | null;
	clear: () => void;
};

export class StudioComposer {
	#id = crypto.randomUUID();
	#used = false;
	#key = $state<string>();
	#reviewKey?: string;
	#generation = "";
	#bytes = $state("");
	#claimed = $state.raw<ClaimTarget>();
	preview = $state.raw<BatchPreview>();
	get sameDraft() {
		return !!this.#claimed && this.#claimed.key === this.#key;
	}
	get unchanged() {
		return this.sameDraft && this.#claimed?.bytes === this.#bytes;
	}
	get nextPosition() {
		return this.preview?.position ?? (this.#claimed?.position ?? 0) + 1;
	}
	/** Capture the submitted draft, even if its answer arrives after edits or a manual Retry. */
	target({ position, terms }: { position: number; terms: { batch: string } }): ClaimTarget {
		return { composer: this.#id, key: this.#key, bytes: this.#bytes, batch: terms.batch, position };
	}
	claimed(job: string, target?: ClaimTarget) {
		this.lastJob = job;
		this.preview = undefined;
		this.#claimed = target?.composer === this.#id ? target : undefined;
	}
	get previewRequest(): PreviewRequest | undefined {
		if (this.unchanged && this.#claimed)
			return { composer: this.#id, revision: this.revision, preview: this.#claimed.batch };
		return undefined;
	}
	showPreview(request: PreviewRequest, answer: BatchPreview | null | undefined) {
		const current = this.previewRequest;
		if (
			!current ||
			request.revision !== current.revision ||
			request.preview !== current.preview ||
			request.composer !== current.composer
		)
			return;
		// null means the server no longer has this open batch. A failed read can be retried.
		if (answer === null) this.#claimed = undefined;
		this.preview = answer ?? undefined;
	}
	#notify: Notify;
	#intent = $state.raw<Intent | null>(null);
	#finishing = false;
	revision = $state(0);
	message = $state("");
	lastJob = $state("");
	constructor(notify: Notify) {
		this.#notify = notify;
	}
	/** Matching a ratio during preparation changes the resolved draft without revoking Review. */
	sync(
		key: string,
		{
			reviewKey = key,
			generation = "",
			bytes = "",
			failure,
		}: { reviewKey?: string; generation?: string; bytes?: string; failure?: string } = {},
	) {
		if (
			this.#reviewKey !== undefined &&
			(reviewKey !== this.#reviewKey || generation !== this.#generation)
		)
			this.changed(failure);
		if (this.#key !== key || this.#bytes !== bytes) this.preview = undefined;
		this.#key = key;
		this.#reviewKey = reviewKey;
		this.#generation = generation;
		this.#bytes = bytes;
	}
	keyChanged() {
		this.#claimed = undefined;
		this.changed();
	}
	changed(failure?: string) {
		this.preview = undefined;
		++this.revision;
		this.cancel(
			failure ??
				(this.queuing
					? "Queue cancelled · the draft changed"
					: "Review cancelled · the draft changed"),
		);
		if (this.#used) void this.#notify({ composer: this.#id, revision: this.revision });
	}
	/** An edit notification can be lost. Confirm the new revision before retrying an older Queue. */
	confirmEdits({ composer, revision }: Pick<Update, "composer" | "revision">) {
		if (revision === this.revision) return true;
		// Session renewal can still be waiting when the POST signal aborts.
		const signal = AbortSignal.timeout(5000);
		return Promise.race([
			this.#notify({ composer, revision: this.revision }, signal),
			new Promise<boolean>((resolve) => {
				signal.onabort = () => resolve(false);
			}),
		]);
	}
	review(attachments: readonly string[]) {
		this.#used = true;
		this.message = "";
		return { composer: this.#id, revision: this.revision, attachments };
	}
	close() {
		this.cancel();
		if (this.#used) void this.#notify({ composer: this.#id, revision: this.revision, close: true });
		this.#used = false;
		this.#id = crypto.randomUUID();
		this.lastJob = "";
		this.preview = undefined;
		this.#claimed = undefined;
		++this.revision;
	}

	get waiting() {
		return !!this.#intent;
	}
	get queuing() {
		return !!this.#intent?.accepted;
	}
	wait({ token, deadline, unresolved }: Provisional, flags: Approval | null, name: string) {
		if (this.waiting) return;
		this.message = "";
		const accepted = flags && !unresolved.length ? { ...flags, whenReady: token } : null;
		const hide = accepted ? showQueueIntent(name, () => this.cancel()) : undefined;
		const timer = setTimeout(() => this.expire(Date.now()), Math.max(0, deadline - Date.now()));
		this.#intent = {
			deadline,
			accepted,
			clear() {
				clearTimeout(timer);
				hide?.();
			},
		};
		this.expire(Date.now());
	}
	expire(now: number) {
		if (this.#intent && now >= this.#intent.deadline)
			this.cancel("Review expired. Review the request again before queuing.");
	}
	cancel(message = this.queuing ? "Queue cancelled." : "Review cancelled.") {
		if (this.#intent) {
			this.#intent.clear();
			this.#intent = null;
			this.message = message;
		}
	}
	/** The final Review may race a cancellation, a new generation or page disposal. */
	async finish(review: () => Promise<boolean>) {
		this.expire(Date.now());
		const intent = this.#intent;
		if (!intent || this.#finishing) return;
		this.#finishing = true;
		try {
			const ready = await review();
			this.expire(Date.now());
			if (ready && this.#intent === intent) return intent.accepted ?? undefined;
		} finally {
			this.#finishing = false;
			if (this.#intent === intent) this.cancel("");
		}
	}
}

/** Attach the session, revisions and tab lifetime once, independent of either Studio's wire. */
export function studioComposer(
	provider: () => string | undefined,
	fields: (purpose: "review" | "batch") => unknown,
	copies: LocalCopies,
	invalidate: () => void,
	finish: () => Promise<void>,
	previewing: () => boolean,
) {
	let session: string | undefined;
	const post = (body: Update | PreviewRequest, signal?: AbortSignal) =>
		fetch("preview" in body ? "/owner/composer?preview" : "/owner/composer", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			keepalive: "close" in body,
			signal,
			siluetSession: session,
			body: JSON.stringify(body),
		} as SessionInit);
	const composer = new StudioComposer((body, signal) =>
		post(body, signal).then(
			(response) => response.ok,
			() => false,
		),
	);
	$effect.pre(() => {
		const attachments = copies.files.map(({ position, copy }) => [position, copy.attachment]);
		const key = JSON.stringify([provider(), fields("batch"), copies.revision, attachments]);
		const reviewKey = JSON.stringify([provider(), fields("review"), copies.revision, attachments]);
		const failure = copies.files.find(({ copy }) => copy.failed)?.copy.message;
		const generation = JSON.stringify(copies.files.map(({ copy }) => copy.preparationId));
		const bytes = JSON.stringify(
			copies.files.map(
				({ copy }) =>
					copy.stage && [copy.stage.digest, copy.stage.size, copy.stage.mime, copy.stage.transform],
			),
		);
		untrack(() =>
			composer.sync(key, { reviewKey, generation, bytes, failure: failure ?? undefined }),
		);
	});
	$effect(() => {
		void composer.revision;
		untrack(invalidate);
	});
	$effect(() => {
		if (!composer.waiting) return;
		const failed = copies.files.find(({ copy }) => copy.failed);
		if (failed) untrack(() => composer.cancel(failed.copy.message ?? "Preparation failed."));
		else if (copies.files.length && copies.files.every(({ copy }) => copy.stage))
			untrack(() => void finish());
	});
	$effect(() => {
		session = sessionClient().bound()?.sessionId;
		const hide = () => composer.close();
		const changed = (event: Event) => {
			if ((event as CustomEvent).detail?.provider === provider()) composer.keyChanged();
		};
		window.addEventListener("pagehide", hide);
		window.addEventListener("siluet:provider-changed", changed);
		return () => {
			window.removeEventListener("pagehide", hide);
			window.removeEventListener("siluet:provider-changed", changed);
			composer.close();
		};
	});
	// Only the matching draft needs a server read. Never ask for a Review in the background.
	$effect(() => {
		const request = composer.previewRequest;
		if (!request || !previewing()) return;
		let timer: ReturnType<typeof setTimeout>;
		let controller: AbortController | undefined;
		async function refresh(body: PreviewRequest) {
			controller?.abort();
			clearTimeout(timer);
			if (document.hidden) {
				composer.preview = undefined;
				return;
			}
			controller = new AbortController();
			const { signal } = controller;
			let answer: BatchPreview | null | undefined;
			try {
				const response = await post(body, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
				if (response.ok) answer = await response.json();
			} catch {
				// A failed local read leaves Review available.
			}
			if (signal.aborted) return;
			composer.showPreview(body, answer);
			if (answer === null || answer?.status.every((state) => state === "replace")) return;
			const interval = answer?.status.includes("in-progress") ? activePollMs : idlePollMs;
			timer = setTimeout(
				() => void refresh(body),
				Math.min(interval, answer?.expiresIn ?? Infinity),
			);
		}
		const read = () => void refresh(request);
		read();
		document.addEventListener("visibilitychange", read);
		return () => {
			document.removeEventListener("visibilitychange", read);
			clearTimeout(timer);
			controller?.abort();
			composer.preview = undefined;
		};
	});
	$effect(() => {
		copies.willQueue = composer.queuing;
		if (!composer.queuing) return;
		const warn = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = true;
		};
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	});
	return composer;
}
