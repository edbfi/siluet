import type { Refusal } from "#lib/core/contract.ts";
import type { EnhanceInput, EnhanceResult } from "#lib/core/enhancer.ts";

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Critique = Extract<EnhanceResult, { critique: string }>;

/**
 * A prompt that the text model wrote, while the user looks it over. A request costs money, so it
 * outlives the page that asked and is never repeated.
 */
export class PromptReview {
	readonly #fetch: Fetch;
	#pending = $state.raw<AbortController>();
	/** Names the draft and connection that the candidate was made from. */
	source = $state("");
	candidate = $state<string>();
	refinements = $state(0);
	/** The user is writing instructions. */
	notes = $state(false);
	instructions = $state("");
	error = $state("");
	critique = $state.raw<Critique>();
	/** The ideas to refine with. */
	selected = $state.raw<string[]>([]);

	constructor(fetch: Fetch) {
		this.#fetch = fetch;
	}

	get busy() {
		return !!this.#pending;
	}

	/** Closing the tab now would lose something. */
	get holdsWork() {
		return this.busy || this.candidate !== undefined || !!this.instructions;
	}

	/** Returns whether a new candidate came. It stays busy while `onchanged` reads the connection again. */
	async ask(input: EnhanceInput, source: string, onchanged: () => Promise<unknown>) {
		if (this.busy) return false;
		const request = new AbortController();
		const { signal } = request;
		this.#pending = request;
		this.error = "";
		try {
			const response = await this.#fetch("/enhance", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(input),
				signal,
			});
			if (signal.aborted) return false;
			if (response.status === 413) {
				this.error = "Shorten the prompt or instructions before sending.";
				return false;
			}
			const result: EnhanceResult | Refusal = await response.json();
			if (signal.aborted) return false;
			if ("isUnsent" in result) {
				this.error = result.message;
				return false;
			}
			if ("message" in result || (!response.ok && response.status !== 400))
				throw new Error("No result.");
			if ("error" in result) {
				this.error = result.error;
				// If that fails, the reason above still holds.
				if (result.changed) await onchanged().catch(() => {});
				return false;
			}
			if ("critique" in result) {
				this.critique = result;
				this.selected = [];
				return false;
			}
			this.source = source;
			this.candidate = result.prompt;
			if (input.action === "refine") this.refinements++;
			this.notes = false;
			this.critique = undefined;
			this.instructions = "";
			return true;
		} catch {
			if (!signal.aborted)
				this.error = "No reply arrived. Check your text provider before requesting another.";
			return false;
		} finally {
			if (this.#pending === request) this.#pending = undefined;
		}
	}

	#abort() {
		this.#pending?.abort();
		this.#pending = undefined;
	}

	/** The user waits no longer. Unless Siluet already refused the request, it may still cost money. */
	stop() {
		this.#abort();
		this.error ||= "Stopped waiting. The provider may still process the request.";
	}

	clear() {
		this.#abort();
		this.source = "";
		this.candidate = undefined;
		this.refinements = 0;
		this.notes = false;
		this.instructions = "";
		this.error = "";
		this.critique = undefined;
		this.selected = [];
	}
}
