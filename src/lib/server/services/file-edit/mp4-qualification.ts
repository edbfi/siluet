// M1b remains offline until the complete local-source edit qualifies for release.
// Admission also requires raising the 32 MB listener limit in scripts/start.ts to 60 MB.
export const localMp4Qualified: boolean = false;

// Only the isolated M2 fixture enables both flags. M1b alone remains video-only.
export const localMp4AudioQualified: boolean = false;
