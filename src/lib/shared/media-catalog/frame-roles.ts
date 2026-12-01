// Reviewed role notes for the frame slots of Poyo.ai frame rows (catalog engine spec, "Frame
// roles"). The engine reads no wire name as a role: each slot of a first-frame or
// first-and-last-frame operation is typed from a note bound to its row's catalog hash, whose quote
// stands in that schema's description of the slot's wire, or in a pinned docs page's review under
// `roles` at the page's SHA-256. A row without a quoted role for each slot stays pending.

/** The two frame operations a derived Poyo.ai video row can be built for (G8). */
export const frameOperations = ["first-frame-to-video", "first-and-last-frame-to-video"] as const;
export type FrameOperation = (typeof frameOperations)[number];

/** Whether an operation is a frame operation. */
export const isFrameOperation = (operation: string): operation is FrameOperation =>
	(frameOperations as readonly string[]).includes(operation);

export type FrameRole = "start" | "end";

/** The roles each frame operation sends, in order. */
export const operationRoles: Readonly<Record<FrameOperation, readonly FrameRole[]>> = {
	"first-frame-to-video": ["start"],
	"first-and-last-frame-to-video": ["start", "end"],
};

/**
 * One frame slot: its wire, its index within an array wire (none on a scalar wire such as
 * `start_image_url`), its role, and the provider's words that give the role.
 */
export type FrameSlot = {
	readonly wire: string;
	readonly index?: number;
	readonly role: FrameRole;
	readonly quote: string;
};

export type FrameRoleNote = {
	readonly model: string;
	readonly operation: FrameOperation;
	/** The row's catalog schema SHA-256. */
	readonly schemaSha256: string;
	readonly slots: readonly FrameSlot[];
	/** A docs page whose review records each slot's quote under `roles`, at this SHA-256. */
	readonly page?: { readonly url: string; readonly sha256: string };
};

/**
 * The slots one operation of a row sends, in role order, when its notes quote every role; null
 * when a role is not quoted.
 */
export function slotsFor(
	notes: readonly FrameRoleNote[],
	operation: FrameOperation,
): readonly FrameSlot[] | null {
	const slots = notes.filter((note) => note.operation === operation).flatMap((note) => note.slots);
	const ordered = operationRoles[operation].map((role) => slots.find((slot) => slot.role === role));
	return ordered.every((slot) => !!slot) ? (ordered as FrameSlot[]) : null;
}
