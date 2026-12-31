import { oneAtATime } from "../one-at-a-time";

/**
 * A large image takes up to about 1 GB of memory, so the whole process works on one at a time. Read
 * the file within the turn as well.
 */
export const imageTurn = oneAtATime();
