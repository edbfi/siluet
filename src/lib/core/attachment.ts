/** Stands in a request for a local file until the server has a link for it. */
export const newAttachmentId = () => `attachment:${crypto.randomUUID()}`;
/** A prompt can begin with the same word, so only the whole form counts. */
export const isAttachmentId = (value: unknown): value is string =>
	typeof value === "string" && /^attachment:[0-9a-f-]{36}$/.test(value);
