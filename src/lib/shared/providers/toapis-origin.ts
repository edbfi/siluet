/** A credential revision has one fixed destination. Only historical reads use the earlier origin. */
export const toapisOrigin = "https://api.toapis.com";
export const legacyToapisOrigin = "https://toapis.com";
export type ToapisOrigin = typeof toapisOrigin | typeof legacyToapisOrigin;
