// Standard edits accept optional AAC-LC. Mini and Flash require separate qualification.
export const localMp4Qualified: boolean = true;

export const localMp4AudioQualified: boolean = true;

// Mini references also require both local source prerequisites above.
export const localMiniMp4Qualified: boolean = false;

// G11d requires M1b and its own qualification. Public Flash links have a separate hold.
export const localFlashMp4Qualified: boolean = false;
