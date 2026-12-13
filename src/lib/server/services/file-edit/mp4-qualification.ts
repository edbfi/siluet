// M1b remains offline until the complete local-source edit qualifies for release.
// Admission also requires raising the 32 MB listener limit in scripts/start.ts to 60 MB.
export const localMp4Qualified: boolean = false;

// M1b alone remains video-only.
export const localMp4AudioQualified: boolean = false;

// Mini references also require both local source prerequisites above.
export const localMiniMp4Qualified: boolean = false;

// G11d requires M1b and its own qualification. Public Flash links have a separate hold.
export const localFlashMp4Qualified: boolean = false;
