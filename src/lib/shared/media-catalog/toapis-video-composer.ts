import projection from "./toapis-video-queue.json";
import {
	expandToapisVideoComposerRows,
	type TabulatedVideoComposer,
} from "./video-cells-projection";

/** The compact ToAPIs projection sent with authenticated Video Studio page data. */
export const toapisVideoComposer = projection as unknown as TabulatedVideoComposer;

/** The offered ToAPIs video settings, shared by the picker and Video Studio. */
export const toapisComposerRows = expandToapisVideoComposerRows(toapisVideoComposer);
