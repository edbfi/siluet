export type DerivedVideoWording = {
	readonly samePath: string;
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
	 * The starting-frame shape range, the maker’s expected dimensions for Flux 3.1 or a host’s
	 * ceiling for a text request. Null when no framing statement applies.
	 */
	readonly framing: string | null;
	/**
	 * On a reference request (G8b): Siluet's frame expectation at the chosen cell, the order promise or
	 * caveat, the prompt's names for the references, and the model's own reference note; null on
	 * every other request.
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
export type CheckedFrame = { readonly width: number; readonly height: number };

export const count = (value: number) => value.toLocaleString("en-US");
