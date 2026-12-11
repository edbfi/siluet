import projection from "./toapis-video-queue.json";
import {
	expandToapisVideoComposerRows,
	type TabulatedVideoComposer,
} from "./video-cells-projection";

/** The offered ToAPIs video settings, shared by the picker and Video Studio. */
export const toapisComposerRows = expandToapisVideoComposerRows(
	projection as unknown as TabulatedVideoComposer,
);
