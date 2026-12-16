// Standard edits and Mini references accept optional AAC-LC.
export const localMp4Qualified: boolean = true;

export const localMp4AudioQualified: boolean = true;

// Mini references also require both local source prerequisites above.
export const localMiniMp4Qualified: boolean = true;

// Only the measured video-only Flash profile qualifies. Public links stay held.
export const localFlashMp4Qualified: boolean = true;

// M8a is enabled only in the guarded offline fixture archive.
export const localExtensionQualified: boolean = false;
