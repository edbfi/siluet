import type { signingKeyRefusal } from "../../queue/contracts/sealed-input";
import type { changed } from "../acceptance";
import type { shapeRefusal, uploadRefusal } from "../image/references";
import type { sizeRefusal } from "../staged-files";
import type {
	frameShapeAnswer,
	miniFrameShapeAnswer,
	unqualifiedLocalFrames,
} from "../video-frames";

export const invalid = { error: "invalid" } as const;
export const busy = { error: "busy" } as const;
export const dispatchFull = { error: "dispatch-full" } as const;
export const closing = { error: "closing" } as const;
// The provider key or the setting cannot be read. Preparing the files again would not help.
export const unavailable = { error: "unavailable" } as const;
/** Slots to prepare again, or none when only the terms changed. */
export const stale = (positions?: number[]) =>
	positions?.length ? ({ error: "stale", positions } as const) : ({ error: "stale" } as const);
export type Answer =
	| { jobId: string }
	| ReturnType<typeof changed>
	| typeof invalid
	| typeof busy
	| typeof dispatchFull
	| typeof closing
	| typeof unavailable
	| typeof signingKeyRefusal
	| ReturnType<typeof stale>
	| { error: "cooldown"; until: number }
	| NonNullable<ReturnType<typeof uploadRefusal>>
	| NonNullable<ReturnType<typeof sizeRefusal>>
	| NonNullable<ReturnType<typeof shapeRefusal>>
	| typeof unqualifiedLocalFrames
	| NonNullable<ReturnType<typeof frameShapeAnswer | typeof miniFrameShapeAnswer>>;
