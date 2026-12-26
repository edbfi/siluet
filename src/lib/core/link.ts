/** Whether a provider's link may be opened or shown. */
export const isSecureLink = (value: unknown): value is string =>
	typeof value === "string" && URL.canParse(value) && new URL(value).protocol === "https:";
