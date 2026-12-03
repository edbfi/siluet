import { untrack } from "svelte";
import {
	chosenNotice,
	inputStep,
	matchAnnouncement,
	matchButtonLabel,
	nextSource,
	type RatioInput,
	type RatioRole,
	type RatioSource,
	type Shape,
} from "#lib/shared/media-catalog/ratio-match.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** The value matching sets: undefined leaves an optional field out; `matched` false where skipped. */
export type RatioTarget = { readonly value: Json | undefined; readonly matched: boolean };

/** What a composer tells the follower about its shape field (G15). */
export type RatioField = {
	readonly role: RatioRole;
	/** The field's label, as the announcement names it: "size", "aspect ratio". */
	readonly label: () => string;
	/** Reference 1 or the starting frame, or undefined on a row with nothing to follow. */
	readonly input: () => RatioInput | undefined;
	readonly source: () => RatioSource;
	readonly setSource: (source: RatioSource) => void;
	/** The field's value now, and setting it (undefined leaves it out). */
	readonly value: () => Json | undefined;
	readonly set: (value: Json | undefined) => void;
	/** What the field follows at the current options, or null when nothing applies. */
	readonly target: (shape: Shape) => RatioTarget | null;
	/** Whether a value is the documented follow value rather than the closest ratio. */
	readonly follows: (value: Json | undefined) => boolean;
	/** Returns the field to the row's preselect. */
	readonly revert: () => void;
	/** Announces a change in the composer's status region. */
	readonly announce: (text: string) => void;
	/** A value as the composer shows it. */
	readonly show?: (value: Json) => string;
};

/**
 * Keeps one composer's shape field following its input (G15): it matches a known shape, keeps
 * the value while the matched file is away, returns to the preselect otherwise, and never
 * overrides the creator's choice, which a later shape offers to replace with Match. Construct it
 * while the component initializes.
 */
export class RatioFollower {
	#field: RatioField;
	// The file whose shape the field last matched, which may stage again or expire.
	#matched: unknown = null;
	// The file the input held when the creator chose a value; another file offers Match.
	#chosenWith = $state.raw<unknown>(null);

	constructor(field: RatioField) {
		this.#field = field;
		$effect(() => {
			const input = field.input();
			if (input) untrack(() => this.#follow(input));
		});
	}

	/** The input's known shape, or null. */
	get shape() {
		const input = this.#field.input();
		return input?.kind === "file" ? input.shape : null;
	}

	/** The value Match would set for a chosen field whose input changed, or null. */
	get suggestion() {
		const { shape } = this;
		const field = this.#field;
		const input = field.input();
		if (field.source() !== "chosen" || !shape || input?.kind !== "file") return null;
		if (input.file === this.#chosenWith) return null;
		const target = field.target(shape);
		return target?.matched && target.value !== field.value() ? target : null;
	}

	/** "You chose 16:9. Reference 1 is 3000 × 2000 (3:2)." beside the Match button's name. */
	get notice() {
		const { suggestion, shape } = this;
		if (!suggestion || !shape) return null;
		const field = this.#field;
		return {
			text: chosenNotice(this.#show(field.value()), field.role, shape),
			button: matchButtonLabel(
				this.#show(suggestion.value),
				field.follows(suggestion.value),
				field.role,
				shape,
			),
		};
	}

	/**
	 * The shape, known or not, another choice re-matches the field to while it is not the
	 * creator's own: an unknown one still returns it to a tier's verified ratio. Null once chosen.
	 */
	get matching(): { readonly shape: Shape | null } | null {
		return this.#field.source() === "chosen" ? null : { shape: this.shape };
	}

	/**
	 * After another choice re-matched the field, with its new value set: it is matched unless
	 * matching was skipped or the shape is unknown. Returns how a change to it is announced, as a
	 * match ("Size 3:2, the closest … (3000 × 2000)."), or null where it was not matched.
	 */
	rematched() {
		const { shape } = this;
		if (!shape || !this.#field.target(shape)?.matched) return null;
		this.#source("shape");
		return this.#announcement(this.#field.value(), shape);
	}

	/** The creator picked the field's value, which Siluet never overrides. */
	pick() {
		this.#source("pick");
		const input = this.#field.input();
		this.#chosenWith = input?.kind === "file" ? input.file : null;
	}

	/** Match: the suggested value, which Siluet keeps matching from now on. */
	match() {
		const { suggestion, shape } = this;
		if (!suggestion || !shape) return;
		this.#field.set(suggestion.value);
		this.#source("match");
		this.#chosenWith = null;
		this.#field.announce(this.#announcement(suggestion.value, shape));
	}

	#source(event: Parameters<typeof nextSource>[1]) {
		this.#field.setSource(nextSource(this.#field.source(), event));
	}

	#show(value: Json | undefined) {
		return value === undefined || value === "" || !this.#field.show
			? value
			: this.#field.show(value);
	}

	#announcement(value: Json | undefined, shape: Shape) {
		const field = this.#field;
		return matchAnnouncement(
			field.label(),
			this.#show(value),
			field.role,
			shape,
			field.follows(value),
		);
	}

	#follow(input: RatioInput) {
		const field = this.#field;
		const step = inputStep(input, this.#matched);
		if (step === "keep") return;
		if (step === "revert") {
			this.#matched = null;
			if (field.source() !== "matched") return;
			this.#source("revert");
			field.revert();
			field.announce("");
			return;
		}
		if (input.kind !== "file" || !input.shape) return;
		// A new file, not the same one staging again: the last file's announcement no longer holds.
		const fresh = input.file !== this.#matched;
		this.#matched = input.file;
		if (field.source() === "chosen") return;
		const target = field.target(input.shape);
		if (!target) return;
		const before = field.value();
		field.set(target.value);
		if (!target.matched) return;
		this.#source("shape");
		if (before !== target.value) field.announce(this.#announcement(target.value, input.shape));
		else if (fresh) field.announce("");
	}
}
