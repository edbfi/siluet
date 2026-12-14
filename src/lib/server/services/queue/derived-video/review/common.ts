export type DerivedVideoWording = {
	readonly samePath: string;
	readonly selection?: string;
	/** Model-specific operation and billing details bound by Review. */
	readonly routing?: string;
	/**
	 * The D4 wording the row binds: an open-absent row's disclosure, a closed-absent row's
	 * acknowledgement, and a catalog-only row's note; none for a declared row with an API page.
	 */
	readonly d4: readonly string[];
	/** The Save limit's disclosure, or null when Gallery cannot bound the output. */
	readonly save: string | null;
	readonly output: string;
	readonly access: string;
	/**
	 * Starting-frame requirements, documented output sizes or ToAPIs reference settings.
	 * Null when no framing statement applies.
	 */
	readonly framing: string | null;
	/**
	 * Reference terms including Poyo.ai's selected settings, ordering and prompt hints.
	 */
	readonly references: readonly string[] | null;
	/** Why the price is unknown, where `unpriced.ts` names it (G8b), shown beside the consent. */
	readonly price: string | null;
	readonly acceptance?: string;
	/**
	 * The transfer acknowledgement a row requires beside the price consent (G11c), unchecked until
	 * the creator checks it.
	 */
	readonly terms?: string;
	readonly scalarOptions?: readonly string[];
	/** The API page Review links, titled where it is not the Seedance 2 page. */
	readonly evidence?: { readonly url: string; readonly date: string; readonly title?: string };
};

/** A local starting frame's pixel size, as Siluet checked it before upload (G8c). */
export type CheckedFrame = {
	readonly width: number;
	readonly height: number;
	readonly endingLink?: boolean;
};

export const count = (value: number) => value.toLocaleString("en-US");

/** Count request positions, including repeated links and files sharing one upload. */
export function referenceSummary(
	input: Readonly<Record<string, unknown>> | undefined,
	{ images, videos, audio }: { images?: unknown; videos?: unknown; audio?: unknown },
) {
	const slots = (values: unknown, label: string) =>
		Array.isArray(values) && values.length
			? `${values.length} ${label}${values.length === 1 ? "" : "s"}`
			: null;
	return [
		input?.resolution,
		input?.aspect_ratio,
		slots(images, "reference image"),
		slots(videos, "reference video"),
		slots(audio, "audio reference"),
	]
		.filter(Boolean)
		.join(" · ");
}
