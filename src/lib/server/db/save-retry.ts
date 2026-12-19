/** Failed downloads before a job shows Download failed. */
export const saveTryLimit = 3;
/** Delays before the second and third try of a failed download. */
export const saveBackoff: readonly [number, number] = [30_000, 120_000];
